'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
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

export default function PlatformTenantDetailPage() {
  const params = useParams<{ id: string }>();
  const tenantId = params.id;
  const { tenant, capabilities, loading, error, pendingCapability, reload, toggleCapability } =
    usePlatformTenant(tenantId);

  const [targetStatus, setTargetStatus] = useState<TenantStatus | undefined>(undefined);
  const [reason, setReason] = useState('');
  const [changingStatus, setChangingStatus] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const confirmStatusChange = async () => {
    if (!targetStatus) return;
    setChangingStatus(true);
    setActionError(undefined);
    try {
      await updateTenantStatus(tenantId, targetStatus);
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
              <p className="text-xs text-muted-foreground">
                Seleccioná un estado distinto para confirmar el cambio.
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
                          <code>{row.capability}</code>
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
