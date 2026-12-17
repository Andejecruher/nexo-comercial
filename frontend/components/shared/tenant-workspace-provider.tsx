'use client';

import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from 'react';
import {
  listAuthorizedTenants,
  revalidateTenantContext,
  selectTenantContext,
} from '@/lib/shared/tenant-workspace-api';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { TenantBrandingProvider } from './tenant-branding-provider';

export interface TenantWorkspaceController {
  selectTenant: (tenantId: string) => Promise<void>;
  refreshTenants: () => Promise<void>;
  reset: () => void;
}

const TenantWorkspaceControllerContext = createContext<TenantWorkspaceController | undefined>(
  undefined,
);

/**
 * Provides the selected workspace and a safe transition operation.
 *
 * A transition (1) increments the generation, (2) clears tenant-scoped state,
 * (3) aborts in-flight requests, (4) authorizes the selection on the server and
 * (5) applies the context only if its generation is still current. Late
 * responses from another tenant are discarded.
 */
export function TenantWorkspaceProvider({ children }: { children: ReactNode }) {
  const phase = useTenantWorkspaceStore((state) => state.phase);
  const branding = useTenantWorkspaceStore((state) => state.branding);
  const abortRef = useRef<AbortController | undefined>(undefined);

  const refreshTenants = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const store = useTenantWorkspaceStore.getState();
    const generation = store.beginList();
    try {
      const tenants = await listAuthorizedTenants(controller.signal);
      store.setTenantList(generation, tenants);
    } catch (error) {
      if (controller.signal.aborted) return;
      store.failTransition(
        generation,
        error instanceof Error ? error.message : 'TENANT_LIST_FAILED',
      );
    }
  }, []);

  const selectTenant = useCallback(async (tenantId: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const store = useTenantWorkspaceStore.getState();
    const generation = store.beginTransition(tenantId);
    try {
      const context = await selectTenantContext(tenantId, controller.signal);
      if (!store.applyContext(generation, context)) return;
      // Defense in depth: revalidate through the tenant middleware.
      const revalidated = await revalidateTenantContext(tenantId, controller.signal);
      useTenantWorkspaceStore.getState().applyContext(generation, revalidated);
    } catch (error) {
      if (controller.signal.aborted) return;
      useTenantWorkspaceStore
        .getState()
        .failTransition(
          generation,
          error instanceof Error ? error.message : 'TENANT_CONTEXT_FAILED',
        );
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await refreshTenants();
      const state = useTenantWorkspaceStore.getState();
      // A single-workspace account lands directly in its workspace; with more
      // than one the switcher stays the explicit choice.
      if (state.tenants.length === 1 && state.tenantId === undefined) {
        await selectTenant(state.tenants[0]!.id);
      }
    })();
    return () => abortRef.current?.abort();
  }, [refreshTenants, selectTenant]);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    useTenantWorkspaceStore.getState().reset();
  }, []);

  return (
    <TenantWorkspaceControllerContext.Provider value={{ selectTenant, refreshTenants, reset }}>
      <TenantBrandingProvider
        primaryColor={phase === 'ready' ? branding.primaryColor : undefined}
        secondaryColor={phase === 'ready' ? branding.secondaryColor : undefined}
      >
        {children}
      </TenantBrandingProvider>
    </TenantWorkspaceControllerContext.Provider>
  );
}

export function useTenantWorkspaceController(): TenantWorkspaceController {
  const value = useContext(TenantWorkspaceControllerContext);
  if (!value)
    throw new Error('useTenantWorkspaceController must be used inside TenantWorkspaceProvider');
  return value;
}

export function useTenantWorkspace() {
  return useTenantWorkspaceStore();
}
