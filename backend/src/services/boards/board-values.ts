/// <reference lib="es2022.intl" />
import { Prisma, type BoardColumn } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../utils/app-error';
import { parse } from '../commerce/commerce.schemas';
import {
  boardIdSchema,
  cellTextSchema,
  enumConfig,
  lookupConfig,
  relationConfig,
  type Cell,
  type ItemFilter,
} from './boards.schemas';

export type Field = Pick<BoardColumn, 'key' | 'name' | 'type' | 'config' | 'isRequired'>;
export const idsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : typeof value === 'string'
      ? [value]
      : [];
export function fieldKey(name: string): string {
  const words =
    name
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? [];
  let key = words.map((w, i) => (i ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join('');
  if (!/^[a-z]/.test(key)) key = 'campo' + key;
  return key;
}
export function columnConfig(type: BoardColumn['type'], config: unknown): Prisma.JsonObject {
  const data = config ?? {};
  if (type === 'number')
    return parse(
      z
        .strictObject({
          format: z.enum(['plain', 'currency', 'percent']).default('plain'),
          currencyCode: z
            .string()
            .regex(/^[A-Z]{3}$/)
            .refine((v) => Intl.supportedValuesOf('currency').includes(v))
            .optional(),
          decimals: z.int().min(0).max(6).optional(),
          thousandsSeparator: z.boolean().optional(),
        })
        .refine((v) => v.format !== 'currency' || !!v.currencyCode),
      data,
    );
  if (type === 'enum' || type === 'enum_multi') return parse(enumConfig, data);
  if (type.startsWith('relation_')) return parse(relationConfig, data);
  if (type.startsWith('contact_') || type.startsWith('product_'))
    return parse(
      z.strictObject({ displayFieldId: z.enum(['name', 'email', 'sku']).optional() }),
      data,
    );
  if (type === 'lookup') return parse(lookupConfig, data);
  if (type === 'files')
    return parse(
      z.strictObject({
        maxSizeBytes: z.int().positive().max(31457280).default(31457280),
        maxFiles: z.int().positive().optional(),
        accept: z.array(z.string().max(128)).max(50).optional(),
      }),
      data,
    );
  return parse(z.strictObject({}), data);
}
export function checkedCell(field: Field, input: unknown): Cell | undefined {
  const { type } = field;
  if (input === null || input === undefined || (Array.isArray(input) && input.length === 0)) {
    if (field.isRequired) throw AppError.badRequest(field.name + ' es obligatorio.');
    if (input == null) return input;
  }
  if (type === 'string') {
    const value = parse(cellTextSchema, input);
    if (field.isRequired && !value.trim())
      throw AppError.badRequest(field.name + ' es obligatorio.');
    return value;
  }
  if (type === 'number') return parse(z.number().finite(), input);
  if (type === 'boolean') return parse(z.boolean(), input);
  if (type === 'date') {
    const value = parse(
      z
        .union([z.iso.date(), z.iso.datetime({ offset: true })])
        .refine((s) => !s.startsWith('0000-')),
      input,
    );
    return new Date(value).toISOString();
  }
  if (type === 'lookup') throw AppError.badRequest('El lookup es de solo lectura.');
  const multi = type.endsWith('_multi') || type === 'files';
  const values = multi ? parse(z.array(z.string()).max(1000), input) : [parse(z.string(), input)];
  const normalized = values.map((value) => {
    if (type === 'enum' || type === 'enum_multi') {
      if (!parse(enumConfig, field.config).options.some((o) => o.id === value))
        throw AppError.badRequest('Opción no válida para ' + field.name);
      return value;
    }
    return parse(boardIdSchema, value);
  });
  if (new Set(normalized).size !== normalized.length)
    throw AppError.badRequest('Hay valores duplicados en ' + field.name);
  return multi ? normalized : normalized[0];
}
export function itemPredicate(column: BoardColumn, filter: ItemFilter): Prisma.Sql {
  const cell = Prisma.sql`("values" ->> ${column.key}::text)`;
  const value = checkedCell({ ...column, isRequired: false }, filter.value);
  if (filter.operator === 'contains') {
    if (column.type !== 'string') throw AppError.badRequest('contains requiere texto.');
    return Prisma.sql`strpos(lower(${cell}),lower(${value}::text))>0`;
  }
  if (!['eq', 'neq'].includes(filter.operator) && !['number', 'date'].includes(column.type))
    throw AppError.badRequest('El operador requiere números o fechas.');
  const cast =
    column.type === 'number'
      ? Prisma.sql`numeric`
      : column.type === 'date'
        ? Prisma.sql`timestamptz`
        : Prisma.sql`text`;
  const op = {
    eq: Prisma.sql`=`,
    neq: Prisma.sql`<>`,
    gt: Prisma.sql`>`,
    gte: Prisma.sql`>=`,
    lt: Prisma.sql`<`,
    lte: Prisma.sql`<=`,
  }[filter.operator];
  return Prisma.sql`${cell}::${cast} ${op} ${String(value)}::${cast}`;
}
