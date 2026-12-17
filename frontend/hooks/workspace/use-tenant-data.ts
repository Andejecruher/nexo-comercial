'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import type { TenantCapabilities } from '@/lib/shared/tenant-workspace-api';

export type TenantGateState =
  | 'loading'
  | 'no-tenant'
  | 'capability-disabled'
  | 'forbidden'
  | 'ready';

export interface TenantGate {
  state: TenantGateState;
  tenantId: string | undefined;
  generation: number;
  phase: string;
  permissions: string[];
  capabilities: TenantCapabilities;
  error: string | undefined;
  /** True only when a tenant is ready, the capability is on and a read permission exists. */
  canLoad: boolean;
}

/**
 * Resolves the tenant gate for a workspace module. Capability and permission
 * are independent checks: module availability is not authorization, and a
 * permission without the capability still cannot load private data.
 */
export function useTenantGate(options: {
  capabilityEnabled: boolean;
  canRead: boolean;
}): TenantGate {
  const phase = useTenantWorkspaceStore((s) => s.phase);
  const tenantId = useTenantWorkspaceStore((s) => s.tenantId);
  const generation = useTenantWorkspaceStore((s) => s.generation);
  const permissions = useTenantWorkspaceStore((s) => s.permissions);
  const capabilities = useTenantWorkspaceStore((s) => s.capabilities);
  const error = useTenantWorkspaceStore((s) => s.error);

  let state: TenantGateState;
  if (phase === 'ready' && tenantId) {
    if (!options.capabilityEnabled) state = 'capability-disabled';
    else if (!options.canRead) state = 'forbidden';
    else state = 'ready';
  } else if (phase === 'error' || phase === 'revoked') {
    state = 'no-tenant';
  } else if (phase === 'idle' && generation === 0) {
    state = 'loading';
  } else {
    state = 'loading';
  }

  return {
    state,
    tenantId: state === 'ready' ? tenantId : undefined,
    generation,
    phase,
    permissions,
    capabilities,
    error,
    canLoad: state === 'ready',
  };
}

export interface TenantFetchState<T> {
  data: T | undefined;
  loading: boolean;
  error: string | undefined;
  reload: () => void;
}

/**
 * Loads tenant-scoped data with the tenant id + workspace generation as the
 * cancellation key. Changing tenant aborts the in-flight request and any late
 * response is discarded, so tenant A data can never render under tenant B.
 * When the gate is closed the fetcher never runs and no global API is called.
 */
export function useTenantFetch<T>(
  gate: TenantGate,
  fetcher: (tenantId: string, signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[] = [],
): TenantFetchState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [reloadKey, setReloadKey] = useState(0);
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  const reload = useCallback(() => setReloadKey((value) => value + 1), []);

  const { canLoad, tenantId, generation } = gate;

  useEffect(() => {
    if (!canLoad || !tenantId) {
      setData(undefined);
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    fetcherRef
      .current(tenantId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (useTenantWorkspaceStore.getState().generation !== generation) return;
        setData(result);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        if (useTenantWorkspaceStore.getState().generation !== generation) return;
        setError(cause instanceof Error ? cause.message : 'No se pudieron cargar los datos.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canLoad, tenantId, generation, reloadKey, ...deps]);

  return { data, loading, error, reload };
}

/** Distinguishes the backend denial classes the UI must surface honestly. */
export function describeTenantError(message: string | undefined): string {
  if (!message) return 'No se pudieron cargar los datos.';
  if (/403|permission|capability|forbidden|disabled/i.test(message)) {
    return 'No tenés autorización para esta operación en la empresa seleccionada.';
  }
  if (/401|unauthorized|sesión|session/i.test(message)) {
    return 'Tu sesión expiró. Iniciá sesión nuevamente.';
  }
  if (/404|not found|no existe/i.test(message)) {
    return 'El recurso solicitado no existe o ya no está disponible.';
  }
  return message;
}
