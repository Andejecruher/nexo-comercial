import { apiClient, type ApiResponse } from '@/lib/shared/api-client';
import { z } from 'zod';

const hex = z.string().regex(/^#[\da-f]{6}$/i);

const tenantMembershipSchema = z.object({
  tenant: z.object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(['pending', 'active', 'inactive', 'suspended']),
  }),
  branding: z.object({
    primaryColor: hex,
    secondaryColor: hex,
    logoUrl: z.string().url().optional(),
  }),
  isOwner: z.boolean(),
  role: z.string().nullable(),
  permissions: z.array(z.string()).optional(),
});

const tenantMembershipsSchema = z.object({ memberships: z.array(tenantMembershipSchema) });

export type TenantMembership = z.infer<typeof tenantMembershipSchema>;

/**
 * Fetches every tenant the authenticated user can access, with branding.
 * The backend resolves the list from the session user.
 */
export async function fetchMyTenants(): Promise<ApiResponse<TenantMembership[]>> {
  const response = await apiClient.get<unknown>('/tenants/mine', { cache: 'no-store' });
  if (!response.ok) return response;

  const parsed = tenantMembershipsSchema.safeParse(response.data);
  if (!parsed.success) {
    return { ok: false, status: 0, message: 'La respuesta del servidor no es válida.' };
  }
  return { ok: true, data: parsed.data.memberships };
}
