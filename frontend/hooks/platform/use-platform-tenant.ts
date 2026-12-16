'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  getTenant,
  listTenantCapabilities,
  setTenantCapability,
  type PlatformTenantDetail,
  type TenantCapabilityRow,
} from '@/lib/platform/tenant-management-api';

/**
 * Tenant detail plus its capability matrix. Capability changes are explicit
 * server writes; the local row is only updated with the server's answer.
 */
export function usePlatformTenant(tenantId: string) {
  const [tenant, setTenant] = useState<PlatformTenantDetail | undefined>(undefined);
  const [capabilities, setCapabilities] = useState<TenantCapabilityRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [pendingCapability, setPendingCapability] = useState<string | undefined>(undefined);
  const [generation, setGeneration] = useState(0);

  const reload = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    Promise.all([
      getTenant(tenantId, controller.signal),
      listTenantCapabilities(tenantId, controller.signal),
    ])
      .then(([detail, rows]) => {
        if (controller.signal.aborted) return;
        setTenant(detail);
        setCapabilities(rows);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : 'No se pudo cargar la empresa.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [tenantId, generation]);

  const toggleCapability = useCallback(
    async (capability: string, enabled: boolean, reason?: string) => {
      setPendingCapability(capability);
      setError(undefined);
      try {
        const result = await setTenantCapability(tenantId, capability, enabled, reason);
        setCapabilities((rows) =>
          rows.map((row) =>
            row.capability === result.capability
              ? {
                  ...row,
                  enabled: result.enabled,
                  effectivelyEnabled: row.globallyAvailable && result.enabled,
                }
              : row,
          ),
        );
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'No se pudo actualizar la capacidad.');
      } finally {
        setPendingCapability(undefined);
      }
    },
    [tenantId],
  );

  return {
    tenant,
    capabilities,
    loading,
    error,
    pendingCapability,
    reload,
    toggleCapability,
  };
}
