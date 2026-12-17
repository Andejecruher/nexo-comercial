import { beforeEach, describe, expect, it } from 'vitest';
import type { TenantWorkspaceContext } from '@/lib/shared/tenant-workspace-api';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';

function context(
  tenantId: string,
  overrides: Partial<TenantWorkspaceContext> = {},
): TenantWorkspaceContext {
  return {
    requestId: `req-${tenantId}`,
    actorType: 'user',
    userId: 'user-1',
    membershipId: `membership-${tenantId}`,
    membershipStatus: 'active',
    tenantId,
    tenantSlug: `slug-${tenantId}`,
    roles: [{ id: 'role-1', name: 'Owner', slug: 'owner' }],
    permissions: ['tenant.workspace.read', 'tenant.messaging.read'],
    operationalModulesEnabled: false,
    capabilities: {
      crm: false,
      messagingRead: true,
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
    },
    branding: { primaryColor: '#112233', secondaryColor: '#445566' },
    kind: 'tenant',
    tenantStatus: 'active',
    ...overrides,
  };
}

describe('tenant workspace store', () => {
  beforeEach(() => {
    useTenantWorkspaceStore.getState().reset();
  });

  it('defaults to deny: no tenant, no permissions and every capability disabled', () => {
    const state = useTenantWorkspaceStore.getState();
    expect(state.tenantId).toBeUndefined();
    expect(state.permissions).toEqual([]);
    expect(state.capabilities).toEqual({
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
    });
  });

  it('applies an authorized context', () => {
    const store = useTenantWorkspaceStore.getState();
    const generation = store.beginTransition('tenant-a');
    expect(store.applyContext(generation, context('tenant-a'))).toBe(true);
    const state = useTenantWorkspaceStore.getState();
    expect(state.phase).toBe('ready');
    expect(state.tenantId).toBe('tenant-a');
    expect(state.capabilities.messagingRead).toBe(true);
    expect(state.permissions).toContain('tenant.messaging.read');
  });

  it('clears every tenant-scoped value when a transition starts', () => {
    const store = useTenantWorkspaceStore.getState();
    const generation = store.beginTransition('tenant-a');
    store.applyContext(generation, context('tenant-a'));

    useTenantWorkspaceStore.getState().beginTransition('tenant-b');
    const state = useTenantWorkspaceStore.getState();
    expect(state.phase).toBe('transitioning');
    expect(state.tenantId).toBe('tenant-b');
    expect(state.permissions).toEqual([]);
    expect(state.membership).toBeUndefined();
    expect(state.capabilities.messagingRead).toBe(false);
    expect(state.branding).toEqual({ primaryColor: '#2563EB', secondaryColor: '#0F172A' });
  });

  it('discards a late response from a previous tenant', () => {
    const store = useTenantWorkspaceStore.getState();
    const staleGeneration = store.beginTransition('tenant-a');
    useTenantWorkspaceStore.getState().beginTransition('tenant-b');

    expect(
      useTenantWorkspaceStore.getState().applyContext(staleGeneration, context('tenant-a')),
    ).toBe(false);
    const state = useTenantWorkspaceStore.getState();
    expect(state.tenantId).toBe('tenant-b');
    expect(state.phase).toBe('transitioning');
    expect(state.permissions).toEqual([]);
  });

  it('does not restore the previous tenant data after a failed transition', () => {
    const store = useTenantWorkspaceStore.getState();
    const first = store.beginTransition('tenant-a');
    store.applyContext(first, context('tenant-a'));

    const second = useTenantWorkspaceStore.getState().beginTransition('tenant-b');
    expect(useTenantWorkspaceStore.getState().failTransition(second, 'denied')).toBe(true);

    const state = useTenantWorkspaceStore.getState();
    expect(state.phase).toBe('error');
    expect(state.tenantId).toBeUndefined();
    expect(state.permissions).toEqual([]);
    expect(state.capabilities.messagingRead).toBe(false);
    expect(state.error).toBe('denied');
  });

  it('ignores a tenant list response that arrived after a transition', () => {
    const store = useTenantWorkspaceStore.getState();
    const listGeneration = store.beginList();
    useTenantWorkspaceStore.getState().beginTransition('tenant-a');

    expect(
      useTenantWorkspaceStore.getState().setTenantList(listGeneration, [
        {
          id: 'tenant-a',
          name: 'A',
          slug: 'a',
          status: 'active',
          membershipId: 'm',
          membershipStatus: 'active',
          roles: [],
          permissions: [],
          selectable: true,
          operationalModulesEnabled: false,
          capabilities: {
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
          },
          branding: { primaryColor: '#000000', secondaryColor: '#ffffff' },
        },
      ]),
    ).toBe(false);
    expect(useTenantWorkspaceStore.getState().tenants).toEqual([]);
  });

  it('rejects a context that belongs to a different tenant', () => {
    const store = useTenantWorkspaceStore.getState();
    const generation = store.beginTransition('tenant-b');
    expect(store.applyContext(generation, context('tenant-a'))).toBe(false);
    const state = useTenantWorkspaceStore.getState();
    expect(state.phase).toBe('transitioning');
    expect(state.permissions).toEqual([]);
  });

  it('marks a revoked session and removes authorized tenants', () => {
    const store = useTenantWorkspaceStore.getState();
    const generation = store.beginTransition('tenant-a');
    store.applyContext(generation, context('tenant-a'));

    useTenantWorkspaceStore.getState().markRevoked(generation);
    const state = useTenantWorkspaceStore.getState();
    expect(state.phase).toBe('revoked');
    expect(state.tenants).toEqual([]);
    expect(state.permissions).toEqual([]);
  });
});
