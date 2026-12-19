import { apiClient } from '@/lib/shared/api-client';
import { receiptSchema, schema, slugSchema, type TenantService } from './model';

export { fetchOwnerTenant, saveOwnerBranding } from '@/lib/shared/tenant/owner-branding-api';

/**
 * Real registration service.
 *
 * Reuses the shared HTTP client, which:
 * - never sets `Content-Type` for `FormData` (the browser adds the boundary);
 * - applies timeouts/base URL through the shared configuration;
 * - keeps the public calls unauthenticated.
 */
export const httpTenantService: TenantService = {
  demo: false,

  async checkSlug(slug) {
    const value = slugSchema.parse(slug);
    const response = await apiClient.get<{ slug: string; available: boolean }>(
      `/public/tenants/check-slug?${new URLSearchParams({ slug: value }).toString()}`,
      { skipAuth: true, cache: 'no-store' },
    );
    if (!response.ok) throw new Error('No se pudo comprobar el identificador.');
    return response.data.available;
  },

  async register(values, logo) {
    const parsed = schema.parse(values);
    const body = new FormData();
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value.length > 0) body.append(key, value);
    }
    if (logo) body.append('logo', logo);

    const response = await apiClient.post<unknown>('/public/tenants', body, { skipAuth: true });
    if (!response.ok) {
      throw new Error(registrationErrorMessage(response.status, response.message));
    }
    return receiptSchema.parse(response.data);
  },

  async resendInvitation(email) {
    const response = await apiClient.post(
      '/public/tenants/resend-invitation',
      { email },
      { skipAuth: true },
    );
    if (!response.ok) {
      throw new Error('No pudimos reenviar la invitación. Intentá nuevamente en unos minutos.');
    }
  },
};

function registrationErrorMessage(status: number, serverMessage: string): string {
  if (status === 409) {
    if (/correo|email|cuenta/i.test(serverMessage)) return serverMessage;
    return 'El identificador ya está en uso. Elegí otro en el primer paso.';
  }
  if (status === 413) return 'El logotipo supera el tamaño máximo permitido.';
  if (status === 415) return 'El formato del logotipo no es compatible.';
  if (status === 429) return 'Demasiadas solicitudes. Esperá unos minutos antes de reintentar.';
  if (status === 503) return 'El registro público no está habilitado en este entorno.';
  return 'No se pudo registrar la empresa. Inténtalo de nuevo.';
}
