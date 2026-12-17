import { z } from 'zod';

/**
 * Commercial catalog contracts (Phase 6).
 *
 * Prices are EXACT integer minor units (Phase 4 convention): `129900` with
 * currency `MXN` means 1299.00 MXN. They travel as decimal strings so no
 * JavaScript float ever touches them. Absence of a price is `undefined`, never
 * zero. Client payloads are strict: `tenantId`, `stock`, `balance`, storage
 * keys and status are server-owned and rejected if supplied.
 */

export const PUBLIC_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const PublicSlugSchema = z
  .string()
  .trim()
  .min(3, 'El slug público debe tener al menos 3 caracteres.')
  .max(100)
  .regex(PUBLIC_SLUG_PATTERN, 'El slug solo admite minúsculas, números y guiones.');

export const CATALOG_CURRENCY_PATTERN = /^[A-Z]{3}$/;
export const CurrencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(CATALOG_CURRENCY_PATTERN, 'Moneda ISO 4217 de 3 letras.');

/** Exact minor units as a digits-only string; never a float. */
export const PriceMinorSchema = z
  .string()
  .trim()
  .regex(/^\d{1,15}$/, 'El precio debe ser un entero en unidades menores.')
  .transform((value) => BigInt(value));

export const NullablePriceMinorSchema = z.union([PriceMinorSchema, z.null()]);

export const PositiveIntSchema = z.coerce.number().int().min(0).max(1_000_000);

export const IdParamSchema = z.object({ id: z.string().uuid() });
export const ItemParamsSchema = z.object({ id: z.string().uuid() });
export const ItemVariantParamsSchema = z.object({
  id: z.string().uuid(),
  variantId: z.string().uuid(),
});
export const ItemImageParamsSchema = z.object({
  id: z.string().uuid(),
  imageId: z.string().uuid(),
});
export const PublicCatalogParamsSchema = z.object({ slug: z.string().min(1).max(100) });
export const PublicProductParamsSchema = z.object({
  slug: z.string().min(1).max(100),
  productSlug: z.string().min(1).max(160),
});

const ContactEmailSchema = z
  .string()
  .trim()
  .max(254)
  .email('Correo de contacto inválido.')
  .nullable();
const ContactPhoneSchema = z
  .string()
  .trim()
  .max(30)
  .regex(/^\+?[0-9 ()-]{6,30}$/, 'Teléfono inválido.')
  .nullable();
const WhatsAppPhoneSchema = z
  .string()
  .trim()
  .max(30)
  .regex(/^\+?[0-9]{6,30}$/, 'WhatsApp debe contener solo dígitos y un + opcional.')
  .nullable();

export const CATALOG_OUT_OF_STOCK_BEHAVIORS = ['show_unavailable', 'hide'] as const;
export const CATALOG_PRICE_VISIBILITIES = ['visible', 'hidden', 'on_request'] as const;
export const CATALOG_ITEM_STATUSES = ['draft', 'published', 'unpublished', 'archived'] as const;

export type CatalogOutOfStockBehavior = (typeof CATALOG_OUT_OF_STOCK_BEHAVIORS)[number];
export type CatalogPriceVisibility = (typeof CATALOG_PRICE_VISIBILITIES)[number];
export type CatalogItemStatus = (typeof CATALOG_ITEM_STATUSES)[number];

export const UpdateCatalogSettingsSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(150),
    description: z.string().trim().max(1000).nullable().optional(),
    publicSlug: PublicSlugSchema,
    contactEmail: ContactEmailSchema.optional(),
    contactPhone: ContactPhoneSchema.optional(),
    whatsappPhone: WhatsAppPhoneSchema.optional(),
    showPrices: z.boolean(),
    outOfStockBehavior: z.enum(CATALOG_OUT_OF_STOCK_BEHAVIORS),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'No hay cambios.' });

export const CreateCatalogItemSchema = z.strictObject({
  productId: z.string().uuid(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  categoryId: z.string().uuid().nullable().optional(),
  priceVisibility: z.enum(CATALOG_PRICE_VISIBILITIES).optional(),
  isFeatured: z.boolean().optional(),
  sortOrder: PositiveIntSchema.optional(),
  /** Optional subset of variant ids; the default variant is used when omitted. */
  variantIds: z.array(z.string().uuid()).max(100).optional(),
});

export const UpdateCatalogItemSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    categoryId: z.string().uuid().nullable().optional(),
    priceVisibility: z.enum(CATALOG_PRICE_VISIBILITIES).optional(),
    isFeatured: z.boolean().optional(),
    sortOrder: PositiveIntSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'No hay cambios.' });

export const CatalogVariantInputSchema = z.strictObject({
  variantId: z.string().uuid(),
  priceMinor: NullablePriceMinorSchema.optional(),
  isPublished: z.boolean().optional(),
  sortOrder: PositiveIntSchema.optional(),
});

export const SetCatalogItemVariantsSchema = z.strictObject({
  variants: z.array(CatalogVariantInputSchema).min(1).max(100),
});

export const UpdateCatalogVariantSchema = z
  .strictObject({
    priceMinor: NullablePriceMinorSchema.optional(),
    isPublished: z.boolean().optional(),
    sortOrder: PositiveIntSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'No hay cambios.' });

export const UpdateCatalogImageSchema = z
  .strictObject({
    sortOrder: PositiveIntSchema.optional(),
    isPrimary: z.boolean().optional(),
    isPublished: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'No hay cambios.' });

export const CatalogItemListQuerySchema = z.object({
  status: z.enum(CATALOG_ITEM_STATUSES).optional(),
  search: z.string().trim().max(120).optional(),
  featured: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const PublicCatalogItemsQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  category: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(48).default(24),
});

export type UpdateCatalogSettingsInput = z.infer<typeof UpdateCatalogSettingsSchema>;
export type CreateCatalogItemInput = z.infer<typeof CreateCatalogItemSchema>;
export type UpdateCatalogItemInput = z.infer<typeof UpdateCatalogItemSchema>;
export type CatalogVariantInput = z.infer<typeof CatalogVariantInputSchema>;
export type UpdateCatalogVariantInput = z.infer<typeof UpdateCatalogVariantSchema>;
export type UpdateCatalogImageInput = z.infer<typeof UpdateCatalogImageSchema>;
export type CatalogItemListQuery = z.infer<typeof CatalogItemListQuerySchema>;
export type PublicCatalogItemsQuery = z.infer<typeof PublicCatalogItemsQuerySchema>;

/** Normalizes a free-text title into a stable public slug. */
export function slugifyCatalogText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140);
}
