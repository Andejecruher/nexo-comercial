import { z } from 'zod';
import { ValidationError } from '../../utils/app-error';

export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ValidationError(
      'Revisa los campos enviados.',
      result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    );
  }
  return result.data;
}

export const idSchema = z.uuid().transform((id) => id.toLowerCase());
const name = z.string().trim().min(1).max(250);
const money = z
  .union([z.string(), z.number().finite()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Importe inválido.'));
const customFields = z.record(z.string(), z.json());
export const contactSchema = z.strictObject({
  name,
  email: z.email().max(254).nullish(),
  phone: z.string().trim().max(60).nullish(),
  customFields: customFields.optional(),
});
export const productSchema = z.strictObject({
  sku: name,
  name,
  description: z.string().max(5000).nullish(),
  price: money,
  cost: money.optional(),
  trackInventory: z.boolean().optional(),
  customFields: customFields.optional(),
});
const stock = z.int().min(0).max(2147483647);
export const newProductSchema = productSchema.extend({ stock: stock.optional() });
export const adjustStockSchema = z
  .strictObject({
    productId: idSchema,
    delta: z
      .int()
      .min(-2147483647)
      .max(2147483647)
      .refine((v) => v !== 0),
    reason: z.enum(['restock', 'manual_adjustment']),
    notes: z.string().max(5000).optional(),
  })
  .refine(
    (v) => v.reason !== 'restock' || v.delta > 0,
    'Una reposición requiere una cantidad positiva.',
  );
export const createOrderSchema = z
  .object({
    contactId: idSchema,
    items: z
      .array(z.object({ productId: idSchema, quantity: stock.min(1) }))
      .min(1)
      .max(100),
    notes: z.string().max(5000).optional(),
  })
  .refine(
    (v) => new Set(v.items.map((i) => i.productId)).size === v.items.length,
    'El producto se repite en el pedido.',
  );
export const listSchema = z.object({
  q: z.string().trim().max(250).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).max(2147483647).default(0),
});
export const orderListSchema = listSchema.extend({
  status: z.enum(['draft', 'pending', 'paid', 'shipped', 'completed', 'cancelled']).optional(),
});

const toolPage = {
  limit: z.int().min(1).max(25).default(10),
  offset: z.int().min(0).max(2147483647).default(0),
};
export const searchProductsSchema = z.strictObject({
  q: z.string().trim().max(250).optional(),
  in_stock_only: z.boolean().default(false),
  ...toolPage,
});
export const productDetailSchema = z
  .strictObject({ product_id: idSchema.optional(), sku: name.optional() })
  .refine((data) => Boolean(data.product_id || data.sku), 'Indica product_id o sku.');
export const searchContactsSchema = z.strictObject({
  q: z.string().trim().max(250).optional(),
  phone: z.string().trim().min(1).max(60).optional(),
  email: z.email().max(254).optional(),
  ...toolPage,
  limit: z.int().min(1).max(20).default(10),
});
export const createToolContactSchema = z.strictObject({
  name,
  phone: z.string().trim().min(1).max(60).optional(),
  email: z.email().max(254).optional(),
  custom_fields: customFields.optional(),
});
export const listToolOrdersSchema = z.strictObject({
  contact_id: idSchema.optional(),
  status: orderListSchema.shape.status,
  ...toolPage,
});
export const orderDetailSchema = z.strictObject({ order_id: idSchema });
