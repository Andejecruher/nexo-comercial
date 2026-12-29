import { z } from 'zod';
import { listSchema } from '../commerce/commerce.schemas';

export const boardIdSchema = z.uuid();
// PostgreSQL no admite U+0000 en TEXT ni JSONB.
const stringWithoutNul = (value: string) => !value.includes('\u0000');
const searchTerm = z.string().trim().max(250).refine(stringWithoutNul).optional();
export const boardListSchema = listSchema.extend({ q: searchTerm });
export const cellTextSchema = z.string().max(5000).refine(stringWithoutNul);
const label = z.string().trim().min(1).max(250).refine(stringWithoutNul);
const position = z.int().min(0).max(2147483647);
const optionalText = (max: number) =>
  z.string().max(max).refine(stringWithoutNul).nullable().optional();
export const boardSchema = z.strictObject({
  name: label,
  description: optionalText(5000),
  icon: optionalText(100),
});
export const boardPatchSchema = boardSchema.partial();

export const statusConfig = z.strictObject({
  options: z
    .array(
      z.strictObject({
        label,
        color: z
          .string()
          .regex(/^#[\da-f]{6}$/i)
          .optional(),
      }),
    )
    .min(1)
    .max(100)
    .refine(
      (options) => new Set(options.map((option) => option.label)).size === options.length,
      'Cada opción debe tener una etiqueta distinta.',
    ),
});
export const relationConfig = z.strictObject({
  target_entity: z.enum(['products', 'contacts']),
});
export const emptyConfig = z.strictObject({});
export const columnType = z.enum(['text', 'number', 'date', 'boolean', 'status', 'relation']);
export const columnSchema = z.strictObject({
  name: label,
  type: columnType,
  config: z.union([statusConfig, relationConfig, emptyConfig]).optional(),
  position: position.optional(),
  isRequired: z.boolean().optional(),
});
export const columnPatchSchema = columnSchema.partial();
export const reorderSchema = z.strictObject({
  columnIds: z
    .array(boardIdSchema)
    .max(250)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length),
});
export const cellSchema = z.union([cellTextSchema, z.number().finite(), z.boolean()]);
export type Cell = z.infer<typeof cellSchema>;
export const itemSchema = z.strictObject({
  title: label,
  values: z.record(boardIdSchema, cellSchema).optional(),
  position: position.optional(),
});
export const itemPatchSchema = itemSchema.partial().extend({
  values: z.record(boardIdSchema, cellSchema.nullable()).optional(),
});
export const itemSearchSchema = z.strictObject({
  q: searchTerm,
  filters: z
    .array(
      z.strictObject({
        column_id: boardIdSchema,
        operator: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains']),
        value: cellSchema,
      }),
    )
    .max(30)
    .optional(),
  expand_relations: z.boolean().optional(),
  limit: z.int().min(1).max(200).optional(),
  offset: position.optional(),
});
export type ItemFilter = NonNullable<z.infer<typeof itemSearchSchema>['filters']>[number];
