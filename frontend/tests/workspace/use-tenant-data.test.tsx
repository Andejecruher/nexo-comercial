import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTenantFetch, useTenantGate } from '@/hooks/workspace/use-tenant-data';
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

function context(tenantId: string): TenantWorkspaceContext {
  return {
    requestId: `r-${tenantId}`,
    actorType: 'user',
    userId: 'u',
    membershipId: 'm',
    membershipStatus: 'active',
    tenantId,
    tenantSlug: tenantId,
    roles: [],
    permissions: ['tenant.crm.read'],
    operationalModulesEnabled: false,
    capabilities: { ...CAPS_OFF, crm: true },
    branding: { primaryColor: '#111111', secondaryColor: '#222222' },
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

function Probe({
  fetcher,
}: {
  fetcher: (tenantId: string, signal: AbortSignal) => Promise<string>;
}) {
  const gate = useTenantGate({ capabilityEnabled: true, canRead: true });
  const { data } = useTenantFetch(gate, fetcher);
  return <p data-testid="value">{data ?? 'none'}</p>;
}

beforeEach(() => {
  useTenantWorkspaceStore.getState().reset();
});

describe('useTenantFetch tenant switch', () => {
  it('aborts the previous fetch and discards its late response', async () => {
    const lateA = deferred<string>();
    const fetcher = vi.fn((tenantId: string, signal: AbortSignal) => {
      if (tenantId === 'tenant-a') {
        return new Promise<string>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
          lateA.promise.then(resolve);
        });
      }
      return Promise.resolve(`datos-${tenantId}`);
    });

    const store = useTenantWorkspaceStore.getState();
    const genA = store.beginTransition('tenant-a');
    store.applyContext(genA, context('tenant-a'));
    render(<Probe fetcher={fetcher} />);

    const genB = store.beginTransition('tenant-b');
    store.applyContext(genB, context('tenant-b'));

    await waitFor(() => expect(screen.getByTestId('value').textContent).toBe('datos-tenant-b'));

    lateA.resolve('datos-tenant-a-tardios');
    await lateA.promise;
    // Late tenant A data must never overwrite tenant B.
    expect(screen.getByTestId('value').textContent).toBe('datos-tenant-b');
    const signals = fetcher.mock.calls.map((call) => call[1]);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('never calls the fetcher while the gate is closed', async () => {
    const fetcher = vi.fn(() => Promise.resolve('x'));
    render(<Probe fetcher={fetcher} />);
    expect(screen.getByTestId('value').textContent).toBe('none');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
