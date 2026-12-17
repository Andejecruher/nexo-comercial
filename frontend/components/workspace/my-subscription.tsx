'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import {
  cancelTenantSubscription,
  changeTenantPlan,
  getTenantSubscription,
  type TenantSubscriptionResponse,
} from '@/lib/shared/tenant-billing-api';
import { listPublicPlans, formatMinorUnits } from '@/lib/shared/public-billing-api';

function errMsg(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

export function MySubscription() {
  const tenantId = useTenantWorkspaceStore((s) => s.tenantId);
  const phase = useTenantWorkspaceStore((s) => s.phase);
  const [data, setData] = useState<TenantSubscriptionResponse | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newPriceId, setNewPriceId] = useState('');
  const [publicPlans, setPublicPlans] = useState<Awaited<ReturnType<typeof listPublicPlans>>>([]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!tenantId) return;
      setLoading(true);
      setError(undefined);
      try {
        const [subscriptionData, plans] = await Promise.all([
          getTenantSubscription(tenantId, signal),
          listPublicPlans(signal).catch(() => []),
        ]);
        if (signal?.aborted) return;
        setData(subscriptionData);
        setPublicPlans(plans);
      } catch (cause) {
        if (!signal?.aborted) setError(errMsg(cause, 'No se pudo cargar tu suscripción.'));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [tenantId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  if (!tenantId) {
    return (
      <div className="p-6">
        <h1 className="text-xl font-black text-foreground">Mi suscripción</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {phase === 'loading' || phase === 'idle'
            ? 'Cargando tu espacio de trabajo…'
            : 'Selecciona un espacio de trabajo para consultar su suscripción.'}
        </p>
      </div>
    );
  }

  const sub = data?.subscription;
  const canManage = data?.canManage ?? false;

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      await load();
    } catch (cause) {
      toast.error(errMsg(cause, 'La operación falló.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">Mi suscripción</h1>
        <p className="text-sm text-muted-foreground">
          Contrato comercial de tu empresa. Los pagos mostrados son simulados en el entorno local.
        </p>
      </div>

      {loading && <p className="text-sm text-muted-foreground">Cargando…</p>}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      {data && !sub && (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            {data.commercial.mode === 'exempt'
              ? 'Esta empresa todavía no fue incorporada comercialmente: no tiene una suscripción asignada y su acceso operativo no depende de una. La incorporación se realiza mediante checkout o asignación desde la administración de plataforma.'
              : 'Esta empresa no tiene una suscripción vigente registrada. Contacta al propietario o a soporte para regularizar el contrato.'}
          </CardContent>
        </Card>
      )}

      {data && sub && (
        <>
          <Card>
            <CardHeader className="flex flex-row items-start justify-between space-y-0">
              <div>
                <CardTitle className="text-base">
                  {sub.plan.name}{' '}
                  <span className="text-sm font-normal text-muted-foreground">
                    v{sub.plan.version}
                  </span>
                </CardTitle>
                <p className="text-sm text-muted-foreground">
                  {sub.price.amountMinor && sub.price.currency
                    ? `${formatMinorUnits(sub.price.amountMinor, sub.price.currency)} / ${sub.price.billingPeriod ?? ''}`
                    : ''}
                </p>
              </div>
              <span className="rounded-full border border-border px-2.5 py-1 text-xs font-semibold capitalize">
                {sub.status}
              </span>
            </CardHeader>
            <CardContent className="grid gap-4 text-sm sm:grid-cols-2">
              <div>
                <p>
                  <span className="text-muted-foreground">Inicio del periodo:</span>{' '}
                  {new Date(sub.currentPeriodStart).toLocaleDateString()}
                </p>
                <p>
                  <span className="text-muted-foreground">Renovación:</span>{' '}
                  {new Date(sub.currentPeriodEnd).toLocaleDateString()}
                </p>
                {sub.trialEndsAt && (
                  <p>
                    <span className="text-muted-foreground">Prueba hasta:</span>{' '}
                    {new Date(sub.trialEndsAt).toLocaleDateString()}
                  </p>
                )}
                {sub.cancelAtPeriodEnd && (
                  <p className="text-amber-600">Cancelación programada al final del periodo.</p>
                )}
                {sub.pendingPlan && (
                  <p>
                    <span className="text-muted-foreground">Cambio programado:</span>{' '}
                    {sub.pendingPlan.planName} v{sub.pendingPlan.version} en la próxima renovación.
                  </p>
                )}
              </div>
              <div>
                <p className="font-medium">Módulos contratados</p>
                <ul className="list-inside list-disc text-muted-foreground">
                  {sub.entitlements
                    .filter((e) => e.kind === 'capability')
                    .map((e) => (
                      <li key={e.capability}>{e.capability}</li>
                    ))}
                  {sub.entitlements
                    .filter((e) => e.kind === 'module')
                    .map((e) => (
                      <li key={e.moduleKey}>
                        {e.moduleKey}{' '}
                        <span className="text-xs">(configurado; aún no disponible)</span>
                      </li>
                    ))}
                </ul>
                {data.commercial.limits.length > 0 && (
                  <>
                    <p className="mt-2 font-medium">Límites comerciales</p>
                    <ul className="list-inside list-disc text-muted-foreground">
                      {data.commercial.limits.map((l) => (
                        <li key={l.limitKey}>
                          {l.limitKey}: {l.limitValue}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            </CardContent>
          </Card>

          {canManage && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Gestionar contrato</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="space-y-1.5 text-sm">
                    <span className="font-medium">
                      Cambiar de plan (aplica en la próxima renovación)
                    </span>
                    <select
                      className="h-10 w-full rounded-md border border-input bg-background px-3 sm:w-80"
                      value={newPriceId}
                      onChange={(e) => setNewPriceId(e.target.value)}
                      aria-label="Nuevo plan"
                    >
                      <option value="">Selecciona un plan publicado…</option>
                      {publicPlans.flatMap((plan) =>
                        plan.prices.map((price) => (
                          <option key={price.id} value={price.id}>
                            {plan.name} · {price.billingPeriod} ·{' '}
                            {formatMinorUnits(price.amountMinor, price.currency)}
                          </option>
                        )),
                      )}
                    </select>
                  </label>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || !newPriceId}
                    onClick={() =>
                      void act(
                        () => changeTenantPlan(tenantId, newPriceId),
                        'Cambio de plan programado para la próxima renovación.',
                      )
                    }
                  >
                    Programar cambio
                  </Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => cancelTenantSubscription(tenantId, 'at_period_end'),
                        'Cancelación programada al final del periodo.',
                      )
                    }
                  >
                    Cancelar al final del periodo
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-destructive"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => cancelTenantSubscription(tenantId, 'immediate'),
                        'Suscripción cancelada.',
                      )
                    }
                  >
                    Cancelar ahora
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Solo el propietario de la empresa puede modificar el contrato comercial.
                </p>
              </CardContent>
            </Card>
          )}

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Historial de pagos (simulados)</CardTitle>
              </CardHeader>
              <CardContent>
                {data.payments.length === 0 && (
                  <p className="text-sm text-muted-foreground">Sin pagos registrados.</p>
                )}
                <ul className="space-y-1.5 text-sm">
                  {data.payments.map((p) => (
                    <li key={p.id}>
                      {formatMinorUnits(p.amountMinor, p.currency)} ·{' '}
                      <span className="capitalize">{p.status}</span> ·{' '}
                      <span className="text-muted-foreground">
                        {new Date(p.createdAt).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Documentos de cobro internos</CardTitle>
              </CardHeader>
              <CardContent>
                {data.invoices.length === 0 && (
                  <p className="text-sm text-muted-foreground">Sin documentos.</p>
                )}
                <ul className="space-y-1.5 text-sm">
                  {data.invoices.map((inv) => (
                    <li key={inv.id}>
                      {inv.folio} · {formatMinorUnits(inv.totalMinor, inv.currency)} ·{' '}
                      <span className="capitalize">{inv.status}</span> ·{' '}
                      <span className="text-muted-foreground">
                        {new Date(inv.issuedAt).toLocaleDateString()}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {inv.items.map((item) => item.description).join('; ')}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-muted-foreground">
                  Documentos internos de cobro; no son comprobantes fiscales.
                </p>
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
