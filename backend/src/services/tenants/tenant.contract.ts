import { TenantStatus } from '@prisma/client';
import { z } from 'zod';

/**
 * Input contracts for the tenant module (Phase 1).
 *
 * Every schema is strict: unknown properties are rejected so a client can never
 * assign `status`, `id`, storage keys or any other server-owned field.
 */

export const TENANT_DEFAULT_TIMEZONE = 'America/Mexico_City';
export const TENANT_DEFAULT_CURRENCY = 'MXN';
export const TENANT_DEFAULT_PRIMARY_COLOR = '#2563EB';
export const TENANT_DEFAULT_SECONDARY_COLOR = '#0F172A';

/** Identifiers owned by the platform; they can never be tenant slugs. */
export const TENANT_RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'auth',
  'login',
  'registro',
  'platform',
  'app',
  'www',
  'system',
  'nexo',
  'nexo-comercial',
  'demo',
]);

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const PHONE_PATTERN = /^\+?[0-9][0-9 ()-]{5,28}$/;

function isIanaTimeZone(value: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const supportedCurrencies = new Set(
  (Intl as typeof Intl & { supportedValuesOf(key: 'currency'): string[] }).supportedValuesOf(
    'currency',
  ),
);

/** Lowercases, strips diacritics and turns every separator into a single hyphen. */
export function normalizeTenantSlug(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const TenantNameSchema = z
  .string()
  .transform((value) => value.replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(1, 'El nombre comercial es obligatorio.').max(150));

export const TenantSlugShapeSchema = z
  .string()
  .transform(normalizeTenantSlug)
  .pipe(
    z.string().max(100).regex(SLUG_PATTERN, 'Usa minúsculas, números y guiones entre palabras.'),
  );

export const TenantSlugSchema = TenantSlugShapeSchema.refine(
  (slug) => !TENANT_RESERVED_SLUGS.has(slug),
  'Este identificador está reservado.',
);

export const TenantEmailSchema = z
  .string()
  .trim()
  .transform((value) => value.toLowerCase())
  .pipe(z.email('Escribe un correo válido.').max(254));

/** Owner display name. Mirrors `users.full_name` (VarChar 255). */
export const TenantOwnerNameSchema = z
  .string()
  .transform((value) => value.replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(1, 'El nombre del propietario es obligatorio.').max(255));

export const TenantPhoneSchema = z.string().trim().max(30).regex(PHONE_PATTERN);

export const TenantTimezoneSchema = z
  .string()
  .trim()
  .max(64)
  .refine(isIanaTimeZone, 'Usa un identificador IANA, p. ej. America/Mexico_City.');

export const TenantCurrencySchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(
    z
      .string()
      .regex(/^[A-Z]{3}$/)
      .refine((code) => supportedCurrencies.has(code), 'Use a supported ISO 4217 code, e.g. MXN.'),
  );

export const TenantHexColorSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(z.string().regex(HEX_COLOR_PATTERN, 'Usa un color HEX de seis dígitos (#RRGGBB).'));

export const TenantStatusSchema = z.enum(TenantStatus);

export const TenantOwnerPasswordSchema = z.string().min(8).max(128);

export const CreateTenantSchema = z.strictObject({
  name: TenantNameSchema,
  slug: TenantSlugSchema,
  /** Owner email. There is no separate second email field. */
  contactEmail: TenantEmailSchema,
  ownerFullName: TenantOwnerNameSchema,
  /** Owner password for direct account activation at registration. */
  password: TenantOwnerPasswordSchema,
  contactPhone: TenantPhoneSchema.optional(),
  timezone: TenantTimezoneSchema.default(TENANT_DEFAULT_TIMEZONE),
  currency: TenantCurrencySchema.default(TENANT_DEFAULT_CURRENCY),
  primaryColor: TenantHexColorSchema.default(TENANT_DEFAULT_PRIMARY_COLOR),
  secondaryColor: TenantHexColorSchema.default(TENANT_DEFAULT_SECONDARY_COLOR),
});

export type CreateTenantInput = z.input<typeof CreateTenantSchema>;
export type CreateTenantData = z.output<typeof CreateTenantSchema>;

/** `slug` and `status` are intentionally absent: they change through dedicated paths. */
export const UpdateTenantSchema = z.strictObject({
  name: TenantNameSchema.optional(),
  contactEmail: TenantEmailSchema.optional(),
  // An empty string clears the column (PostgreSQL NULL); undefined leaves it untouched.
  contactPhone: z
    .string()
    .trim()
    .transform((value) => (value.length === 0 ? null : value))
    .pipe(z.union([z.null(), TenantPhoneSchema]))
    .optional(),
  timezone: TenantTimezoneSchema.optional(),
  currency: TenantCurrencySchema.optional(),
});

export type UpdateTenantInput = z.input<typeof UpdateTenantSchema>;
export type UpdateTenantData = z.output<typeof UpdateTenantSchema>;

export const UpdateTenantStatusSchema = z.strictObject({
  status: TenantStatusSchema,
});

export const UpdateTenantBrandingSchema = z.strictObject({
  primaryColor: TenantHexColorSchema.optional(),
  secondaryColor: TenantHexColorSchema.optional(),
});

export type UpdateTenantBrandingInput = z.input<typeof UpdateTenantBrandingSchema>;

export const SaveOwnerBrandingSchema = z.strictObject({
  primaryColor: TenantHexColorSchema,
  secondaryColor: TenantHexColorSchema,
  /**
   * Multipart/JSON clients send this as the string 'true'. An uploaded logo
   * (when present) always wins over removal.
   */
  removeLogo: z
    .literal('true')
    .transform(() => true)
    .optional(),
});
export type SaveOwnerBrandingData = z.output<typeof SaveOwnerBrandingSchema>;

export interface OwnerBrandingDto extends Omit<SaveOwnerBrandingData, 'removeLogo'> {
  logoUrl?: string;
  onboardingCompletedAt: Date | null;
}

export const TenantListQuerySchema = z.strictObject({
  search: z.string().trim().max(100).optional(),
  status: TenantStatusSchema.optional(),
});

export type TenantListFilters = z.output<typeof TenantListQuerySchema>;

export const TenantIdParamSchema = z.strictObject({
  id: z.string().uuid(),
});

/** Shape of the `logo` multipart part; mirrors `MultipartFilePart`. */
export interface TenantLogoUpload {
  filename: string;
  mimeType: string;
  buffer: Buffer;
}

/** Safe, public projection shared by every tenant response. */
export interface TenantBaseDto {
  id: string;
  name: string;
  slug: string;
  status: TenantStatus;
  branding: {
    primaryColor: string;
    secondaryColor: string;
    logoUrl?: string;
  };
  createdAt: Date;
}

/** Delivery state of the owner invitation, separate from the tenant status. */
export const TENANT_INVITATION_STATUSES = ['sent', 'pending', 'failed'] as const;
export type TenantInvitationStatus = (typeof TENANT_INVITATION_STATUSES)[number];

export interface TenantOnboardingSummary {
  accountStatus: 'pending_activation' | 'active';
  invitationStatus: TenantInvitationStatus;
  ownerEmail: string;
}

/** Receipt returned by the public registration endpoint. */
export interface TenantRegistrationReceipt extends TenantBaseDto {
  onboarding: TenantOnboardingSummary;
}

/** Full representation for platform administrators. */
export interface TenantDto extends TenantBaseDto {
  contactEmail: string;
  ownerId?: string;
  contactPhone?: string;
  timezone: string;
  currency: string;
  updatedAt: Date;
}

/** Owner-facing projection for the welcome screen. */
export interface OwnerTenantContextDto {
  tenant: {
    id: string;
    name: string;
    slug: string;
    status: TenantStatus;
    createdAt: Date;
  };
  branding: OwnerBrandingDto;
  owner: {
    fullName: string;
    email: string;
  };
  accountStatus: 'pending_activation' | 'active';
}

/**
 * Tenant the authenticated user can access, with the branding needed by the
 * workspace selector. Returned before any tenant context exists.
 */
export interface UserTenantMembershipDto {
  tenant: {
    id: string;
    name: string;
    slug: string;
    status: TenantStatus;
  };
  branding: {
    primaryColor: string;
    secondaryColor: string;
    logoUrl?: string;
  };
  isOwner: boolean;
  role: string | null;
}

export const ResendOwnerInvitationSchema = z.strictObject({
  email: TenantEmailSchema,
});

export interface TenantBrandingDto {
  primaryColor: string;
  secondaryColor: string;
  logoUrl?: string;
  updatedAt: Date;
}
