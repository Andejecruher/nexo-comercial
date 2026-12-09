import { z } from 'zod';
export const zones = [
  'America/Bogota',
  'America/Mexico_City',
  'America/Lima',
  'America/Santiago',
  'America/Argentina/Buenos_Aires',
  'Europe/Madrid',
  'UTC',
] as const;
export const currencies = ['COP', 'MXN', 'USD', 'PEN', 'CLP', 'ARS', 'EUR'] as const;
export const hex = z.string().regex(/^#[\da-f]{6}$/i, 'Usa un color HEX de seis dígitos.');
export const slugSchema = z
  .string()
  .min(3, 'Usa al menos tres caracteres.')
  .max(60, 'Máximo 60 caracteres.')
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Usa minúsculas, números y guiones entre palabras.');
export const schema = z.object({
  name: z.string().trim().min(2, 'Escribe el nombre comercial.').max(100),
  slug: slugSchema,
  contactEmail: z.string().trim().email('Escribe un correo válido.').max(254),
  contactPhone: z
    .string()
    .trim()
    .refine(
      (v) => !v || (/^\+?[\d ()-]+$/.test(v) && /^\d{7,15}$/.test(v.replace(/\D/g, ''))),
      'Escribe un teléfono de 7 a 15 dígitos.',
    )
    .optional(),
  timezone: z.enum(zones),
  currency: z.enum(currencies),
  primaryColor: hex,
  secondaryColor: hex,
});
export type Values = z.infer<typeof schema>;
export const defaults: Values = {
  name: '',
  slug: '',
  contactEmail: '',
  contactPhone: '',
  timezone: 'America/Bogota',
  currency: 'COP',
  primaryColor: '#2563eb',
  secondaryColor: '#0f172a',
};
export const receiptSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: slugSchema,
  status: z.literal('pending'),
  branding: z.object({
    primaryColor: hex,
    secondaryColor: hex,
    logoUrl: z.string().url().optional(),
  }),
  createdAt: z.string().datetime({ offset: true }),
});
export interface TenantService {
  demo: boolean;
  checkSlug(slug: string): Promise<boolean>;
  register(values: Values, logo?: File): Promise<z.infer<typeof receiptSchema>>;
}
export function slugify(name: string) {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-|-$/g, '');
}
export function luminance(color: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}
export function foreground(color: string) {
  return luminance(color) > 0.179 ? '#000000' : '#ffffff';
}
