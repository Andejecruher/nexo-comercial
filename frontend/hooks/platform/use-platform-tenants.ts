'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  listTenants,
  type PlatformTenantSummary,
  type TenantListMeta,
  type TenantStatus,
} from '@/lib/platform/tenant-management-api';

export interface PlatformTenantFilters {
  search?: string;
  status?: TenantStatus;
  limit?: number;
  cursor?: string;
}

/**
 * Lists tenants through the platform API. Aborted requests never write state,
 * so changing filters quickly cannot show results from a previous query.
 */
export function usePlatformTenants(filters: PlatformTenantFilters = {}) {
  const { search, status, limit = 50, cursor } = filters;
  const [tenants, setTenants] = useState<PlatformTenantSummary[]>([]);
  const [meta, setMeta] = useState<TenantListMeta | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [generation, setGeneration] = useState(0);

  const reload = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    listTenants({
      ...(search ? { search } : {}),
      ...(status ? { status } : {}),
      ...(cursor ? { cursor } : {}),
      limit,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setTenants(result.tenants);
        setMeta(result.meta);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : 'No se pudieron cargar las empresas.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [search, status, limit, cursor, generation]);

  return { tenants, meta, loading, error, reload };
}
