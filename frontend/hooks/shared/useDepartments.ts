/**
 * useDepartments Hook — Departments catalog management
 *
 * Fetching con paginación backend, CRUD operations con optimistic updates, soft delete/activación.
 */

'use client';

import {
  type CreateDepartmentPayload,
  type Department,
  departmentsApi,
  type UpdateDepartmentPayload,
} from '@/lib/shared/catalog-api';
import {
  createCrmDepartment,
  deactivateCrmDepartment,
  listCrmDepartments,
  updateCrmDepartment,
  type TenantCrmDepartment,
} from '@/lib/shared/tenant-crm-api';
import { useTenantWorkspaceStore } from '@/store/shared/use-tenant-workspace-store';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

/** Maps the tenant CRM shape onto the legacy panel shape used by the views. */
function toDepartment(department: TenantCrmDepartment): Department {
  return {
    id: department.id,
    slug: department.slug,
    name: department.name,
    ...(department.description !== undefined ? { description: department.description } : {}),
    isActive: department.isActive,
    keywords: department.keywords,
    schedule: [],
    scheduleExceptions: [],
    createdAt: department.createdAt,
    updatedAt: department.updatedAt,
  };
}

const failure = (error: unknown) => ({
  ok: false as const,
  message: error instanceof Error ? error.message : 'Error inesperado',
});

export interface UseDepartmentsOptions {
  autoFetch?: boolean;
  pageSize?: number;
}

export function useDepartments(options: UseDepartmentsOptions = {}) {
  const { autoFetch = true, pageSize = 50 } = options;
  const tenantId = useTenantWorkspaceStore((state) => state.tenantId);
  const workspacePhase = useTenantWorkspaceStore((state) => state.phase);
  const tenants = useTenantWorkspaceStore((state) => state.tenants);
  const workspaceGeneration = useTenantWorkspaceStore((state) => state.generation);

  // ─── State ─────────────────────────────────────────────────────────────────
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  // Pagination
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [totalCount, setTotalCount] = useState(0);
  const [cursorHistory, setCursorHistory] = useState<Array<string | undefined>>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'inactive'>('all');

  // ─── Fetch ─────────────────────────────────────────────────────────────────
  const fetchDepartments = useCallback(
    async (targetCursor?: string) => {
      setLoading(true);
      setError(undefined);

      // Ensure limit <= 100
      const limit = Math.min(pageSize, 100);

      // Map activeFilter to backend isActive param
      const isActiveParam =
        activeFilter === 'active' ? true : activeFilter === 'inactive' ? false : undefined;

      if (
        tenantId === undefined &&
        (workspaceGeneration === 0 ||
          tenants.length > 0 ||
          workspacePhase === 'loading' ||
          workspacePhase === 'transitioning')
      ) {
        // A tenant workspace is resolving (or exists): the global panel route
        // is neither authorized nor the right source. Wait for selection.
        setLoading(false);
        return;
      }

      if (tenantId) {
        try {
          const page = await listCrmDepartments(tenantId, {
            limit,
            ...(targetCursor !== undefined ? { cursor: targetCursor } : {}),
            ...(search.trim() ? { search: search.trim() } : {}),
          });
          const rows = page.items.map(toDepartment);
          setDepartments(
            isActiveParam === undefined
              ? rows
              : rows.filter((department) => department.isActive === isActiveParam),
          );
          setCursor(page.meta.nextCursor);
          setHasNextPage(page.meta.hasNextPage);
          setTotalCount(page.meta.count);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Error al cargar departamentos';
          setError(message);
          toast.error('Error al cargar departamentos', { description: message });
        } finally {
          setLoading(false);
        }
        return;
      }

      const result = await departmentsApi.list({
        limit,
        cursor: targetCursor,
        search: search.trim() || undefined,
        isActive: isActiveParam,
      });

      if (result.ok) {
        setDepartments(result.data.departments);
        setCursor(result.data.meta.nextCursor);
        setHasNextPage(result.data.meta.hasNextPage);
        setTotalCount(result.data.meta.count);
      } else {
        setError(result.message);
        toast.error('Error al cargar departamentos', { description: result.message });
      }

      setLoading(false);
    },
    [pageSize, search, activeFilter, tenantId, tenants.length, workspacePhase, workspaceGeneration],
  );

  useEffect(() => {
    if (autoFetch) {
      // Reset to first page when filters change
      setCursorHistory([]);
      fetchDepartments(undefined);
    }
  }, [autoFetch, search, activeFilter, fetchDepartments]);

  // ─── Pagination Navigation ─────────────────────────────────────────────────

  const nextPage = useCallback(() => {
    if (!hasNextPage || !cursor) return;

    // Save current state to history
    setCursorHistory((prev) => [...prev, cursorHistory[cursorHistory.length - 1] || undefined]);

    // Fetch next page
    fetchDepartments(cursor);
  }, [hasNextPage, cursor, cursorHistory, fetchDepartments]);

  const previousPage = useCallback(() => {
    if (cursorHistory.length === 0) return;

    // Get previous cursor
    const newHistory = [...cursorHistory];
    const previousCursor = newHistory.pop();
    setCursorHistory(newHistory);

    // Fetch previous page
    fetchDepartments(previousCursor);
  }, [cursorHistory, fetchDepartments]);

  const firstPage = useCallback(() => {
    setCursorHistory([]);
    fetchDepartments(undefined);
  }, [fetchDepartments]);

  // ─── CRUD Operations ───────────────────────────────────────────────────────

  const createDepartment = useCallback(
    async (payload: CreateDepartmentPayload) => {
      // Optimistic update
      const tempId = `temp-${Date.now()}`;
      const optimisticDepartment: Department = {
        id: tempId,
        slug: payload.slug,
        name: payload.name,
        description: payload.description,
        isActive: payload.isActive ?? true,
        keywords: payload.keywords ?? [],
        schedule: payload.schedule ?? [],
        scheduleExceptions: payload.scheduleExceptions ?? [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      setDepartments((prev) => [optimisticDepartment, ...prev]);

      const result = tenantId
        ? await createCrmDepartment(tenantId, {
            slug: payload.slug,
            name: payload.name,
            ...(payload.description !== undefined ? { description: payload.description } : {}),
            isActive: payload.isActive ?? true,
            ...(payload.keywords !== undefined ? { keywords: payload.keywords } : {}),
          })
            .then((department) => ({
              ok: true as const,
              data: { department: toDepartment(department) },
            }))
            .catch(failure)
        : await departmentsApi.create(payload);

      if (result.ok) {
        // Replace optimistic with real, then refresh to get accurate pagination
        setDepartments((prev) => prev.map((d) => (d.id === tempId ? result.data.department : d)));
        toast.success('Departamento creado exitosamente');

        // Refresh first page to show new item
        setTimeout(() => firstPage(), 500);

        return { success: true, data: result.data.department };
      } else {
        // Rollback
        setDepartments((prev) => prev.filter((d) => d.id !== tempId));
        toast.error('Error al crear departamento', { description: result.message });
        return { success: false, error: result.message };
      }
    },
    [firstPage, tenantId],
  );

  const updateDepartment = useCallback(
    async (id: string, payload: UpdateDepartmentPayload) => {
      // Backup for rollback
      const backup = departments.find((d) => d.id === id);
      if (!backup) return { success: false, error: 'Departamento no encontrado' };

      // El slug es inmutable tras el alta (validado en backend). Aquí no se
      // envía slug en el payload, así que no se requiere una validación extra.

      // Optimistic update
      setDepartments((prev) =>
        prev.map((d) =>
          d.id === id ? { ...d, ...payload, updatedAt: new Date().toISOString() } : d,
        ),
      );

      const result = tenantId
        ? await updateCrmDepartment(tenantId, id, {
            ...(payload.name !== undefined ? { name: payload.name } : {}),
            ...(payload.description !== undefined ? { description: payload.description } : {}),
            ...(payload.isActive !== undefined ? { isActive: payload.isActive } : {}),
            ...(payload.keywords !== undefined ? { keywords: payload.keywords } : {}),
          })
            .then((department) => ({
              ok: true as const,
              data: { department: toDepartment(department) },
            }))
            .catch(failure)
        : await departmentsApi.update(id, payload);

      if (result.ok) {
        // Replace with real data
        setDepartments((prev) => prev.map((d) => (d.id === id ? result.data.department : d)));
        toast.success('Departamento actualizado exitosamente');
        return { success: true, data: result.data.department };
      } else {
        // Rollback
        setDepartments((prev) => prev.map((d) => (d.id === id ? backup : d)));
        toast.error('Error al actualizar departamento', {
          description: result.message,
        });
        return { success: false, error: result.message };
      }
    },
    [departments, tenantId],
  );

  const toggleDepartment = useCallback(
    async (id: string) => {
      // Backup for rollback
      const backup = departments.find((d) => d.id === id);
      if (!backup) return { success: false, error: 'Departamento no encontrado' };

      // Validación: departamento "general" no se puede desactivar
      if (backup.slug === 'general' && backup.isActive) {
        toast.error('El departamento "general" no puede ser desactivado');
        return { success: false, error: 'El departamento "general" está protegido' };
      }

      const newState = !backup.isActive;

      // Optimistic update
      setDepartments((prev) =>
        prev.map((d) =>
          d.id === id ? { ...d, isActive: newState, updatedAt: new Date().toISOString() } : d,
        ),
      );

      // Si desactiva, usa DELETE. Si activa, usa PATCH
      const result = tenantId
        ? newState
          ? await updateCrmDepartment(tenantId, id, { isActive: true })
              .then(() => ({ ok: true as const }))
              .catch(failure)
          : await deactivateCrmDepartment(tenantId, id)
              .then(() => ({ ok: true as const }))
              .catch(failure)
        : newState
          ? await departmentsApi.update(id, { isActive: true })
          : await departmentsApi.delete(id);

      if (result.ok) {
        // Success - optimistic update ya está aplicado
        toast.success(newState ? 'Departamento activado' : 'Departamento desactivado');

        // Refresh current page to get accurate data
        setTimeout(() => {
          fetchDepartments(cursorHistory[cursorHistory.length - 1]);
        }, 500);

        return { success: true };
      } else {
        // Rollback
        setDepartments((prev) => prev.map((d) => (d.id === id ? backup : d)));
        toast.error(
          newState ? 'Error al activar departamento' : 'Error al desactivar departamento',
          { description: result.message },
        );
        return { success: false, error: result.message };
      }
    },
    [departments, cursorHistory, fetchDepartments, tenantId],
  );

  return {
    // Data
    departments,
    loading,
    error,

    // Pagination
    hasNextPage,
    hasPreviousPage: cursorHistory.length > 0,
    totalCount,
    pageSize,
    currentPage: cursorHistory.length + 1,

    // Filters
    search,
    setSearch,
    activeFilter,
    setActiveFilter,

    // Actions
    refresh: firstPage,
    nextPage,
    previousPage,
    firstPage,
    createDepartment,
    updateDepartment,
    toggleDepartment,
  };
}
