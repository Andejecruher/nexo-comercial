import { z } from 'zod';

export {
  ownerBrandingInputSchema,
  ownerBrandingSchema,
  ownerLogoError,
  type OwnerBranding,
  type OwnerBrandingInput,
} from '@/lib/shared/tenant/owner-branding-api';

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

export const ownerNameSchema = z
  .string()
  .trim()
  .min(2, 'Escribe el nombre completo del propietario.')
  .max(255);

export const schema = z.object({
  name: z.string().trim().min(2, 'Escribe el nombre comercial.').max(100),
  slug: slugSchema,
  ownerFullName: ownerNameSchema,
  // Owner email: there is no second email field.
  contactEmail: z.string().trim().email('Escribe un correo válido.').max(254),
  password: z.string().min(8, 'Usa al menos 8 caracteres.').max(128),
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
  ownerFullName: '',
  contactEmail: '',
  password: '',
  contactPhone: '',
  timezone: 'America/Mexico_City',
  currency: 'MXN',
  primaryColor: '#10B981',
  secondaryColor: '#0F172A',
};

export const invitationStatusSchema = z.enum(['sent', 'pending', 'failed']);
export type InvitationStatus = z.infer<typeof invitationStatusSchema>;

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
  onboarding: z.object({
    accountStatus: z.enum(['pending_activation', 'active']),
    invitationStatus: invitationStatusSchema,
    ownerEmail: z.string().email(),
  }),
  createdAt: z.string().datetime({ offset: true }),
});

export type TenantReceipt = z.infer<typeof receiptSchema>;

export interface TenantService {
  demo: boolean;
  checkSlug(slug: string): Promise<boolean>;
  register(values: Values, logo?: File): Promise<TenantReceipt>;
  resendInvitation(email: string): Promise<void>;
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
