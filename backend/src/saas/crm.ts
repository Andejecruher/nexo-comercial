import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import { normalizePhoneForStorage } from '../utils/phone-normalizer';
import { SaasError } from './errors';

export const phoneSchema = z
  .string()
  .max(44)
  .regex(/^[+0-9 ().-]+$/)
  .transform(normalizePhoneForStorage)
  .pipe(z.string().regex(/^[1-9]\d{7,14}$/));
export const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .transform((color) => color.toLowerCase());
export const contactInput = z
  .object({
    phone: phoneSchema,
    name: z.string().trim().max(200).default(''),
    email: z.email().max(320).optional(),
  })
  .strict();
export const tagInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    color: hexColor.default('#374151'),
  })
  .strict();
const firstPage = '00000000-0000-0000-0000-000000000000';
export const pageCursor = z
  .uuid()
  .optional()
  .transform((cursor) => cursor ?? firstPage);
export const contactQuery = z
  .object({
    cursor: pageCursor,
    q: z
      .string()
      .trim()
      .max(100)
      .optional()
      .transform((value) => value ?? ''),
    tagId: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^[1-9][0-9]{0,2}$/)
      .transform(Number)
      .pipe(z.number().max(100))
      .optional()
      .default(100),
  })
  .strict();

type ContactRow = { id: string; phone: string; name: string; email?: string; tags: TagRow[] };
type TagRow = { id: string; name: string; color: string };
type ContactInput = z.output<typeof contactInput>;
type TagInput = z.output<typeof tagInput>;
type ContactPageQuery = z.output<typeof contactQuery>;
type ContactPage = { items: ContactRow[]; nextCursor?: string; total: number };

function found<T>(item: T | undefined): T {
  if (!item) throw new SaasError(404, 'not_found');
  return item;
}

export const crm = {
  async contacts(
    tx: Prisma.TransactionClient,
    tenant: string,
    query: ContactPageQuery,
    id?: string,
  ): Promise<ContactPage> {
    const digits = /^[+0-9 ().-]+$/.test(query.q) ? normalizePhoneForStorage(query.q) : '';
    const [result] = await tx.$queryRaw<{ items: ContactRow[]; total: number }[]>`
      WITH filtered AS MATERIALIZED (
        SELECT c.id, c.tenant_id, c.phone, c.name, c.email
        FROM saas.citizens c
        WHERE c.tenant_id = ${tenant}::uuid AND (${id === undefined} OR c.id = ${id ?? firstPage}::uuid)
          AND (${query.q} = '' OR strpos(lower(c.name), lower(${query.q})) > 0
            OR strpos(lower(c.email), lower(${query.q})) > 0
            OR (${digits} <> '' AND strpos(c.phone, ${digits}) > 0))
          AND (${query.tagId === undefined} OR EXISTS (
            SELECT FROM saas.citizen_tags matching
            WHERE (matching.tenant_id, matching.citizen_id) = (c.tenant_id, c.id)
              AND matching.tag_id = ${query.tagId ?? firstPage}::uuid
          ))
      ), visible_page AS (
        SELECT * FROM filtered WHERE id > ${query.cursor}::uuid ORDER BY id LIMIT ${query.limit + 1}
      ), rows AS (
        SELECT c.id, c.phone, c.name, c.email, COALESCE(
          jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY t.name)
            FILTER (WHERE t.id IS NOT NULL), '[]'::jsonb
        ) AS tags
        FROM visible_page c
        LEFT JOIN saas.citizen_tags ct ON (ct.tenant_id, ct.citizen_id) = (c.tenant_id, c.id)
        LEFT JOIN saas.tags t ON (t.tenant_id, t.id) = (ct.tenant_id, ct.tag_id)
        GROUP BY c.id, c.phone, c.name, c.email
      )
      SELECT (SELECT count(*)::integer FROM filtered) AS total,
        COALESCE(jsonb_agg(jsonb_strip_nulls(to_jsonb(rows)) ORDER BY rows.id), '[]'::jsonb) AS items
      FROM rows
    `;
    const items = result?.items ?? [];
    return {
      items: items.slice(0, query.limit),
      total: result?.total ?? 0,
      nextCursor: items.length > query.limit ? items[query.limit - 1]?.id : undefined,
    };
  },
  async contact(tx: Prisma.TransactionClient, tenant: string, id: string): Promise<ContactRow> {
    return found((await crm.contacts(tx, tenant, contactQuery.parse({ limit: '1' }), id)).items[0]);
  },
  async createContact(tx: Prisma.TransactionClient, tenant: string, value: ContactInput) {
    const [item] = await tx.$queryRaw<ContactRow[]>`
      INSERT INTO saas.citizens (tenant_id, phone, name, email)
      VALUES (${tenant}::uuid, ${value.phone}, ${value.name}, nullif(${value.email ?? ''}, ''))
      RETURNING id, phone, name, email, '[]'::jsonb AS tags
    `;
    const contact = found(item);
    return { ...contact, email: contact.email ?? undefined };
  },
  async updateContact(
    tx: Prisma.TransactionClient,
    tenant: string,
    id: string,
    value: ContactInput,
  ) {
    const [item] = await tx.$queryRaw<Omit<ContactRow, 'tags'>[]>`
      UPDATE saas.citizens SET phone = ${value.phone}, name = ${value.name}, email = nullif(${value.email ?? ''}, ''), updated_at = now()
      WHERE tenant_id = ${tenant}::uuid AND id = ${id}::uuid RETURNING id, phone, name, email
    `;
    const contact = found(item);
    return { ...contact, email: contact.email ?? undefined };
  },
  async deleteContact(tx: Prisma.TransactionClient, tenant: string, id: string) {
    const rows =
      await tx.$executeRaw`DELETE FROM saas.citizens WHERE tenant_id = ${tenant}::uuid AND id = ${id}::uuid`;
    if (rows === 0) throw new SaasError(404, 'not_found');
  },
  tags(tx: Prisma.TransactionClient, tenant: string, cursor: string) {
    return tx.$queryRaw<TagRow[]>`
      SELECT id, name, color FROM saas.tags WHERE tenant_id = ${tenant}::uuid AND id > ${cursor}::uuid
      ORDER BY id LIMIT 101
    `;
  },
  async createTag(tx: Prisma.TransactionClient, tenant: string, value: TagInput) {
    const [item] = await tx.$queryRaw<TagRow[]>`
      INSERT INTO saas.tags (tenant_id, name, color) VALUES (${tenant}::uuid, ${value.name}, ${value.color}) RETURNING id,name,color
    `;
    return found(item);
  },
  async updateTag(tx: Prisma.TransactionClient, tenant: string, id: string, value: TagInput) {
    const [item] = await tx.$queryRaw<TagRow[]>`
      UPDATE saas.tags SET name = ${value.name}, color = ${value.color}, updated_at = now()
      WHERE tenant_id = ${tenant}::uuid AND id = ${id}::uuid RETURNING id,name,color
    `;
    return found(item);
  },
  async deleteTag(tx: Prisma.TransactionClient, tenant: string, id: string) {
    const rows =
      await tx.$executeRaw`DELETE FROM saas.tags WHERE tenant_id = ${tenant}::uuid AND id = ${id}::uuid`;
    if (rows === 0) throw new SaasError(404, 'not_found');
  },
  async assign(
    tx: Prisma.TransactionClient,
    tenant: string,
    member: string,
    contact: string,
    tag: string,
  ) {
    const [exists] = await tx.$queryRaw<{ visible: boolean }[]>`
      SELECT EXISTS (SELECT FROM saas.citizens WHERE tenant_id = ${tenant}::uuid AND id = ${contact}::uuid)
         AND EXISTS (SELECT FROM saas.tags WHERE tenant_id = ${tenant}::uuid AND id = ${tag}::uuid) AS visible
    `;
    if (!exists?.visible) throw new SaasError(404, 'not_found');
    await tx.$executeRaw`
      INSERT INTO saas.citizen_tags (tenant_id, citizen_id, tag_id, assigned_by_member_id)
      VALUES (${tenant}::uuid, ${contact}::uuid, ${tag}::uuid, ${member}::uuid) ON CONFLICT DO NOTHING
    `;
  },
  async unassign(tx: Prisma.TransactionClient, tenant: string, contact: string, tag: string) {
    await tx.$executeRaw`
      DELETE FROM saas.citizen_tags WHERE tenant_id = ${tenant}::uuid AND citizen_id = ${contact}::uuid AND tag_id = ${tag}::uuid
    `;
  },
};
