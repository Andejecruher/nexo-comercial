'use client';

import useSWR from 'swr';
import { usePermissions } from '@/hooks/shared/usePermissions';
import { useOptionalTenant } from '@/hooks/shared/useTenant';
import { apiClient } from '@/lib/shared/api-client';

/** La respuesta se consulta de nuevo al cambiar el tenant; el servidor valida cada mutación. */
export function useBoardAdmin() {
  const tenant = useOptionalTenant()?.activeTenant;
  const { isPlatformAdmin } = usePermissions();
  const { data } = useSWR(
    tenant?.tenant.id ? ['board-admin', tenant.tenant.id] : null,
    async () => {
      const result = await apiClient.get<{ user: { roles: string[]; isPlatformAdmin?: boolean } }>(
        '/auth/me',
      );
      if (!result.ok) return false;
      return Boolean(
        result.data.user.isPlatformAdmin || result.data.user.roles.includes('TENANT_ADMIN'),
      );
    },
    { revalidateOnFocus: false },
  );
  return Boolean(isPlatformAdmin || tenant?.isOwner || tenant?.role === 'tenant-admin' || data);
}
