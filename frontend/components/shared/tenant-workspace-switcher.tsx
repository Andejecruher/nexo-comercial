'use client';

import { useTenantWorkspace, useTenantWorkspaceController } from './tenant-workspace-provider';

/**
 * Minimal workspace selector. It only lists tenants authorized by the backend
 * and delegates the transition to the provider; it never stores authorization.
 */
export function TenantWorkspaceSwitcher() {
  const { tenants, tenantId, phase, capabilities, error } = useTenantWorkspace();
  const { selectTenant } = useTenantWorkspaceController();
  const selectable = tenants.filter((tenant) => tenant.selectable);

  if (phase === 'revoked') {
    return (
      <p role="alert" className="text-sm text-destructive">
        La sesión fue revocada. Volvé a iniciar sesión.
      </p>
    );
  }

  return (
    <section aria-label="Espacio de trabajo" className="flex flex-col gap-1">
      <label className="text-sm font-medium" htmlFor="tenant-workspace">
        Empresa
      </label>
      <select
        id="tenant-workspace"
        className="rounded border px-2 py-1 text-sm"
        value={tenantId ?? ''}
        disabled={phase === 'transitioning' || phase === 'loading'}
        onChange={(event) => {
          const value = event.target.value;
          if (value) void selectTenant(value);
        }}
      >
        <option value="" disabled>
          Seleccioná una empresa
        </option>
        {selectable.map((tenant) => (
          <option key={tenant.id} value={tenant.id}>
            {tenant.name}
          </option>
        ))}
      </select>
      {phase === 'error' && (
        <p role="alert" className="text-sm text-destructive">
          No se pudo cambiar de empresa{error ? `: ${error}` : '.'}
        </p>
      )}
      {phase === 'ready' && !capabilities.messagingRead && (
        <p className="text-sm text-muted-foreground">Mensajería no disponible para esta empresa.</p>
      )}
    </section>
  );
}
