'use client';

import { useAuth } from '@/hooks/shared/useAuth';
import { globalRealtimeManager } from '@/lib/shared/realtime/global-manager';
import { fetchMyTenants, type TenantMembership } from '@/lib/shared/tenant-api';
import { pickActiveTenant } from '@/lib/shared/tenant-selection';
import {
  ACTIVE_TENANT_STORAGE_KEY,
  clearActiveTenant,
  readActiveTenant,
  setActiveTenantId as persistActiveTenantId,
  TENANT_ERROR_EVENT,
} from '@/lib/shared/tenant-storage';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

export type TenantStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

export interface TenantContextValue {
  /** Tenants the authenticated user belongs to. */
  tenants: TenantMembership[];
  /** Currently selected tenant with its branding and membership role. */
  activeTenant: TenantMembership | undefined;
  status: TenantStatus;
  error: string | undefined;
  /** Switches workspace, persists it and resets tenant-scoped in-memory state. */
  setActiveTenant: (tenantId: string) => void;
  refreshTenants: () => Promise<void>;
}

const TenantContext = createContext<TenantContextValue | undefined>(undefined);

export function TenantProvider({ children }: { children: React.ReactNode }) {
  const { user, status: authStatus } = useAuth();
  const userId = user?.id;
  const [tenants, setTenants] = useState<TenantMembership[]>([]);
  const [activeTenantId, setActiveTenantIdState] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<TenantStatus>('idle');
  const [error, setError] = useState<string | undefined>(undefined);
  const requestRef = useRef(0);

  const load = useCallback(async (id: string) => {
    const requestId = ++requestRef.current;
    setStatus('loading');
    setError(undefined);

    const response = await fetchMyTenants();
    if (requestRef.current !== requestId) return;

    if (!response.ok) {
      setTenants([]);
      setActiveTenantIdState(undefined);
      setStatus('error');
      setError(response.message);
      return;
    }

    setTenants(response.data);
    if (response.data.length === 0) {
      setActiveTenantIdState(undefined);
      clearActiveTenant();
      setStatus('empty');
      return;
    }

    const saved = readActiveTenant();
    const picked = pickActiveTenant(
      response.data,
      saved?.userId === id ? saved.tenantId : undefined,
    );
    if (picked) {
      persistActiveTenantId(id, picked.tenant.id);
      setActiveTenantIdState(picked.tenant.id);
    }
    setStatus('ready');
  }, []);

  useEffect(() => {
    if (authStatus === 'authenticated' && userId) {
      void load(userId);
      return;
    }

    if (authStatus === 'unauthenticated') {
      // Invalidate any in-flight load and drop tenant state between sessions.
      requestRef.current += 1;
      setTenants([]);
      setActiveTenantIdState(undefined);
      setStatus('idle');
      setError(undefined);
      clearActiveTenant();
    }
  }, [authStatus, userId, load]);

  // A tenant-scoped request failed (invalid tenant, lost membership, ambiguity):
  // reload the accessible list and let the selection rules recover the UI.
  useEffect(() => {
    if (!userId) return;
    const activeUserId = userId;

    function handleTenantError(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      if (typeof detail !== 'object' || detail === null || !('code' in detail)) return;
      const { code } = detail;
      if (typeof code !== 'string' || !code.startsWith('TENANT_')) return;
      void load(activeUserId);
    }

    window.addEventListener(TENANT_ERROR_EVENT, handleTenantError);
    return () => window.removeEventListener(TENANT_ERROR_EVENT, handleTenantError);
  }, [userId, load]);

  // Keep other tabs of the same user on the same workspace.
  useEffect(() => {
    if (!userId) return;

    function handleStorage(event: StorageEvent) {
      if (event.key !== ACTIVE_TENANT_STORAGE_KEY) return;
      const record = readActiveTenant();
      if (!record || record.userId !== userId) return;
      if (record.tenantId === activeTenantId) return;
      setActiveTenantIdState(record.tenantId);
      globalRealtimeManager.handleTenantChange();
    }

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [userId, activeTenantId]);

  const setActiveTenant = useCallback(
    (tenantId: string) => {
      if (!userId || tenantId === activeTenantId) return;
      if (!tenants.some((membership) => membership.tenant.id === tenantId)) return;

      persistActiveTenantId(userId, tenantId);
      setActiveTenantIdState(tenantId);
      // Drops notifications, conversation state and room subscriptions, then
      // reconnects so the Socket.IO handshake carries the new tenant.
      globalRealtimeManager.handleTenantChange();
    },
    [userId, activeTenantId, tenants],
  );

  const refreshTenants = useCallback(async () => {
    if (userId) await load(userId);
  }, [userId, load]);

  const activeTenant = useMemo(
    () => tenants.find((membership) => membership.tenant.id === activeTenantId),
    [tenants, activeTenantId],
  );

  const value = useMemo<TenantContextValue>(
    () => ({
      tenants,
      activeTenant,
      status,
      error,
      setActiveTenant,
      refreshTenants,
    }),
    [tenants, activeTenant, status, error, setActiveTenant, refreshTenants],
  );

  return <TenantContext.Provider value={value}>{children}</TenantContext.Provider>;
}

export function useOptionalTenant(): TenantContextValue | undefined {
  return useContext(TenantContext);
}

export function useTenant(): TenantContextValue {
  const context = useOptionalTenant();
  if (!context) {
    throw new Error('useTenant debe usarse dentro de <TenantProvider>.');
  }
  return context;
}
