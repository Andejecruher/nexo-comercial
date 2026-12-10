import { create } from 'zustand';
import {
  DEFAULT_BRANDING,
  disabledCapabilities,
  type TenantBranding,
  type TenantCapabilities,
  type TenantWorkspaceContext,
  type TenantWorkspaceSummary,
} from '@/lib/shared/tenant-workspace-api';

/**
 * Multi-workspace context store.
 *
 * Every transition increments a generation. Network responses are applied only
 * when their generation is still current, so a late response from tenant A can
 * never populate the workspace of tenant B. Private operational data is cleared
 * at the start of a transition and is never reused after a failure.
 */
export type TenantWorkspacePhase =
  | 'idle'
  | 'loading'
  | 'transitioning'
  | 'ready'
  | 'error'
  | 'revoked';

export interface TenantWorkspaceMembership {
  id: string;
  status: string;
}

interface TenantWorkspaceState {
  generation: number;
  phase: TenantWorkspacePhase;
  tenants: TenantWorkspaceSummary[];
  tenantId: string | undefined;
  tenantSlug: string | undefined;
  tenantStatus: 'pending' | 'active' | undefined;
  branding: TenantBranding;
  capabilities: TenantCapabilities;
  permissions: string[];
  membership: TenantWorkspaceMembership | undefined;
  error: string | undefined;

  beginList: () => number;
  setTenantList: (generation: number, tenants: TenantWorkspaceSummary[]) => boolean;
  beginTransition: (tenantId: string) => number;
  applyContext: (generation: number, context: TenantWorkspaceContext) => boolean;
  failTransition: (generation: number, message: string) => boolean;
  markRevoked: (generation?: number) => void;
  reset: () => void;
}

const initial = {
  generation: 0,
  phase: 'idle' as TenantWorkspacePhase,
  tenants: [] as TenantWorkspaceSummary[],
  tenantId: undefined,
  tenantSlug: undefined,
  tenantStatus: undefined,
  branding: { ...DEFAULT_BRANDING },
  capabilities: disabledCapabilities(),
  permissions: [] as string[],
  membership: undefined,
  error: undefined,
};

export const useTenantWorkspaceStore = create<TenantWorkspaceState>((set, get) => ({
  ...initial,

  beginList: () => {
    const generation = get().generation + 1;
    set({ ...initial, generation, phase: 'loading' });
    return generation;
  },

  setTenantList: (generation, tenants) => {
    if (generation !== get().generation) return false;
    set({ tenants, phase: 'idle' });
    return true;
  },

  beginTransition: (tenantId) => {
    const generation = get().generation + 1;
    // Clear every tenant-scoped value before the new context is authorized.
    set({
      ...initial,
      generation,
      phase: 'transitioning',
      tenants: get().tenants,
      tenantId,
    });
    return generation;
  },

  applyContext: (generation, context) => {
    const state = get();
    // Generation guards late responses; the tenant id guards a confused
    // response that belongs to another workspace.
    if (generation !== state.generation || context.tenantId !== state.tenantId) return false;
    set({
      phase: 'ready',
      tenantId: context.tenantId,
      tenantSlug: context.tenantSlug,
      tenantStatus: context.tenantStatus,
      branding: context.branding,
      capabilities: context.capabilities,
      permissions: context.permissions,
      membership: { id: context.membershipId, status: context.membershipStatus },
      error: undefined,
    });
    return true;
  },

  failTransition: (generation, message) => {
    if (generation !== get().generation) return false;
    // Never silently restore the previous tenant's private data.
    set({
      ...initial,
      generation,
      phase: 'error',
      tenants: get().tenants,
      error: message,
    });
    return true;
  },

  markRevoked: (generation) => {
    if (generation !== undefined && generation !== get().generation) return;
    set({
      ...initial,
      generation: get().generation,
      phase: 'revoked',
      tenants: [],
    });
  },

  reset: () => set({ ...initial }),
}));
