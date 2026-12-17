import { z } from 'zod';
import { normalizeTenantSlug } from '../tenants/tenant.contract';

/**
 * Input contracts for tenant inventory (Phase 5).
 *
 * Every schema is strict: unknown properties (including any client-supplied
 * `tenantId`) are rejected. The tenant partition always comes from the
 * authorized TenantContext, never from the payload.
 *
 * Quantities are exact decimal STRINGS with scale 3 (e.g. `"12.500"`), never
 * JSON numbers, so no floating point ever reaches a balance. Prices are
 * integer minor units. Optional fields use `undefined` for "not provided";
 * explicit `null` is only accepted where clearing a value is meaningful
 * (category assignment, barcode, reference price).
 */

const Uuid = z.string().uuid();
const Trimmed = (max: number) => z.string().trim().max(max);

export const DecimalQuantitySchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,3})?$/, 'Quantity must be a non-negative decimal with at most 3 decimals.')
  .refine((value) => Number(value) > 0 || /[1-9]/.test(value), 'Quantity must be greater than zero.');

export const SignedDecimalDeltaSchema = z
  .string()
  .trim()
  .regex(/^-?\d+(\.\d{1,3})?$/, 'Delta must be a signed decimal with at most 3 decimals.')
  .refine((value) => /[1-9]/.test(value), 'Delta must be different from zero.');

export const MinStockSchema = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,3})?$/, 'Minimum stock must be a non-negative decimal with at most 3 decimals.');

export const VariantAttributesSchema = z
  .record(z.string(), z.union([z.string().max(80), z.number(), z.boolean()]))
  .refine((value) => Object.keys(value).length <= 10, 'At most 10 attributes are allowed.')
  .refine(
    (value) => Object.keys(value).every((key) => key.length >= 1 && key.length <= 40),
    'Attribute names must be 1-40 characters.',
  );

export const ReferencePriceMinorSchema = z.number().int().nonnegative().max(999_999_999_999);

export const CurrencyCodeSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/, 'Currency must be an ISO 4217 code such as MXN.'));

// ── Categories ──────────────────────────────────────────────────────────────

export const CreateProductCategorySchema = z.strictObject({
  name: Trimmed(120).pipe(z.string().min(1, 'Category name is required.')),
  slug: z
    .string()
    .trim()
    .transform(normalizeTenantSlug)
    .pipe(z.string().min(1).max(120))
    .optional(),
  description: Trimmed(500).optional(),
});
export type CreateProductCategoryInput = z.input<typeof CreateProductCategorySchema>;

export const UpdateProductCategorySchema = z.strictObject({
  name: Trimmed(120).pipe(z.string().min(1)).optional(),
  description: z.union([Trimmed(500), z.null()]).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateProductCategoryInput = z.input<typeof UpdateProductCategorySchema>;

// ── Products & variants ─────────────────────────────────────────────────────

export const CreateProductVariantSchema = z.strictObject({
  sku: Trimmed(80).pipe(z.string().min(1, 'SKU is required.')),
  barcode: Trimmed(80).optional(),
  attributes: VariantAttributesSchema.optional(),
  minStock: MinStockSchema.optional(),
  referencePriceMinor: ReferencePriceMinorSchema.optional(),
  isDefault: z.boolean().optional(),
});
export type CreateProductVariantInput = z.input<typeof CreateProductVariantSchema>;

export const CreateProductSchema = z.strictObject({
  name: Trimmed(200).pipe(z.string().min(1, 'Product name is required.')),
  description: Trimmed(1000).optional(),
  categoryId: Uuid.optional(),
  kind: z.enum(['physical', 'service']).default('physical'),
  unit: Trimmed(32).optional(),
  currency: CurrencyCodeSchema,
  isActive: z.boolean().optional(),
  /** Shorthand for a simple product: creates the default variant with this SKU. */
  sku: Trimmed(80).optional(),
  variants: z.array(CreateProductVariantSchema).max(100).optional(),
});
export type CreateProductInput = z.input<typeof CreateProductSchema>;

export const UpdateProductSchema = z.strictObject({
  name: Trimmed(200).pipe(z.string().min(1)).optional(),
  description: z.union([Trimmed(1000), z.null()]).optional(),
  categoryId: z.union([Uuid, z.null()]).optional(),
  kind: z.enum(['physical', 'service']).optional(),
  unit: Trimmed(32).min(1).optional(),
  currency: CurrencyCodeSchema.optional(),
  isActive: z.boolean().optional(),
});
export type UpdateProductInput = z.input<typeof UpdateProductSchema>;

export const UpdateProductVariantSchema = z.strictObject({
  sku: Trimmed(80).pipe(z.string().min(1)).optional(),
  barcode: z.union([Trimmed(80), z.null()]).optional(),
  attributes: VariantAttributesSchema.optional(),
  minStock: MinStockSchema.optional(),
  referencePriceMinor: z.union([ReferencePriceMinorSchema, z.null()]).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateProductVariantInput = z.input<typeof UpdateProductVariantSchema>;

// ── Warehouses & locations ──────────────────────────────────────────────────

export const WarehouseCodeSchema = Trimmed(40)
  .transform((value) => value.toUpperCase())
  .pipe(z.string().min(1).max(40));

export const CreateWarehouseSchema = z.strictObject({
  name: Trimmed(150).pipe(z.string().min(1, 'Warehouse name is required.')),
  code: WarehouseCodeSchema,
  address: Trimmed(500).optional(),
});
export type CreateWarehouseInput = z.input<typeof CreateWarehouseSchema>;

export const UpdateWarehouseSchema = z.strictObject({
  name: Trimmed(150).pipe(z.string().min(1)).optional(),
  code: WarehouseCodeSchema.optional(),
  address: z.union([Trimmed(500), z.null()]).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateWarehouseInput = z.input<typeof UpdateWarehouseSchema>;

export const CreateWarehouseLocationSchema = z.strictObject({
  name: Trimmed(150).pipe(z.string().min(1, 'Location name is required.')),
  code: WarehouseCodeSchema,
});
export type CreateWarehouseLocationInput = z.input<typeof CreateWarehouseLocationSchema>;

export const UpdateWarehouseLocationSchema = z.strictObject({
  name: Trimmed(150).pipe(z.string().min(1)).optional(),
  code: WarehouseCodeSchema.optional(),
  isActive: z.boolean().optional(),
});
export type UpdateWarehouseLocationInput = z.input<typeof UpdateWarehouseLocationSchema>;

// ── Movements ───────────────────────────────────────────────────────────────

/**
 * One movement item. Which point fields are required depends on the movement
 * type and is enforced by the service inside the transaction:
 * input/output/adjustment use warehouseId (+optional locationId, defaulting
 * to the warehouse default location); transfer uses from/to points;
 * adjustment uses `delta` instead of `quantity`.
 */
export const MovementItemSchema = z.strictObject({
  variantId: Uuid,
  quantity: DecimalQuantitySchema.optional(),
  delta: SignedDecimalDeltaSchema.optional(),
  warehouseId: Uuid.optional(),
  locationId: Uuid.optional(),
  fromWarehouseId: Uuid.optional(),
  fromLocationId: Uuid.optional(),
  toWarehouseId: Uuid.optional(),
  toLocationId: Uuid.optional(),
});
export type MovementItemInput = z.input<typeof MovementItemSchema>;

export const CreateMovementSchema = z.strictObject({
  type: z.enum(['input', 'output', 'adjustment', 'transfer']),
  reference: Trimmed(120).optional(),
  reason: Trimmed(500).optional(),
  idempotencyKey: Trimmed(128).min(1).optional(),
  items: z.array(MovementItemSchema).min(1).max(100),
});
export type CreateMovementInput = z.input<typeof CreateMovementSchema>;

export const ReverseMovementSchema = z.strictObject({
  reason: Trimmed(500).optional(),
  idempotencyKey: Trimmed(128).min(1).optional(),
});
export type ReverseMovementInput = z.input<typeof ReverseMovementSchema>;

// ── Queries ─────────────────────────────────────────────────────────────────

const PaginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const QueryBoolean = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

export const ProductListQuerySchema = PaginationSchema.extend({
  search: Trimmed(200).optional(),
  categoryId: Uuid.optional(),
  kind: z.enum(['physical', 'service']).optional(),
  isActive: QueryBoolean.optional(),
});
export type ProductListQuery = z.output<typeof ProductListQuerySchema>;

export const CategoryListQuerySchema = PaginationSchema.extend({
  search: Trimmed(200).optional(),
  isActive: QueryBoolean.optional(),
});
export type CategoryListQuery = z.output<typeof CategoryListQuerySchema>;

export const WarehouseListQuerySchema = PaginationSchema.extend({
  search: Trimmed(200).optional(),
  isActive: QueryBoolean.optional(),
});
export type WarehouseListQuery = z.output<typeof WarehouseListQuerySchema>;

export const BalanceListQuerySchema = PaginationSchema.extend({
  variantId: Uuid.optional(),
  productId: Uuid.optional(),
  warehouseId: Uuid.optional(),
  locationId: Uuid.optional(),
  search: Trimmed(200).optional(),
});
export type BalanceListQuery = z.output<typeof BalanceListQuerySchema>;

export const MovementListQuerySchema = PaginationSchema.extend({
  type: z.enum(['input', 'output', 'adjustment', 'transfer', 'reversal']).optional(),
  variantId: Uuid.optional(),
  warehouseId: Uuid.optional(),
});
export type MovementListQuery = z.output<typeof MovementListQuerySchema>;

export const IdParamSchema = z.strictObject({ id: Uuid });
export const WarehouseIdParamSchema = z.strictObject({ id: Uuid });
