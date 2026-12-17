import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantWorkspaceContext } from '@/lib/shared/tenant-workspace-api';
import {
  TenantWorkspaceProvider,
  useTenantWorkspace,
  useTenantWorkspaceController,
} from '@/components/shared/tenant-workspace-provider';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantWorkspaceSwitcher } from '@/components/shared/tenant-workspace-switcher';

import type * as TenantWorkspaceApi from '@/lib/shared/tenant-workspace-api';

const api = vi.hoisted(() => ({
  listAuthorizedTenants: vi.fn(),
  selectTenantContext: vi.fn(),
  revalidateTenantContext: vi.fn(),
}));

vi.mock('@/lib/shared/tenant-workspace-api', async (importOriginal) => {
  const actual = await importOriginal<typeof TenantWorkspaceApi>();
  return {
    ...actual,
    listAuthorizedTenants: api.listAuthorizedTenants,
    selectTenantContext: api.selectTenantContext,
    revalidateTenantContext: api.revalidateTenantContext,
  };
});

function context(tenantId: string): TenantWorkspaceContext {
  return {
    requestId: `req-${tenantId}`,
    actorType: 'user',
    userId: 'user-1',
    membershipId: `membership-${tenantId}`,
    membershipStatus: 'active',
    tenantId,
    tenantSlug: `slug-${tenantId}`,
    roles: [],
    permissions: ['tenant.workspace.read'],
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
    branding: { primaryColor: '#101010', secondaryColor: '#202020' },
    kind: 'tenant',
    tenantStatus: 'active',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function Probe() {
  const { selectTenant } = useTenantWorkspaceController();
  const state = useTenantWorkspace();
  return (
    <div>
      <button onClick={() => void selectTenant('tenant-a')}>A</button>
      <button onClick={() => void selectTenant('tenant-b')}>B</button>
      <span data-testid="tenant">{state.tenantId ?? 'none'}</span>
      <span data-testid="phase">{state.phase}</span>
      <span data-testid="read">{state.capabilities.messagingRead ? 'on' : 'off'}</span>
    </div>
  );
}

describe('TenantWorkspaceProvider', () => {
  beforeEach(() => {
    useTenantWorkspaceStore.getState().reset();
    api.listAuthorizedTenants.mockReset().mockResolvedValue([]);
    api.selectTenantContext.mockReset();
    api.revalidateTenantContext.mockReset();
  });

  it('discards a late response from the previous tenant', async () => {
    const lateA = deferred<TenantWorkspaceContext>();
    api.selectTenantContext.mockImplementationOnce(() => lateA.promise);
    api.selectTenantContext.mockResolvedValueOnce(context('tenant-b'));
    api.revalidateTenantContext.mockResolvedValueOnce(context('tenant-b'));

    render(
      <TenantWorkspaceProvider>
        <Probe />
      </TenantWorkspaceProvider>,
    );
    await waitFor(() => expect(api.listAuthorizedTenants).toHaveBeenCalled());

    fireEvent.click(screen.getByText('A'));
    fireEvent.click(screen.getByText('B'));

    await waitFor(() => expect(screen.getByTestId('tenant').textContent).toBe('tenant-b'));
    expect(screen.getByTestId('read').textContent).toBe('on');

    await act(async () => {
      lateA.resolve(context('tenant-a'));
      await lateA.promise;
    });

    expect(screen.getByTestId('tenant').textContent).toBe('tenant-b');
    expect(screen.getByTestId('phase').textContent).toBe('ready');
  });

  it('lists only authorized/selectable tenants and selects through the provider', async () => {
    const summary = (id: string, selectable: boolean) => ({
      id,
      name: `Tenant ${id}`,
      slug: id,
      status: 'active' as const,
      membershipId: `m-${id}`,
      membershipStatus: 'active' as const,
      roles: [],
      permissions: [],
      selectable,
      operationalModulesEnabled: false as const,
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
    });
    api.listAuthorizedTenants.mockResolvedValueOnce([
      summary('tenant-a', true),
      summary('tenant-b', false),
    ]);
    api.selectTenantContext.mockResolvedValueOnce(context('tenant-a'));
    api.revalidateTenantContext.mockResolvedValueOnce(context('tenant-a'));

    render(
      <TenantWorkspaceProvider>
        <TenantWorkspaceSwitcher />
      </TenantWorkspaceProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'Tenant tenant-a' })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('option', { name: 'Tenant tenant-b' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Empresa'), { target: { value: 'tenant-a' } });
    await waitFor(() => expect(api.selectTenantContext).toHaveBeenCalled());
    expect(api.selectTenantContext.mock.calls[0][0]).toBe('tenant-a');
  });

  it('does not keep the previous tenant data when the new selection fails', async () => {
    api.selectTenantContext.mockResolvedValueOnce(context('tenant-a'));
    api.revalidateTenantContext.mockResolvedValueOnce(context('tenant-a'));
    api.selectTenantContext.mockRejectedValueOnce(new Error('TENANT_ACCESS_DENIED'));

    render(
      <TenantWorkspaceProvider>
        <Probe />
      </TenantWorkspaceProvider>,
    );
    await waitFor(() => expect(api.listAuthorizedTenants).toHaveBeenCalled());

    fireEvent.click(screen.getByText('A'));
    await waitFor(() => expect(screen.getByTestId('tenant').textContent).toBe('tenant-a'));

    fireEvent.click(screen.getByText('B'));
    await waitFor(() => expect(screen.getByTestId('phase').textContent).toBe('error'));

    expect(screen.getByTestId('tenant').textContent).toBe('none');
    expect(screen.getByTestId('read').textContent).toBe('off');
  });
});
