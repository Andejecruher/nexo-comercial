'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft } from 'lucide-react';
import { usePlatformTenant } from '@/hooks/platform/use-platform-tenant';
import { TenantStatusBadge } from '@/components/platform/tenant-status-badge';
import { TenantBrandMark } from '@/components/shared/brand/tenant-brand-mark';
import { TenantBrandingProvider } from '@/components/shared/tenant-branding-provider';
import {
  TENANT_STATUSES,
  updateTenantStatus,
  type TenantStatus,
} from '@/lib/platform/tenant-management-api';
import { toast } from 'sonner';
import { updateTenantBranding, updateTenantInfo } from '@/lib/platform/platform-admin-api';
import {
  BudgetPoliciesManager,
  TenantMembershipsAndRoles,
  TenantUsageTable,
} from '@/components/platform/tenant-admin-sections';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

const CAPABILITY_LABELS: Record<string, string> = {
  crm: 'CRM y contactos',
  tickets: 'Casos',
  campaigns: 'Campañas',
  templates: 'Plantillas',
  messaging_read: 'Lectura de mensajería',
  messaging_inbound: 'Mensajería entrante',
  messaging_outbound: 'Mensajería saliente',
  messaging_media: 'Multimedia de mensajería',
  messaging_realtime: 'Tiempo real',
  ai_execution: 'Ejecución de IA',
  workflows_execution: 'Ejecución de workflows',
  external_tools: 'Herramientas externas',
  provider_reconciliation: 'Reconciliación de proveedores',
  human_approval: 'Aprobación humana',
};

const CAPABILITY_DESCRIPTIONS: Record<string, string> = {
  crm: 'Contactos y CRM de la empresa. Requiere además permisos tenant.crm.*',
  tickets: 'Casos/tickets. Requiere permisos tenant.tickets.*',
  campaigns: 'Campañas comerciales (WhatsApp). Ejecutar requiere permiso específico.',
  templates: 'Plantillas de mensajes.',
  messaging_read: 'Lectura de mensajería.',
  messaging_inbound: 'Mensajería entrante.',
  messaging_outbound: 'Mensajería saliente — gate global TENANT_OUTBOUND_MESSAGING_ENABLED.',
  messaging_media: 'Multimedia de mensajería.',
  messaging_realtime: 'Tiempo real (websockets) de la empresa.',
  ai_execution: 'Ejecución de IA — gate global; nunca habilita proveedores por sí sola.',
  workflows_execution: 'Ejecución de workflows — gate global.',
  external_tools: 'Herramientas externas — gate global default-off.',
  provider_reconciliation: 'Reconciliación de proveedores — gate global default-off.',
  human_approval: 'Aprobación humana de operaciones externas — gate global default-off.',
};

export default function PlatformTenantDetailPage() {
  const params = useParams<{ id: string }>();
  const tenantId = params.id;
  const { tenant, capabilities, loading, error, pendingCapability, reload, toggleCapability } =
    usePlatformTenant(tenantId);

  const [targetStatus, setTargetStatus] = useState<TenantStatus | undefined>(undefined);
  const [reason, setReason] = useState('');
  const [statusReason, setStatusReason] = useState('');
  const [changingStatus, setChangingStatus] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [infoForm, setInfoForm] = useState({
    name: '',
    contactEmail: '',
    contactPhone: '',
    timezone: '',
    currency: '',
  });
  const [brandingForm, setBrandingForm] = useState({ primaryColor: '', secondaryColor: '' });
  const [savingInfo, setSavingInfo] = useState(false);
  const [savingBranding, setSavingBranding] = useState(false);

  useEffect(() => {
    if (!tenant) return;
    setInfoForm({
      name: tenant.name,
      contactEmail: tenant.contactEmail,
      contactPhone: tenant.contactPhone ?? '',
      timezone: tenant.timezone,
      currency: tenant.currency,
    });
    setBrandingForm({
      primaryColor: tenant.branding.primaryColor,
      secondaryColor: tenant.branding.secondaryColor,
    });
  }, [tenant]);

  const saveInfo = async () => {
    setSavingInfo(true);
    try {
      await updateTenantInfo(tenantId, {
        name: infoForm.name.trim(),
        contactEmail: infoForm.contactEmail.trim(),
        contactPhone: infoForm.contactPhone.trim(),
        timezone: infoForm.timezone.trim(),
        currency: infoForm.currency.trim().toUpperCase(),
      });
      toast.success('Datos de la empresa actualizados.');
      reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'No se pudieron guardar los datos.');
    } finally {
      setSavingInfo(false);
    }
  };

  const saveBranding = async () => {
    setSavingBranding(true);
    try {
      await updateTenantBranding(tenantId, brandingForm);
      toast.success('Branding actualizado.');
      reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'No se pudo guardar el branding.');
    } finally {
      setSavingBranding(false);
    }
  };

  const confirmStatusChange = async () => {
    if (!targetStatus) return;
    setChangingStatus(true);
    setActionError(undefined);
    try {
      await updateTenantStatus(
        tenantId,
        targetStatus,
        statusReason.trim() ? statusReason.trim() : undefined,
      );
      setTargetStatus(undefined);
      reload();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'No se pudo cambiar el estado.');
      setTargetStatus(undefined);
    } finally {
      setChangingStatus(false);
    }
  };

  return (
    <div className="space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <Link href="/platform/tenants">
          <ArrowLeft className="h-4 w-4" /> Empresas
        </Link>
      </Button>

      {loading && (
        <div className="space-y-4">
          <Skeleton className="h-10 w-72" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}

      {!loading && error && !tenant && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>No se pudo cargar la empresa</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <Button size="sm" variant="outline" onClick={reload}>
              Reintentar
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {tenant && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight">{tenant.name}</h1>
            <TenantStatusBadge status={tenant.status} />
            <span className="text-sm text-muted-foreground">{tenant.slug}</span>
          </div>

          {(error || actionError) && (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertTitle>Ocurrió un problema</AlertTitle>
              <AlertDescription>{actionError ?? error}</AlertDescription>
            </Alert>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Información</CardTitle>
                <CardDescription>Datos persistidos de la empresa.</CardDescription>
              </CardHeader>
              <CardContent>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                  <dt className="text-muted-foreground">Email de contacto</dt>
                  <dd className="break-all">{tenant.contactEmail}</dd>
                  <dt className="text-muted-foreground">Teléfono</dt>
                  <dd>{tenant.contactPhone ?? '—'}</dd>
                  <dt className="text-muted-foreground">Zona horaria</dt>
                  <dd>{tenant.timezone}</dd>
                  <dt className="text-muted-foreground">Moneda</dt>
                  <dd>{tenant.currency}</dd>
                  <dt className="text-muted-foreground">Propietario</dt>
                  <dd className="break-all">{tenant.ownerId ?? 'Sin propietario registrado'}</dd>
                  <dt className="text-muted-foreground">Alta</dt>
                  <dd>{new Date(tenant.createdAt).toLocaleString()}</dd>
                  <dt className="text-muted-foreground">Última actualización</dt>
                  <dd>{new Date(tenant.updatedAt).toLocaleString()}</dd>
                </dl>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Identidad visual</CardTitle>
                <CardDescription>Vista previa con el branding persistido.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <TenantBrandingProvider
                  primaryColor={tenant.branding.primaryColor}
                  secondaryColor={tenant.branding.secondaryColor}
                >
                  <div className="rounded-xl border p-4">
                    <TenantBrandMark name={tenant.name} logoUrl={tenant.branding.logoUrl} />
                    <div className="mt-3 flex gap-2">
                      <span className="inline-flex h-2.5 w-10 rounded-full bg-[var(--tenant-primary)]" />
                      <span className="inline-flex h-2.5 w-10 rounded-full bg-[var(--tenant-secondary)]" />
                    </div>
                  </div>
                </TenantBrandingProvider>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">Primario</dt>
                  <dd className="font-mono">{tenant.branding.primaryColor}</dd>
                  <dt className="text-muted-foreground">Secundario</dt>
                  <dd className="font-mono">{tenant.branding.secondaryColor}</dd>
                  <dt className="text-muted-foreground">Logo</dt>
                  <dd className="break-all">{tenant.branding.logoUrl ?? 'Sin logo'}</dd>
                </dl>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Editar datos generales</CardTitle>
              <CardDescription>
                Se guarda vía PATCH /tenants/:id y queda en auditoría.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                Nombre comercial
                <Input
                  value={infoForm.name}
                  onChange={(e) => setInfoForm({ ...infoForm, name: e.target.value })}
                />
              </label>
              <label className="space-y-1 text-sm">
                Email de contacto
                <Input
                  type="email"
                  value={infoForm.contactEmail}
                  onChange={(e) => setInfoForm({ ...infoForm, contactEmail: e.target.value })}
                />
              </label>
              <label className="space-y-1 text-sm">
                Teléfono (vacío = sin teléfono)
                <Input
                  value={infoForm.contactPhone}
                  onChange={(e) => setInfoForm({ ...infoForm, contactPhone: e.target.value })}
                />
              </label>
              <label className="space-y-1 text-sm">
                Zona horaria (IANA)
                <Input
                  value={infoForm.timezone}
                  onChange={(e) => setInfoForm({ ...infoForm, timezone: e.target.value })}
                />
              </label>
              <label className="space-y-1 text-sm">
                Moneda (ISO 4217)
                <Input
                  value={infoForm.currency}
                  onChange={(e) => setInfoForm({ ...infoForm, currency: e.target.value })}
                />
              </label>
              <div className="flex items-end">
                <Button
                  onClick={() => void saveInfo()}
                  disabled={savingInfo || !infoForm.name.trim() || !infoForm.contactEmail.trim()}
                >
                  {savingInfo ? 'Guardando…' : 'Guardar datos'}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Editar branding</CardTitle>
              <CardDescription>
                Colores hex de seis dígitos; se guarda vía PATCH /tenants/:id/branding.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-end gap-3">
              <label className="space-y-1 text-sm">
                Color primario
                <Input
                  value={brandingForm.primaryColor}
                  onChange={(e) =>
                    setBrandingForm({ ...brandingForm, primaryColor: e.target.value })
                  }
                  className="w-40 font-mono"
                />
              </label>
              <label className="space-y-1 text-sm">
                Color secundario
                <Input
                  value={brandingForm.secondaryColor}
                  onChange={(e) =>
                    setBrandingForm({ ...brandingForm, secondaryColor: e.target.value })
                  }
                  className="w-40 font-mono"
                />
              </label>
              <Button onClick={() => void saveBranding()} disabled={savingBranding}>
                {savingBranding ? 'Guardando…' : 'Guardar branding'}
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Estado de la empresa</CardTitle>
              <CardDescription>
                Cambiar el estado es una acción de plataforma auditada. Solo una empresa activa
                puede recibir capacidades habilitadas.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              <Select
                value={targetStatus ?? tenant.status}
                onValueChange={(value) => {
                  const next = value as TenantStatus;
                  if (next !== tenant.status) setTargetStatus(next);
                }}
              >
                <SelectTrigger className="w-52" aria-label="Nuevo estado">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TENANT_STATUSES.map((status) => (
                    <SelectItem key={status} value={status}>
                      {status}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                aria-label="Motivo del cambio de estado"
                placeholder="Motivo (se registra en auditoría)"
                className="w-72"
                value={statusReason}
                onChange={(e) => setStatusReason(e.target.value)}
                maxLength={500}
              />
              <p className="text-xs text-muted-foreground">
                Seleccioná un estado distinto para confirmar el cambio. Una empresa no puede volver
                a «pending».
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Capacidades</CardTitle>
              <CardDescription>
                Cada cambio escribe en el servidor y queda auditado. «Disponible» es el gate global;
                «Efectiva» combina gate global y fila de la empresa.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="max-w-md">
                <label htmlFor="capability-reason" className="text-sm font-medium">
                  Motivo (opcional, se registra en auditoría)
                </label>
                <Input
                  id="capability-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder="Ej.: habilitación local de demostración"
                  maxLength={500}
                />
              </div>

              {capabilities.length === 0 && (
                <p className="text-sm text-muted-foreground">Sin capacidades configuradas.</p>
              )}

              <ul className="divide-y">
                {capabilities.map((row) => {
                  const pending = pendingCapability === row.capability;
                  const cannotEnable = !row.enabled && tenant.status !== 'active';
                  return (
                    <li key={row.capability} className="flex flex-wrap items-center gap-3 py-3">
                      <div className="min-w-48 flex-1">
                        <p className="text-sm font-medium">
                          {CAPABILITY_LABELS[row.capability] ?? row.capability}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {CAPABILITY_DESCRIPTIONS[row.capability]}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          <code>{row.capability}</code>
                          {row.enabledBy ? ` · habilitada por ${row.enabledBy.slice(0, 8)}…` : ''}
                          {row.enabledAt
                            ? ` · desde ${new Date(row.enabledAt).toLocaleString()}`
                            : ''}
                          {row.reason ? ` · ${row.reason}` : ''}
                        </p>
                      </div>
                      <Badge variant={row.globallyAvailable ? 'default' : 'secondary'}>
                        {row.globallyAvailable ? 'Disponible' : 'Gate global cerrado'}
                      </Badge>
                      <Badge variant={row.effectivelyEnabled ? 'default' : 'outline'}>
                        {row.effectivelyEnabled ? 'Efectiva' : 'No efectiva'}
                      </Badge>
                      <Switch
                        aria-label={`${CAPABILITY_LABELS[row.capability] ?? row.capability}: ${
                          row.enabled ? 'deshabilitar' : 'habilitar'
                        }`}
                        checked={row.enabled}
                        disabled={pending || cannotEnable}
                        onCheckedChange={(checked) =>
                          void toggleCapability(
                            row.capability,
                            checked,
                            reason.trim() ? reason.trim() : undefined,
                          )
                        }
                      />
                      {cannotEnable && (
                        <span className="text-xs text-muted-foreground">
                          La empresa debe estar activa
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>

          <TenantMembershipsAndRoles tenantId={tenantId} />

          <BudgetPoliciesManager tenantId={tenantId} />

          <TenantUsageTable tenantId={tenantId} />
        </>
      )}

      <ConfirmDialog
        open={targetStatus !== undefined}
        onOpenChange={(open) => !open && setTargetStatus(undefined)}
        title="Confirmar cambio de estado"
        description={
          tenant && targetStatus
            ? `La empresa «${tenant.name}» pasará de ${tenant.status} a ${targetStatus}. Esta acción queda registrada en auditoría.`
            : undefined
        }
        confirmText="Cambiar estado"
        confirmingText="Cambiando…"
        confirming={changingStatus}
        variant={targetStatus === 'suspended' ? 'destructive' : 'default'}
        onConfirm={confirmStatusChange}
      />
    </div>
  );
}
