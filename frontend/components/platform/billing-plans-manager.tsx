'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePlatformResource } from '@/hooks/platform/use-platform-admin';
import {
  archivePlan,
  createBillingPlan,
  createDraftVersion,
  listBillingPlans,
  publishPlanVersion,
  savePlanVersionDraft,
  type PlanRow,
} from '@/lib/platform/billing-admin-api';
import { formatMinorUnits, majorToMinor } from '@/lib/shared/public-billing-api';

const CAPABILITIES: Array<{ key: string; label: string }> = [
  { key: 'crm', label: 'CRM' },
  { key: 'tickets', label: 'Tickets' },
  { key: 'campaigns', label: 'Campañas' },
  { key: 'templates', label: 'Plantillas' },
  { key: 'messaging_read', label: 'Mensajería (lectura)' },
  { key: 'messaging_inbound', label: 'Mensajería (entrante)' },
  { key: 'messaging_outbound', label: 'Mensajería (saliente)' },
  { key: 'messaging_media', label: 'Mensajería (multimedia)' },
  { key: 'messaging_realtime', label: 'Mensajería (tiempo real)' },
  { key: 'ai_execution', label: 'Ejecución IA' },
  { key: 'workflows_execution', label: 'Workflows' },
  { key: 'external_tools', label: 'Herramientas externas' },
  { key: 'provider_reconciliation', label: 'Reconciliación de proveedores' },
  { key: 'human_approval', label: 'Aprobación humana' },
];

const FUTURE_MODULES = [
  { key: 'inventory', label: 'Inventario (configurable, aún no disponible)' },
  { key: 'catalog', label: 'Catálogo (configurable, aún no disponible)' },
];

function errMsg(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

function DraftEditor({ plan, versionId }: { plan: PlanRow; versionId: string }) {
  const version = plan.versions.find((v) => v.id === versionId);
  const monthly = version?.prices.find((p) => p.billingPeriod === 'monthly');
  const annual = version?.prices.find((p) => p.billingPeriod === 'annual');
  const [monthlyMajor, setMonthlyMajor] = useState(
    monthly ? formatMinorUnits(monthly.amountMinor, '').trim().replace(/\s.*$/, '') : '',
  );
  const [annualMajor, setAnnualMajor] = useState(
    annual ? formatMinorUnits(annual.amountMinor, '').trim().replace(/\s.*$/, '') : '',
  );
  const [currency, setCurrency] = useState(monthly?.currency ?? 'MXN');
  const [usersLimit, setUsersLimit] = useState(
    version?.entitlements.find((e) => e.limitKey === 'users')?.limitValue ?? '',
  );
  const [capabilities, setCapabilities] = useState<string[]>(
    () =>
      version?.entitlements.filter((e) => e.kind === 'capability').map((e) => e.capability ?? '') ??
      [],
  );
  const [modules, setModules] = useState<string[]>(
    () =>
      version?.entitlements.filter((e) => e.kind === 'module').map((e) => e.moduleKey ?? '') ?? [],
  );
  const [busy, setBusy] = useState(false);

  if (!version) return null;

  const toggle = (list: string[], set: (v: string[]) => void, key: string) =>
    set(list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);

  const buildPayload = () => {
    const prices: Array<{
      billingPeriod: 'monthly' | 'annual';
      currency: string;
      amountMinor: string;
    }> = [];
    if (monthlyMajor.trim()) {
      const minor = majorToMinor(monthlyMajor);
      if (minor === undefined)
        throw new Error('El precio mensual no es válido (usa un número como 499.00).');
      prices.push({ billingPeriod: 'monthly', currency, amountMinor: minor });
    }
    if (annualMajor.trim()) {
      const minor = majorToMinor(annualMajor);
      if (minor === undefined)
        throw new Error('El precio anual no es válido (usa un número como 4990.00).');
      prices.push({ billingPeriod: 'annual', currency, amountMinor: minor });
    }
    const entitlements: Array<
      | { kind: 'capability'; capability: string }
      | { kind: 'limit'; limitKey: string; limitValue: string }
      | { kind: 'module'; moduleKey: string }
    > = [
      ...capabilities.map((capability) => ({ kind: 'capability' as const, capability })),
      ...modules.map((moduleKey) => ({ kind: 'module' as const, moduleKey })),
    ];
    if (usersLimit.trim()) {
      if (!/^\d+$/.test(usersLimit.trim()))
        throw new Error('El límite de usuarios debe ser un entero.');
      entitlements.push({ kind: 'limit', limitKey: 'users', limitValue: usersLimit.trim() });
    }
    return { prices, entitlements };
  };

  const save = async () => {
    setBusy(true);
    try {
      const payload = buildPayload();
      await savePlanVersionDraft(plan.id, versionId, payload);
      toast.success(`Borrador v${version.version} guardado.`);
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo guardar el borrador.'));
    } finally {
      setBusy(false);
    }
  };

  const publish = async () => {
    setBusy(true);
    try {
      await publishPlanVersion(plan.id, versionId);
      toast.success(`Versión ${version.version} publicada. Los contratos vigentes no cambian.`);
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo publicar la versión.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 rounded-xl border border-border p-4">
      <p className="text-sm font-semibold">
        Versión {version.version} · <span className="capitalize">{version.status}</span>
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={`monthly-${versionId}`}>Precio mensual</Label>
          <Input
            id={`monthly-${versionId}`}
            inputMode="decimal"
            placeholder="499.00"
            value={monthlyMajor}
            onChange={(e) => setMonthlyMajor(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`annual-${versionId}`}>Precio anual</Label>
          <Input
            id={`annual-${versionId}`}
            inputMode="decimal"
            placeholder="4990.00"
            value={annualMajor}
            onChange={(e) => setAnnualMajor(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`currency-${versionId}`}>Moneda</Label>
          <select
            id={`currency-${versionId}`}
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
          >
            <option value="MXN">MXN</option>
            <option value="USD">USD</option>
            <option value="EUR">EUR</option>
          </select>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`users-${versionId}`}>Límite comercial de usuarios</Label>
        <Input
          id={`users-${versionId}`}
          inputMode="numeric"
          placeholder="25"
          value={usersLimit ?? ''}
          onChange={(e) => setUsersLimit(e.target.value)}
        />
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Módulos incluidos (entitlements)</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {CAPABILITIES.map((cap) => (
            <label key={cap.key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={capabilities.includes(cap.key)}
                onChange={() => toggle(capabilities, setCapabilities, cap.key)}
              />
              {cap.label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Módulos futuros (solo configuración)</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {FUTURE_MODULES.map((mod) => (
            <label key={mod.key} className="flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={modules.includes(mod.key)}
                onChange={() => toggle(modules, setModules, mod.key)}
              />
              {mod.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={() => void save()}>
          Guardar borrador
        </Button>
        <Button type="button" disabled={busy} onClick={() => void publish()}>
          Publicar versión
        </Button>
      </div>
    </div>
  );
}

export function BillingPlansManager() {
  const plans = usePlatformResource((signal) => listBillingPlans(signal), []);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
      plans.reload();
    } catch (cause) {
      toast.error(errMsg(cause, 'La operación falló.'));
    }
  };

  const create = async () => {
    if (!slug.trim() || !name.trim()) return;
    setCreating(true);
    try {
      await createBillingPlan({
        slug: slug.trim(),
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
      });
      toast.success('Plan creado con borrador v1. Configura precios y publícalo.');
      setSlug('');
      setName('');
      setDescription('');
      plans.reload();
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo crear el plan.'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Planes comerciales</h1>
        <p className="text-sm text-muted-foreground">
          Los precios y entitlements se configuran por versión. Publicar una versión nueva no
          modifica suscripciones ya contratadas.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Crear plan</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="plan-slug">Slug</Label>
            <Input
              id="plan-slug"
              placeholder="profesional"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="plan-name">Nombre</Label>
            <Input
              id="plan-name"
              placeholder="Profesional"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="plan-desc">Descripción (opcional)</Label>
            <Input
              id="plan-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div>
            <Button
              type="button"
              disabled={creating || !slug.trim() || !name.trim()}
              onClick={() => void create()}
            >
              Crear plan
            </Button>
          </div>
        </CardContent>
      </Card>

      {plans.loading && <p className="text-sm text-muted-foreground">Cargando planes…</p>}
      {plans.error && <p className="text-sm text-destructive">{plans.error}</p>}
      {plans.data?.length === 0 && (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            Todavía no hay planes configurados.
          </CardContent>
        </Card>
      )}

      {plans.data?.map((plan) => {
        const published = [...plan.versions].reverse().find((v) => v.status === 'published');
        return (
          <Card key={plan.id}>
            <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
              <div>
                <CardTitle className="text-base">{plan.name}</CardTitle>
                <p className="text-xs text-muted-foreground">
                  {plan.slug} · estado: {plan.status} · {plan.isPublic ? 'público' : 'no público'}
                </p>
                {published && (
                  <p className="mt-1 text-xs">
                    Publicada v{published.version}:{' '}
                    {published.prices
                      .map(
                        (p) => `${p.billingPeriod} ${formatMinorUnits(p.amountMinor, p.currency)}`,
                      )
                      .join(' · ') || 'sin precios'}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void act(
                      () => createDraftVersion(plan.id, published?.id),
                      'Nueva versión borrador creada (clonada desde la publicada).',
                    )
                  }
                >
                  Nueva versión
                </Button>
                {plan.status !== 'archived' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      void act(
                        () => archivePlan(plan.id),
                        'Plan archivado; dejó de mostrarse públicamente.',
                      )
                    }
                  >
                    Archivar
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {plan.versions
                .filter((v) => v.status === 'draft')
                .map((v) => (
                  <DraftEditor key={v.id} plan={plan} versionId={v.id} />
                ))}
              {plan.versions.filter((v) => v.status !== 'draft').length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Versiones inmutables:{' '}
                  {plan.versions
                    .filter((v) => v.status !== 'draft')
                    .map((v) => `v${v.version} (${v.status})`)
                    .join(' · ')}
                </p>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
