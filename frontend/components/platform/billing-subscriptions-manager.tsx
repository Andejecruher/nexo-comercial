'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { TenantSelector } from '@/components/platform/tenant-selector';
import { usePlatformResource } from '@/hooks/platform/use-platform-admin';
import {
  assignSubscription,
  cancelSubscription,
  getSubscriptionDetail,
  listBillingPlans,
  listBillingSubscriptions,
  runBillingMaintenance,
  simulateRenewal,
  type SubscriptionDetail,
} from '@/lib/platform/billing-admin-api';
import { formatMinorUnits } from '@/lib/shared/public-billing-api';

const STATUSES = ['', 'pending', 'trialing', 'active', 'past_due', 'canceled', 'expired'];

function errMsg(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

function Detail({ id }: { id: string }) {
  const [detail, setDetail] = useState<SubscriptionDetail | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const load = async () => {
    try {
      setDetail(await getSubscriptionDetail(id));
      setLoaded(true);
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo cargar el detalle.'));
    }
  };
  if (!loaded) {
    return (
      <Button type="button" variant="ghost" size="sm" onClick={() => void load()}>
        Ver pagos, documentos e historial
      </Button>
    );
  }
  if (!detail) return null;
  return (
    <div className="grid gap-4 md:grid-cols-3" data-testid="subscription-detail">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Pagos simulados
        </p>
        {detail.payments.length === 0 && (
          <p className="text-sm text-muted-foreground">Sin pagos registrados.</p>
        )}
        <ul className="space-y-1 text-sm">
          {detail.payments.map((p) => (
            <li key={p.id}>
              {formatMinorUnits(p.amountMinor, p.currency)} · {p.status} ·{' '}
              <span className="text-muted-foreground">
                {new Date(p.createdAt).toLocaleDateString()}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Documentos de cobro internos
        </p>
        {detail.invoices.length === 0 && (
          <p className="text-sm text-muted-foreground">Sin documentos.</p>
        )}
        <ul className="space-y-1 text-sm">
          {detail.invoices.map((inv) => (
            <li key={inv.id}>
              {inv.folio} · {formatMinorUnits(inv.totalMinor, inv.currency)} · {inv.status}
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-muted-foreground">
          Documentos internos de cobro; no son comprobantes fiscales.
        </p>
      </div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Historial
        </p>
        <ul className="space-y-1 text-sm">
          {detail.subscription.events.map((e) => (
            <li key={e.id}>
              {e.kind}
              {e.toStatus ? ` → ${e.toStatus}` : ''}{' '}
              <span className="text-muted-foreground">
                {new Date(e.createdAt).toLocaleDateString()}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function BillingSubscriptionsManager() {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [assignTenantId, setAssignTenantId] = useState<string | undefined>(undefined);
  const [assignPriceId, setAssignPriceId] = useState('');
  const subscriptions = usePlatformResource(
    (signal) =>
      listBillingSubscriptions(
        { ...(status ? { status } : {}), ...(search ? { search } : {}) },
        signal,
      ),
    [status, search],
  );
  const plans = usePlatformResource((signal) => listBillingPlans(signal), []);
  const publishedPrices = (plans.data ?? []).flatMap((plan) =>
    plan.versions
      .filter((v) => v.status === 'published')
      .flatMap((v) => v.prices.map((p) => ({ planName: plan.name, version: v.version, ...p }))),
  );

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
      subscriptions.reload();
    } catch (cause) {
      toast.error(errMsg(cause, 'La operación falló.'));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Suscripciones</h1>
          <p className="text-sm text-muted-foreground">
            Pagos y renovaciones de esta pantalla son <strong>simulados en local</strong>; no hay
            cobros reales ni ingresos que reportar.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            void act(async () => {
              const result = await runBillingMaintenance();
              toast.info(
                `Evaluadas ${result.evaluated}: canceladas ${result.canceled}, vencidas ${result.expired}.`,
              );
            }, 'Mantenimiento ejecutado.')
          }
        >
          Ejecutar mantenimiento de ciclo de vida
        </Button>
      </div>

      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-4">
          <label className="space-y-1.5 text-sm">
            <span className="font-medium">Estado</span>
            <select
              className="h-10 w-full rounded-md border border-input bg-background px-3"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              aria-label="Filtrar por estado"
            >
              {STATUSES.map((s) => (
                <option key={s || 'all'} value={s}>
                  {s || 'Todos'}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1.5 text-sm sm:col-span-2">
            <span className="font-medium">Buscar empresa</span>
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Nombre o slug"
            />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 p-4">
          <p className="text-sm font-semibold">Asignar suscripción a una empresa</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <TenantSelector value={assignTenantId} onChange={setAssignTenantId} label="Empresa" />
            <label className="space-y-1.5 text-sm">
              <span className="font-medium">Precio publicado</span>
              <select
                className="h-10 w-full rounded-md border border-input bg-background px-3"
                value={assignPriceId}
                onChange={(e) => setAssignPriceId(e.target.value)}
                aria-label="Precio publicado"
              >
                <option value="">Selecciona un precio…</option>
                {publishedPrices.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.planName} v{p.version} · {p.billingPeriod} ·{' '}
                    {formatMinorUnits(p.amountMinor, p.currency)}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-end">
              <Button
                type="button"
                disabled={!assignTenantId || !assignPriceId}
                onClick={() =>
                  void act(
                    () => assignSubscription(assignTenantId!, assignPriceId),
                    'Suscripción asignada (sintética desde plataforma) y tenant incorporado comercialmente.',
                  )
                }
              >
                Asignar suscripción activa
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {subscriptions.loading && (
        <p className="text-sm text-muted-foreground">Cargando suscripciones…</p>
      )}
      {subscriptions.error && <p className="text-sm text-destructive">{subscriptions.error}</p>}
      {subscriptions.data?.subscriptions.length === 0 && (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            No hay suscripciones con ese filtro.
          </CardContent>
        </Card>
      )}

      <div className="space-y-4">
        {subscriptions.data?.subscriptions.map((sub) => (
          <Card key={sub.id}>
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold">
                    {sub.tenant.name}{' '}
                    <span className="text-xs font-normal text-muted-foreground">
                      ({sub.tenant.slug}) · {sub.tenant.status}
                    </span>
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {sub.plan.name} v{sub.plan.version}
                    {sub.price.amountMinor && sub.price.currency
                      ? ` · ${formatMinorUnits(sub.price.amountMinor, sub.price.currency)} / ${sub.price.billingPeriod ?? ''}`
                      : ''}
                    {' · '}vigencia hasta {new Date(sub.currentPeriodEnd).toLocaleDateString()}
                    {sub.cancelAtPeriodEnd ? ' · cancelación al final del periodo' : ''}
                    {sub.pendingPlan
                      ? ` · cambio programado a ${sub.pendingPlan.planName} v${sub.pendingPlan.version}`
                      : ''}
                  </p>
                </div>
                <span className="rounded-full border border-border px-2.5 py-1 text-xs font-semibold capitalize">
                  {sub.status}
                </span>
              </div>
              <Detail id={sub.id} />
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void act(
                      () => simulateRenewal(sub.id, 'approved'),
                      'Renovación simulada aprobada.',
                    )
                  }
                >
                  Simular renovación aprobada
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void act(
                      () => simulateRenewal(sub.id, 'rejected'),
                      'Renovación simulada rechazada (past_due).',
                    )
                  }
                >
                  Simular renovación rechazada
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void act(
                      () => cancelSubscription(sub.id, 'at_period_end'),
                      'Cancelación programada al final del periodo.',
                    )
                  }
                >
                  Cancelar al final del periodo
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  onClick={() =>
                    void act(
                      () => cancelSubscription(sub.id, 'immediate'),
                      'Suscripción cancelada de inmediato.',
                    )
                  }
                >
                  Cancelar ahora
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
