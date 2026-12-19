import { apiClient, type ApiResponse } from '@/lib/shared/api-client';
import { z } from 'zod';

/**
 * Normalizes a user-typed HEX color to `#RRGGBB` (uppercase).
 * Accepts an optional leading `#` and the 3-digit shorthand (`#RGB`).
 * Returns `undefined` when the value cannot be read as a HEX color.
 */
export function normalizeHexColor(value: string): string | undefined {
  const digits = value.trim().replace(/^#/, '');
  if (/^[\da-f]{3}$/i.test(digits)) {
    return `#${digits
      .split('')
      .map((char) => char + char)
      .join('')
      .toUpperCase()}`;
  }
  if (/^[\da-f]{6}$/i.test(digits)) return `#${digits.toUpperCase()}`;
  return undefined;
}

const color = z
  .string()
  .trim()
  .transform((value) => normalizeHexColor(value) ?? value)
  .pipe(z.string().regex(/^#[\da-f]{6}$/i, 'Usa un color HEX de seis dígitos.'));
export const ownerBrandingInputSchema = z.strictObject({
  primaryColor: color,
  secondaryColor: color,
});
export type OwnerBrandingInput = z.infer<typeof ownerBrandingInputSchema>;

export const ownerBrandingSchema = z.object({
  ...ownerBrandingInputSchema.shape,
  logoUrl: z
    .string()
    .url()
    .regex(/^https?:\/\//i)
    .optional(),
  onboardingCompletedAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type OwnerBranding = z.infer<typeof ownerBrandingSchema>;

export const OWNER_LOGO_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/svg+xml',
  'image/webp',
] as const;

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
  webp: 'image/webp',
};

export function ownerLogoError(file: File): string | undefined {
  const extension = file.name.split('.').at(-1)?.toLowerCase() ?? '';
  const declaredType = MIME_BY_EXTENSION[extension] ?? file.type;
  if (!OWNER_LOGO_MIME_TYPES.some((type) => type === declaredType || type === file.type)) {
    return 'Elige una imagen PNG, JPEG, SVG o WebP.';
  }
  if (file.size === 0 || file.size > 2 * 1024 * 1024) {
    return 'El logotipo debe pesar entre 1 byte y 2 MB.';
  }
}

export const ownerTenantSchema = z.object({
  tenant: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(['pending', 'active', 'inactive', 'suspended']),
    createdAt: z.string(),
  }),
  branding: ownerBrandingSchema,
  owner: z.object({
    fullName: z.string(),
    email: z.string().email(),
  }),
  accountStatus: z.enum(['pending_activation', 'active']),
});
export type OwnerTenantContext = z.infer<typeof ownerTenantSchema>;

export async function fetchOwnerTenant(): Promise<ApiResponse<OwnerTenantContext>> {
  const response = await apiClient.get<unknown>('/owner/tenant', { cache: 'no-store' });
  if (!response.ok) return response;
  const parsed = ownerTenantSchema.safeParse(response.data);
  if (!parsed.success) {
    return { ok: false, status: 0, message: 'La respuesta del servidor no es válida.' };
  }
  return { ok: true, data: parsed.data };
}

export async function saveOwnerBranding(
  colors: OwnerBrandingInput,
  logo?: File,
  removeLogo = false,
): Promise<ApiResponse<OwnerBranding>> {
  const parsed = ownerBrandingInputSchema.safeParse(colors);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      message: parsed.error.issues[0]?.message ?? 'Revisa los colores de la marca.',
    };
  }

  let body: OwnerBrandingInput | FormData | Record<string, string> = parsed.data;
  if (logo !== undefined || removeLogo) {
    if (logo !== undefined) {
      const message = ownerLogoError(logo);
      if (message) return { ok: false, status: 400, message };
    }
    body = new FormData();
    body.append('primaryColor', parsed.data.primaryColor);
    body.append('secondaryColor', parsed.data.secondaryColor);
    if (removeLogo && logo === undefined) body.append('removeLogo', 'true');
    if (logo !== undefined) body.append('logo', logo);
  }
  const response = await apiClient.put<unknown>('/owner/tenant/branding', body);
  if (!response.ok) return response;
  const saved = ownerBrandingSchema.safeParse(response.data);
  if (!saved.success || !saved.data.onboardingCompletedAt) {
    return { ok: false, status: 0, message: 'La respuesta del servidor no es válida.' };
  }
  return { ok: true, data: saved.data };
}
