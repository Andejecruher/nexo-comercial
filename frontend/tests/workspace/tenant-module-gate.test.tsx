import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { TenantModuleGate } from '@/components/workspace/tenant-module-gate';
import type { TenantWorkspaceContext } from '@/lib/shared/tenant-workspace-api';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';

const CAPS_OFF = {
  crm: false,
  messagingRead: false,
  messagingInbound: false,
  messagingOutbound: false,
  messagingMedia: false,
  tickets: false,
  campaigns: false,
  templates: false,
  messagingRealtime: false,
  aiExecution: false,
  inventory: false,
  catalog: false,
} as const;

function applyReady(overrides: Partial<TenantWorkspaceContext>) {
  const store = useTenantWorkspaceStore.getState();
  const generation = store.beginTransition('tenant-a');
  const context: TenantWorkspaceContext = {
    requestId: 'r',
    actorType: 'user',
    userId: 'u',
    membershipId: 'm',
    membershipStatus: 'active',
    tenantId: 'tenant-a',
    tenantSlug: 'a',
    roles: [],
    permissions: ['tenant.crm.read'],
    operationalModulesEnabled: false,
    capabilities: { ...CAPS_OFF, crm: true },
    branding: { primaryColor: '#111111', secondaryColor: '#222222' },
    kind: 'tenant',
    tenantStatus: 'active',
    ...overrides,
  };
  expect(store.applyContext(generation, context)).toBe(true);
}

function renderGate(capabilityEnabled: boolean, canRead: boolean) {
  return render(
    <TenantModuleGate
      moduleLabel="Contactos"
      capabilityEnabled={capabilityEnabled}
      canRead={canRead}
    >
      <p>contenido privado</p>
    </TenantModuleGate>,
  );
}

beforeEach(() => {
  useTenantWorkspaceStore.getState().reset();
});

describe('TenantModuleGate', () => {
  it('renders children only when ready, capability on and permission present', () => {
    applyReady({});
    renderGate(true, true);
    expect(screen.getByText('contenido privado')).toBeTruthy();
  });

  it('shows a capability-disabled state without calling the module', () => {
    applyReady({ capabilities: { ...CAPS_OFF, crm: false } });
    renderGate(false, true);
    expect(screen.queryByText('contenido privado')).toBeNull();
    expect(screen.getAllByText(/no está habilitado/).length).toBeGreaterThan(0);
  });

  it('shows a forbidden state when the capability is on but the permission is missing', () => {
    applyReady({ permissions: ['tenant.workspace.read'] });
    renderGate(true, false);
    expect(screen.queryByText('contenido privado')).toBeNull();
    expect(screen.getByText(/Sin permiso/)).toBeTruthy();
  });

  it('shows a no-tenant state after a failed transition', () => {
    const store = useTenantWorkspaceStore.getState();
    const generation = store.beginTransition('tenant-a');
    store.failTransition(generation, 'TENANT_CONTEXT_FAILED');
    renderGate(true, true);
    expect(screen.queryByText('contenido privado')).toBeNull();
    expect(screen.getByText(/Sin empresa seleccionada/)).toBeTruthy();
  });
});
