import { z } from 'zod';
import { listSchema } from '../commerce/commerce.schemas';

export const boardIdSchema = z.uuid().toLowerCase();
export const label = z
  .string()
  .trim()
  .min(1)
  .max(250)
  .refine((s) => !s.includes('\0'));
export const cellTextSchema = z
  .string()
  .max(64000)
  .refine((s) => !s.includes('\0'));
const position = z.int().nonnegative().max(2147483647);
const searchTerm = z
  .string()
  .trim()
  .max(128)
  .refine((s) => !s.includes('\0'))
  .optional();
export const boardListSchema = listSchema.extend({ q: searchTerm });
export const boardSchema = z.strictObject({
  name: label,
  description: cellTextSchema.nullable().optional(),
  icon: label.nullable().optional(),
  visibility: z.enum(['public', 'private', 'shared']).optional(),
  sharedUserIds: z.array(boardIdSchema).max(500).optional(),
  sharedRoles: z.array(label).max(100).optional(),
  rowLevelSecurityEnabled: z.boolean().optional(),
  defaultSort: z
    .array(
      z.strictObject({
        fieldId: z.union([boardIdSchema, z.enum(['created_at', 'updated_at'])]),
        direction: z.enum(['asc', 'desc']),
      }),
    )
    .max(10)
    .optional(),
});
export const boardPatchSchema = boardSchema.partial();
export const columnType = z.enum([
  'string',
  'number',
  'boolean',
  'date',
  'enum',
  'enum_multi',
  'relation_single',
  'relation_multi',
  'contact_single',
  'contact_multi',
  'product_single',
  'product_multi',
  'lookup',
  'files',
]);
export const optionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/),
  label,
  color: z
    .string()
    .regex(/^#[a-f0-9]{6}$/i)
    .default('#64748b'),
  order: position,
});
export const enumConfig = z.strictObject({
  options: z
    .array(optionSchema)
    .min(1)
    .max(250)
    .refine((opts) => new Set(opts.map((o) => o.id)).size === opts.length),
});
export const relationConfig = z.strictObject({
  toBoardId: boardIdSchema,
  displayFieldId: boardIdSchema,
  pairedFieldId: boardIdSchema.optional(),
});
export const lookupConfig = z.strictObject({
  relationFieldId: boardIdSchema,
  targetFieldId: boardIdSchema,
  aggregation: z.enum(['allValues', 'uniqueValues', 'firstValue', 'lastValue']),
});
export const cellSchema = z.union([
  cellTextSchema,
  z.number().finite(),
  z.boolean(),
  z.array(cellTextSchema).max(1000),
  z.null(),
]);
export type Cell = z.infer<typeof cellSchema>;
export const columnSchema = z.strictObject({
  name: label,
  type: columnType,
  config: z.record(z.string(), z.json()).optional(),
  position: position.optional(),
  isRequired: z.boolean().optional(),
  isConfidential: z.boolean().optional(),
  defaultValue: cellSchema.optional(),
});
export const columnPatchSchema = columnSchema.omit({ type: true }).partial();
export const reorderSchema = z.strictObject({
  columnIds: z
    .array(boardIdSchema)
    .max(250)
    .refine((ids) => new Set(ids).size === ids.length),
  expectedRevision: z.int().positive(),
});
const values = z.record(z.string(), cellSchema);
export const itemSchema = z.strictObject({
  title: label.optional(),
  values: values.optional(),
  position: position.optional(),
  upsertEnumOptions: z.boolean().optional(),
});
export const itemPatchSchema = itemSchema.extend({ expectedRevision: z.int().positive() });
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
