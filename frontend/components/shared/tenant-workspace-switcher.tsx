'use client';

import { useTenantWorkspace, useTenantWorkspaceController } from './tenant-workspace-provider';

/**
 * Workspace selector. It only lists tenants authorized by the backend and
 * delegates the transition to the provider; it never stores authorization.
 *
 * `compact` renders for headers: the accessible name stays "Empresa" but the
 * visible label is hidden.
 */
export function TenantWorkspaceSwitcher({ compact = false }: { compact?: boolean }) {
  const { tenants, tenantId, phase, capabilities, error } = useTenantWorkspace();
  const { selectTenant, refreshTenants } = useTenantWorkspaceController();
  const selectable = tenants.filter((tenant) => tenant.selectable);

  if (phase === 'revoked') {
    return (
      <p role="alert" className="text-sm text-destructive">
        La sesión fue revocada. Volvé a iniciar sesión.
      </p>
    );
  }

  const select = (
    <select
      id="tenant-workspace"
      aria-label="Empresa"
      className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-sm"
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
  );

  if (compact) {
    return (
      <section aria-label="Espacio de trabajo" className="flex min-w-0 flex-col gap-1">
        {select}
        {phase === 'error' && (
          <p role="alert" className="text-xs text-destructive">
            No se pudo cambiar de empresa{error ? `: ${error}` : '.'}
          </p>
        )}
      </section>
    );
  }

  return (
    <section aria-label="Espacio de trabajo" className="flex flex-col gap-1">
      <label className="text-sm font-medium" htmlFor="tenant-workspace">
        Empresa
      </label>
      {select}
      {phase === 'idle' && selectable.length === 0 && (
        <button
          type="button"
          className="text-left text-xs text-muted-foreground underline-offset-2 hover:underline"
          onClick={() => void refreshTenants()}
        >
          Sin empresas autorizadas. Actualizar.
        </button>
      )}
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
