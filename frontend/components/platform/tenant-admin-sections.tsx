'use client';

import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, MailPlus, PauseCircle, PlayCircle, RefreshCw, Send } from 'lucide-react';
import { usePlatformResource } from '@/hooks/platform/use-platform-admin';
import {
  assignMembershipRole,
  createBudgetPolicy,
  createTenantRole,
  disableBudgetPolicy,
  getBudgetCatalogues,
  inviteMember,
  listBudgetPolicies,
  listMemberships,
  listTenantPermissions,
  listTenantRoles,
  listUsage,
  removeMembershipRole,
  resendMemberInvitation,
  setMembershipStatus,
  updateTenantRole,
  type BudgetPolicyRow,
  type TenantMembershipRow,
  type TenantRoleRow,
} from '@/lib/platform/platform-admin-api';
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

const FALLBACK_OPERATIONS = [
  'ai.generate',
  'ai.tool',
  'quotation.request',
  'document.process',
  'document.ocr',
  'extraction.structured',
];
const FALLBACK_UNITS = [
  'input_tokens',
  'output_tokens',
  'requests',
  'quotation_requests',
  'document_pages',
];

function SectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertTriangle />
      <AlertTitle>No se pudo cargar</AlertTitle>
      <AlertDescription className="flex items-center justify-between gap-3">
        <span>{message}</span>
        <Button size="sm" variant="outline" onClick={onRetry}>
          Reintentar
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function errMsg(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

// ── Memberships & roles ───────────────────────────────────────────────────────

export function TenantMembershipsSection({ tenantId }: { tenantId: string }) {
  const memberships = usePlatformResource(
    (signal) => listMemberships(tenantId, signal),
    [tenantId],
  );
  const roles = usePlatformResource((signal) => listTenantRoles(tenantId, signal), [tenantId]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRoleIds, setInviteRoleIds] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);
  const [pending, setPending] = useState<string | undefined>(undefined);
  const roleList = roles.data ?? [];

  const reloadAll = () => {
    memberships.reload();
    roles.reload();
  };

  const submitInvite = async () => {
    if (!inviteEmail.trim()) return;
    setInviting(true);
    try {
      const result = await inviteMember(tenantId, {
        email: inviteEmail.trim(),
        ...(inviteName.trim() ? { fullName: inviteName.trim() } : {}),
        ...(inviteRoleIds.length ? { roleIds: inviteRoleIds } : {}),
      });
      toast.success(
        result.userCreated
          ? 'Cuenta creada en el servidor; invitación en estado «' + result.invitationStatus + '».'
          : 'Membresía creada para la cuenta existente.',
      );
      setInviteEmail('');
      setInviteName('');
      setInviteRoleIds([]);
      reloadAll();
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo invitar al usuario.'));
    } finally {
      setInviting(false);
    }
  };

  const toggleStatus = async (membership: TenantMembershipRow) => {
    setPending(membership.id);
    try {
      const next = membership.status === 'active' ? 'suspended' : 'active';
      await setMembershipStatus(tenantId, membership.id, {
        status: next,
        reason: 'Cambio desde administración de plataforma',
      });
      toast.success(next === 'active' ? 'Membresía reactivada.' : 'Membresía suspendida.');
      reloadAll();
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo cambiar la membresía.'));
    } finally {
      setPending(undefined);
    }
  };

  const resend = async (membership: TenantMembershipRow) => {
    try {
      const result = await resendMemberInvitation(tenantId, membership.id);
      toast.success(
        'Invitación reenviada al correo configurado (estado: ' + result.invitationStatus + ').',
      );
      memberships.reload();
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo reenviar la invitación.'));
    }
  };

  const changeRole = async (membership: TenantMembershipRow, roleId: string, assigned: boolean) => {
    try {
      if (assigned) await removeMembershipRole(tenantId, membership.id, roleId);
      else await assignMembershipRole(tenantId, membership.id, roleId);
      reloadAll();
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo actualizar el rol.'));
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MailPlus className="h-4 w-4" /> Invitar usuario
          </CardTitle>
          <CardDescription>
            Si la cuenta no existe, el servidor genera la contraseña temporal y la invitación de
            activación; nunca se muestra ninguna contraseña. Si la cuenta ya existe, se crea la
            membresía sin tomarla ni modificarla.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-2">
          <Input
            aria-label="Correo del usuario"
            placeholder="correo@empresa.test"
            className="w-64"
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
          />
          <Input
            aria-label="Nombre completo (solo cuentas nuevas)"
            placeholder="Nombre completo"
            className="w-52"
            value={inviteName}
            onChange={(e) => setInviteName(e.target.value)}
          />
          <Button onClick={() => void submitInvite()} disabled={inviting || !inviteEmail.trim()}>
            {inviting ? 'Invitando…' : 'Invitar'}
          </Button>
        </CardContent>
        {roleList.length > 0 && (
          <CardContent className="flex flex-wrap gap-3 pt-0">
            {roleList.map((role) => (
              <label key={role.id} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={inviteRoleIds.includes(role.id)}
                  onChange={(e) =>
                    setInviteRoleIds((prev) =>
                      e.target.checked ? [...prev, role.id] : prev.filter((id) => id !== role.id),
                    )
                  }
                />
                {role.name}
              </label>
            ))}
          </CardContent>
        )}
      </Card>

      {memberships.error && (
        <SectionError message={memberships.error} onRetry={memberships.reload} />
      )}

      <Card>
        <CardHeader>
          <CardTitle>Usuarios y membresías</CardTitle>
          <CardDescription>
            El propietario no puede suspenderse desde aquí; su rol Owner es invariante.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {memberships.loading && <Skeleton className="h-24 w-full" />}
          {!memberships.loading && memberships.data?.memberships.length === 0 && (
            <p className="text-sm text-muted-foreground">Sin membresías registradas.</p>
          )}
          {memberships.data?.memberships.map((membership) => (
            <div
              key={membership.id}
              className="flex flex-wrap items-center gap-3 rounded-xl border p-3"
            >
              <div className="min-w-52 flex-1">
                <p className="text-sm font-semibold">
                  {membership.user.fullName ?? membership.user.email}
                  {membership.isOwner && <Badge className="ml-2">Propietario</Badge>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {membership.user.email} · cuenta{' '}
                  {membership.user.isActive ? 'activa' : 'pendiente de activación'}
                  {membership.invitation ? ` · invitación ${membership.invitation.status}` : ''}
                </p>
              </div>
              <Badge variant={membership.status === 'active' ? 'default' : 'secondary'}>
                {membership.status}
              </Badge>
              <div className="flex flex-wrap items-center gap-1">
                {roleList.map((role) => {
                  const assigned = membership.roles.some((r) => r.id === role.id);
                  const protectedOwner = membership.isOwner && role.isOwnerRole;
                  return (
                    <Button
                      key={role.id}
                      size="sm"
                      variant={assigned ? 'default' : 'outline'}
                      disabled={protectedOwner || pending === membership.id}
                      onClick={() => void changeRole(membership, role.id, assigned)}
                      title={
                        protectedOwner
                          ? 'Rol Owner del propietario: no modificable'
                          : assigned
                            ? 'Retirar rol'
                            : 'Asignar rol'
                      }
                    >
                      {role.name}
                    </Button>
                  );
                })}
              </div>
              {!membership.user.isActive && (
                <Button size="sm" variant="ghost" onClick={() => void resend(membership)}>
                  <Send className="h-3.5 w-3.5" /> Reenviar invitación
                </Button>
              )}
              <Button
                size="sm"
                variant={membership.status === 'active' ? 'destructive' : 'outline'}
                disabled={membership.isOwner || pending === membership.id}
                onClick={() => void toggleStatus(membership)}
              >
                {membership.status === 'active' ? (
                  <PauseCircle className="h-3.5 w-3.5" />
                ) : (
                  <PlayCircle className="h-3.5 w-3.5" />
                )}
                {membership.status === 'active' ? 'Suspender' : 'Reactivar'}
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function PermissionCheckboxes({
  catalogue,
  selected,
  onChange,
}: {
  catalogue: { slug: string; name: string }[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  if (!catalogue.length)
    return <p className="text-xs text-muted-foreground">Sin permisos de tenant en el catálogo.</p>;
  return (
    <div className="flex max-h-44 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
      {catalogue.map((permission) => (
        <label key={permission.slug} className="flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={selected.includes(permission.slug)}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? [...selected, permission.slug]
                  : selected.filter((s) => s !== permission.slug),
              )
            }
          />
          <code>{permission.slug}</code>
        </label>
      ))}
    </div>
  );
}

export function TenantRolesManager({ tenantId }: { tenantId: string }) {
  const roles = usePlatformResource((signal) => listTenantRoles(tenantId, signal), [tenantId]);
  const permissions = usePlatformResource((signal) => listTenantPermissions(signal), []);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [editingRoleId, setEditingRoleId] = useState<string | undefined>(undefined);
  const [editSelected, setEditSelected] = useState<string[]>([]);

  const create = async () => {
    setCreating(true);
    try {
      await createTenantRole(tenantId, {
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        permissionSlugs: selected,
      });
      toast.success('Rol creado para la empresa.');
      setName('');
      setDescription('');
      setSelected([]);
      roles.reload();
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo crear el rol.'));
    } finally {
      setCreating(false);
    }
  };

  const savePermissions = async (role: TenantRoleRow) => {
    try {
      await updateTenantRole(tenantId, role.id, { permissionSlugs: editSelected });
      toast.success('Permisos del rol actualizados.');
      setEditingRoleId(undefined);
      roles.reload();
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudieron actualizar los permisos.'));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Roles de la empresa</CardTitle>
        <CardDescription>
          Roles tenant únicamente — nunca roles globales. El rol Owner no se modifica desde aquí.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {roles.error && <SectionError message={roles.error} onRetry={roles.reload} />}
        {roles.loading && <Skeleton className="h-20 w-full" />}
        {roles.data?.map((role) => (
          <div key={role.id} className="rounded-xl border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold">{role.name}</p>
              <code className="text-xs text-muted-foreground">{role.slug}</code>
              {role.isOwnerRole && <Badge>Owner</Badge>}
              <span className="text-xs text-muted-foreground">
                {role.memberCount ?? 0} membresía(s)
              </span>
              {!role.isOwnerRole && (
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  onClick={() => {
                    setEditingRoleId(editingRoleId === role.id ? undefined : role.id);
                    setEditSelected(role.permissions ?? []);
                  }}
                >
                  {editingRoleId === role.id ? 'Cerrar' : 'Editar permisos'}
                </Button>
              )}
            </div>
            {role.description && (
              <p className="mt-1 text-xs text-muted-foreground">{role.description}</p>
            )}
            <div className="mt-2 flex flex-wrap gap-1">
              {(role.permissions ?? []).map((slug) => (
                <Badge key={slug} variant="secondary">
                  <code>{slug}</code>
                </Badge>
              ))}
              {(role.permissions ?? []).length === 0 && (
                <span className="text-xs text-muted-foreground">Sin permisos</span>
              )}
            </div>
            {editingRoleId === role.id && (
              <div className="mt-3 space-y-2 border-t pt-3">
                <PermissionCheckboxes
                  catalogue={permissions.data ?? []}
                  selected={editSelected}
                  onChange={setEditSelected}
                />
                <Button size="sm" onClick={() => void savePermissions(role)}>
                  Guardar permisos
                </Button>
              </div>
            )}
          </div>
        ))}

        <div className="space-y-2 border-t pt-4">
          <p className="text-sm font-semibold">Crear rol</p>
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label="Nombre del rol"
              placeholder="Editor"
              className="w-48"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Input
              aria-label="Descripción"
              placeholder="Descripción (opcional)"
              className="w-64"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <Button onClick={() => void create()} disabled={creating || !name.trim()}>
              {creating ? 'Creando…' : 'Crear rol'}
            </Button>
          </div>
          <PermissionCheckboxes
            catalogue={permissions.data ?? []}
            selected={selected}
            onChange={setSelected}
          />
        </div>
      </CardContent>
    </Card>
  );
}

export function TenantMembershipsAndRoles({ tenantId }: { tenantId: string }) {
  return (
    <div className="space-y-4">
      <TenantMembershipsSection tenantId={tenantId} />
      <TenantRolesManager tenantId={tenantId} />
    </div>
  );
}

// ── Budgets ───────────────────────────────────────────────────────────────────

export function BudgetPoliciesManager({ tenantId }: { tenantId: string }) {
  const policies = usePlatformResource(
    (signal) => listBudgetPolicies(tenantId, signal),
    [tenantId],
  );
  const catalogues = usePlatformResource((signal) => getBudgetCatalogues(signal), []);
  const operations = catalogues.data?.operations ?? FALLBACK_OPERATIONS;
  const units = catalogues.data?.units ?? FALLBACK_UNITS;
  const [operation, setOperation] = useState(FALLBACK_OPERATIONS[0]!);
  const [unit, setUnit] = useState(FALLBACK_UNITS[0]!);
  const [periodKind, setPeriodKind] = useState<'daily' | 'monthly'>('monthly');
  const [providerId, setProviderId] = useState('');
  const [limitAmount, setLimitAmount] = useState('');
  const [status, setStatus] = useState<'active' | 'disabled'>('active');
  const [creating, setCreating] = useState(false);
  const [disableTarget, setDisableTarget] = useState<BudgetPolicyRow | undefined>(undefined);
  const [disabling, setDisabling] = useState(false);

  const create = async () => {
    if (!/^[0-9]+$/.test(limitAmount.trim())) {
      toast.error('El límite debe ser un entero exacto positivo.');
      return;
    }
    setCreating(true);
    try {
      await createBudgetPolicy(tenantId, {
        operation,
        unit,
        periodKind,
        limitAmount: limitAmount.trim(),
        status,
        ...(providerId.trim() ? { providerId: providerId.trim() } : {}),
      });
      toast.success('Política creada (nueva versión). La evidencia histórica no se modifica.');
      setLimitAmount('');
      policies.reload();
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo crear la política.'));
    } finally {
      setCreating(false);
    }
  };

  const confirmDisable = async () => {
    if (!disableTarget) return;
    setDisabling(true);
    try {
      await disableBudgetPolicy(tenantId, disableTarget.id);
      toast.success('Política deshabilitada.');
      setDisableTarget(undefined);
      policies.reload();
    } catch (cause) {
      toast.error(errMsg(cause, 'No se pudo deshabilitar la política.'));
    } finally {
      setDisabling(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cuotas y presupuestos operativos</CardTitle>
        <CardDescription>
          Límites locales de operación por proveedor, operación y unidad. No son límites de planes
          comerciales (Phase 4). Crear una política activa supersede a la anterior de la misma
          dimensión.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {policies.error && <SectionError message={policies.error} onRetry={policies.reload} />}
        {policies.loading && <Skeleton className="h-20 w-full" />}
        {!policies.loading && policies.data?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Sin políticas presupuestarias para esta empresa.
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th className="py-2 pr-3">Operación</th>
                <th className="py-2 pr-3">Unidad</th>
                <th className="py-2 pr-3">Proveedor</th>
                <th className="py-2 pr-3">Periodo</th>
                <th className="py-2 pr-3">Límite</th>
                <th className="py-2 pr-3">Versión</th>
                <th className="py-2 pr-3">Estado</th>
                <th className="py-2" aria-label="Acciones" />
              </tr>
            </thead>
            <tbody>
              {policies.data?.map((policy) => (
                <tr key={policy.id} className="border-b last:border-0">
                  <td className="py-2 pr-3">
                    <code>{policy.operation}</code>
                  </td>
                  <td className="py-2 pr-3">{policy.unit}</td>
                  <td className="py-2 pr-3">{policy.providerId ?? '—'}</td>
                  <td className="py-2 pr-3">{policy.periodKind}</td>
                  <td className="py-2 pr-3">{policy.limitAmount}</td>
                  <td className="py-2 pr-3">v{policy.version}</td>
                  <td className="py-2 pr-3">
                    <Badge variant={policy.status === 'active' ? 'default' : 'secondary'}>
                      {policy.status}
                    </Badge>
                  </td>
                  <td className="py-2">
                    {policy.status === 'active' && (
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => setDisableTarget(policy)}
                      >
                        Deshabilitar
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="space-y-2 border-t pt-4">
          <p className="text-sm font-semibold">Nueva política local</p>
          <div className="flex flex-wrap items-end gap-2">
            <Select value={operation} onValueChange={setOperation}>
              <SelectTrigger className="w-52" aria-label="Operación">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {operations.map((op) => (
                  <SelectItem key={op} value={op}>
                    {op}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={unit} onValueChange={setUnit}>
              <SelectTrigger className="w-48" aria-label="Unidad">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {units.map((u) => (
                  <SelectItem key={u} value={u}>
                    {u}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={periodKind}
              onValueChange={(v) => setPeriodKind(v as 'daily' | 'monthly')}
            >
              <SelectTrigger className="w-36" aria-label="Tipo de periodo">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">Diario</SelectItem>
                <SelectItem value="monthly">Mensual</SelectItem>
              </SelectContent>
            </Select>
            <Input
              aria-label="Proveedor (opcional)"
              placeholder="Proveedor (opcional)"
              className="w-40"
              value={providerId}
              onChange={(e) => setProviderId(e.target.value)}
            />
            <Input
              aria-label="Límite entero"
              placeholder="Límite (entero)"
              inputMode="numeric"
              className="w-40"
              value={limitAmount}
              onChange={(e) => setLimitAmount(e.target.value)}
            />
            <Select value={status} onValueChange={(v) => setStatus(v as 'active' | 'disabled')}>
              <SelectTrigger className="w-36" aria-label="Estado">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Activa</SelectItem>
                <SelectItem value="disabled">Deshabilitada</SelectItem>
              </SelectContent>
            </Select>
            <Button onClick={() => void create()} disabled={creating || !limitAmount.trim()}>
              {creating ? 'Creando…' : 'Crear política'}
            </Button>
          </div>
        </div>
      </CardContent>

      <ConfirmDialog
        open={disableTarget !== undefined}
        onOpenChange={(open) => !open && setDisableTarget(undefined)}
        title="Deshabilitar política"
        description={
          disableTarget
            ? `La política ${disableTarget.operation} (${disableTarget.unit}) v${disableTarget.version} dejará de admitir reservas. El historial no se elimina.`
            : undefined
        }
        confirmText="Deshabilitar"
        confirmingText="Deshabilitando…"
        confirming={disabling}
        variant="destructive"
        onConfirm={confirmDisable}
      />
    </Card>
  );
}

// ── Usage ─────────────────────────────────────────────────────────────────────

export function TenantUsageTable({ tenantId }: { tenantId: string }) {
  const usage = usePlatformResource(
    (signal) => listUsage({ tenantId, limit: 50, signal }),
    [tenantId],
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Consumo registrado</CardTitle>
        <CardDescription>
          Proyección de periodos por operación y unidad (sin sumar unidades incompatibles ni
          convertir a dinero).{' '}
          <Link className="underline" href={`/platform/auditoria?tenantId=${tenantId}`}>
            Ver auditoría de la empresa
          </Link>
        </CardDescription>
      </CardHeader>
      <CardContent>
        {usage.error && <SectionError message={usage.error} onRetry={usage.reload} />}
        {usage.loading && <Skeleton className="h-20 w-full" />}
        {!usage.loading && usage.data?.periods.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Todavía no hay consumo registrado para esta empresa.
          </p>
        )}
        {usage.data && usage.data.periods.length > 0 && (
          <UsagePeriodsTable periods={usage.data.periods} />
        )}
      </CardContent>
    </Card>
  );
}

export function UsagePeriodsTable({
  periods,
}: {
  periods: Awaited<ReturnType<typeof listUsage>>['periods'];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[860px] text-left text-sm">
        <thead>
          <tr className="border-b text-xs text-muted-foreground">
            <th className="py-2 pr-3">Empresa</th>
            <th className="py-2 pr-3">Operación</th>
            <th className="py-2 pr-3">Unidad</th>
            <th className="py-2 pr-3">Periodo</th>
            <th className="py-2 pr-3">Límite</th>
            <th className="py-2 pr-3">Reservado</th>
            <th className="py-2 pr-3">Consumido</th>
            <th className="py-2 pr-3">Incierto</th>
            <th className="py-2 pr-3">Overage</th>
            <th className="py-2 pr-3">Disponible</th>
          </tr>
        </thead>
        <tbody>
          {periods.map((period) => (
            <tr key={period.id} className="border-b last:border-0">
              <td className="py-2 pr-3">{period.tenantName ?? period.tenantSlug ?? '—'}</td>
              <td className="py-2 pr-3">
                <code>{period.operation}</code>
              </td>
              <td className="py-2 pr-3">{period.unit}</td>
              <td className="py-2 pr-3 text-xs">
                {new Date(period.periodStart).toLocaleDateString()} →{' '}
                {new Date(period.periodEnd).toLocaleDateString()}
              </td>
              <td className="py-2 pr-3">{period.limit}</td>
              <td className="py-2 pr-3">{period.reserved}</td>
              <td className="py-2 pr-3">{period.consumed}</td>
              <td className="py-2 pr-3">{period.uncertain}</td>
              <td className="py-2 pr-3">{period.overage}</td>
              <td className="py-2 pr-3">{period.available}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PaginationControls({
  offset,
  limit,
  total,
  onPage,
}: {
  offset: number;
  limit: number;
  total: number;
  onPage: (offset: number) => void;
}) {
  return (
    <div className="flex items-center gap-3 text-sm">
      <Button
        variant="outline"
        size="sm"
        disabled={offset <= 0}
        onClick={() => onPage(Math.max(0, offset - limit))}
      >
        Anterior
      </Button>
      <span className="text-muted-foreground">{total} registro(s)</span>
      <Button
        variant="outline"
        size="sm"
        disabled={offset + limit >= total}
        onClick={() => onPage(offset + limit)}
      >
        Siguiente
      </Button>
      <RefreshCw className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
    </div>
  );
}
