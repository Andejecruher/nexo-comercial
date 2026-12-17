'use client';

import { type Department, departmentsApi } from '@/lib/shared/catalog-api';
import { listCrmDepartments } from '@/lib/shared/tenant-crm-api';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { useCallback, useEffect, useMemo, useState } from 'react';

const CATALOG_PAGE_SIZE = 100;

export interface UseDepartmentCatalogResult {
  departments: Department[];
  loading: boolean;
  error: string | null;
  slugToId: (slug: string) => string | undefined;
  idToSlug: (id: string) => string | undefined;
  refresh: () => Promise<void>;
}

/**
 * Carga TODO el catálogo de departamentos activos (paginado) y expone mapas
 * slug <-> id. Es idóneo para traducir payloads realtime a identificadores
 * estables de preferencias.
 *
 * En un workspace de empresa usa la API tenant-aware; la ruta global
 * `/admin/departments` es de personal de plataforma y responde 403 al owner.
 */
export function useDepartmentCatalog(): UseDepartmentCatalogResult {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tenantId = useTenantWorkspaceStore((state) => state.tenantId);
  const tenants = useTenantWorkspaceStore((state) => state.tenants);
  const workspacePhase = useTenantWorkspaceStore((state) => state.phase);
  const workspaceGeneration = useTenantWorkspaceStore((state) => state.generation);

  const fetchAll = useCallback(async () => {
    const waitingForWorkspace =
      tenantId === undefined &&
      (workspaceGeneration === 0 ||
        tenants.length > 0 ||
        workspacePhase === 'loading' ||
        workspacePhase === 'transitioning');
    if (waitingForWorkspace) return;

    setLoading(true);
    setError(null);
    try {
      const all: Department[] = [];
      if (tenantId) {
        let cursor: string | undefined;
        do {
          const page = await listCrmDepartments(tenantId, {
            limit: CATALOG_PAGE_SIZE,
            ...(cursor !== undefined ? { cursor } : {}),
          });
          all.push(
            ...page.items
              .filter((department) => department.isActive)
              .map((department) => ({
                id: department.id,
                slug: department.slug,
                name: department.name,
                ...(department.description !== undefined
                  ? { description: department.description }
                  : {}),
                isActive: department.isActive,
                keywords: department.keywords,
                schedule: [],
                scheduleExceptions: [],
                createdAt: department.createdAt,
                updatedAt: department.updatedAt,
              })),
          );
          cursor = page.meta.nextCursor;
        } while (cursor);
      } else {
        let cursor: string | undefined;
        do {
          const result = await departmentsApi.list({
            limit: CATALOG_PAGE_SIZE,
            cursor,
            isActive: true,
          });
          if (!result.ok) {
            setError(result.message);
            break;
          }
          all.push(...result.data.departments);
          cursor = result.data.meta.nextCursor;
        } while (cursor);
      }
      setDepartments(all);
    } catch {
      setError('Error cargando catálogo de departamentos');
    } finally {
      setLoading(false);
    }
  }, [tenantId, tenants.length, workspacePhase, workspaceGeneration]);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  const slugToId = useCallback(
    (slug: string) => departments.find((d) => d.slug === slug)?.id,
    [departments],
  );

  const idToSlug = useCallback(
    (id: string) => departments.find((d) => d.id === id)?.slug,
    [departments],
  );

  return useMemo(
    () => ({ departments, loading, error, slugToId, idToSlug, refresh: fetchAll }),
    [departments, loading, error, slugToId, idToSlug, fetchAll],
  );
}
