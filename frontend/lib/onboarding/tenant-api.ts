import { apiClient, type ApiResponse } from '@/lib/shared/api-client';
import { z } from 'zod';

const hex = z.string().regex(/^#[\da-f]{6}$/i);

export const ownerTenantSchema = z.object({
  tenant: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(['pending', 'active', 'inactive', 'suspended']),
    createdAt: z.string(),
  }),
  branding: z.object({
    primaryColor: hex,
    secondaryColor: hex,
    logoUrl: z.string().url().optional(),
  }),
  owner: z.object({
    fullName: z.string(),
    email: z.string().email(),
  }),
  accountStatus: z.enum(['pending_activation', 'active']),
});

export type OwnerTenantContext = z.infer<typeof ownerTenantSchema>;

/**
 * Fetches the authenticated Owner's own tenant. The backend resolves it from
 * the session user; the client never sends a tenant id.
 */
export async function fetchOwnerTenant(): Promise<ApiResponse<OwnerTenantContext>> {
  const response = await apiClient.get<unknown>('/owner/tenant', { cache: 'no-store' });
  if (!response.ok) return response;
  const parsed = ownerTenantSchema.safeParse(response.data);
  if (!parsed.success) {
    return { ok: false, status: 0, message: 'La respuesta del servidor no es válida.' };
  }
  return { ok: true, data: parsed.data };
}
