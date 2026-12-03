import { Prisma } from '@prisma/client';
import { z } from 'zod';

import type { TenantContext } from './context';
import { SaasError } from './errors';

export const historyPermission = 'communications.history.read';

const pageFields = {
  cursor: z.uuid().optional(),
  limit: z.preprocess(
    (value) =>
      typeof value === 'string' && /^(?:[1-9][0-9]*)$/.test(value) ? Number(value) : value,
    z.number().int().min(1).max(100).default(30),
  ),
};
export const historyPageQuery = z.object(pageFields).strict();
export const conversationsQuery = z
  .object({
    ...pageFields,
    q: z.string().trim().min(1).max(120).optional(),
    status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(),
    scope: z.enum(['all', 'canonical', 'historical']).default('all'),
  })
  .strict();

type Transaction = Prisma.TransactionClient;
type LineScope = Pick<TenantContext, 'tenantId' | 'membershipId'> & { lineId: string };
type ConversationScope = LineScope & { conversationId: string };
type Item = { id: string };
type QueryPage<T extends Item> = { total: string; items: T[]; cursorFound: boolean };

type HistoryLine = Item & { name: string };
type HistoryContact = HistoryLine & { phone: string };
type ConversationEntry = Item & {
  createdAt: string;
  updatedAt: string;
  status: NonNullable<z.infer<typeof conversationsQuery>['status']>;
  isCanonical: boolean;
  contact: HistoryContact;
  unreadCount: string;
};
type ConversationDetail = Omit<ConversationEntry, 'createdAt' | 'updatedAt'> & {
  createdAt: Date;
  updatedAt: Date;
  channel: 'whatsapp';
  attendanceMode: 'bot' | 'human';
  botEnabled: boolean;
  realtimeVersion: number;
  meta: { flowState: string; version: number; updatedAt: string };
  lastReadMessageId: string | null;
  tickets: (Item & {
    status: string;
    priority: string;
    title: string | null;
    createdAt: string;
    closedAt: string | null;
  })[];
  assignments: (Item & {
    membershipId: string;
    ticketId: string | null;
    assignedAt: string;
    endedAt: string | null;
  })[];
};
type AttachmentSummary = Item & { fileName: string; mimeType: string; sizeBytes: string };
type AttachmentDetail = AttachmentSummary & { messageId: string; createdAt: Date };
type MessageEntry = Item & {
  body: string;
  direction: 'inbound' | 'outbound';
  type: string;
  createdAt: string;
  ticketId: string | null;
  statuses: (Item & { status: string; occurredAt: string })[];
  attachments: AttachmentSummary[];
};
type Page<T> = { items: T[]; total: string; nextCursor?: string };

function page<T extends Item>(row: QueryPage<T> | undefined, limit: number): Page<T> {
  if (!row?.cursorFound) throw new SaasError(400, 'invalid_cursor');
  const items = row.items.slice(0, limit);
  return {
    items,
    total: row.total,
    nextCursor: row.items.length > limit ? items.at(-1)?.id : undefined,
  };
}

const sqlOptional = (value: string | undefined) =>
  value === undefined ? Prisma.sql`NULL` : Prisma.sql`${value}`;

async function requireLine(tx: Transaction, { tenantId, lineId }: LineScope) {
  const [check] = await tx.$queryRaw<{ allowed: boolean }[]>`
    SELECT saas.can_read_conversation_line(${tenantId}::uuid, ${lineId}::uuid) AS allowed
  `;
  if (!check?.allowed) throw new SaasError(404, 'not_found');
}

async function requireConversation(
  tx: Transaction,
  { tenantId, lineId, conversationId }: ConversationScope,
) {
  const [row] = await tx.$queryRaw<Item[]>`
    SELECT id FROM saas.conversations
    WHERE (tenant_id, line_id, id) = (${tenantId}::uuid, ${lineId}::uuid, ${conversationId}::uuid)
  `;
  if (!row) throw new SaasError(404, 'not_found');
}

// "v" must be the already scoped conversation row. The same tuple orders both history and read markers.
const unreadSql = (memberId: string) => Prisma.sql`
  (SELECT count(*)::text FROM saas.messages m
   WHERE (m.tenant_id, m.line_id, m.conversation_id) = (v.tenant_id, v.line_id, v.id)
     AND m.direction = 'inbound'
     AND COALESCE((m.created_at, m.id) > (
       SELECT seen.created_at, seen.id FROM saas.conversation_reads r
       JOIN saas.messages seen ON (seen.tenant_id, seen.line_id, seen.conversation_id, seen.id)
         = (r.tenant_id, r.line_id, r.conversation_id, r.last_message_id)
       WHERE (r.tenant_id, r.line_id, r.conversation_id, r.membership_id)
         = (v.tenant_id, v.line_id, v.id, ${memberId}::uuid)
     ), true))
`;

export const conversationHistory = {
  async lines(
    tx: Transaction,
    tenantId: string,
  ): Promise<{ items: HistoryLine[]; operational: false }> {
    const [check] = await tx.$queryRaw<{ allowed: boolean }[]>`
      SELECT saas.conversation_history_authorized(${tenantId}::uuid) AS allowed
    `;
    if (!check?.allowed) throw new SaasError(403, 'permission_or_module_unavailable');
    const items = await tx.$queryRaw<HistoryLine[]>`
      SELECT id, name FROM saas.history_lines(${tenantId}::uuid)
    `;
    return { items, operational: false };
  },

  async list(
    tx: Transaction,
    scope: LineScope,
    input: z.infer<typeof conversationsQuery>,
  ): Promise<Page<ConversationEntry>> {
    await requireLine(tx, scope);
    const { tenantId, lineId, membershipId } = scope;
    const { limit } = input;
    const cursor = sqlOptional(input.cursor);
    const q = sqlOptional(input.q);
    const status = sqlOptional(input.status);
    const [result] = await tx.$queryRaw<QueryPage<ConversationEntry>[]>`
      WITH eligible AS MATERIALIZED (
        SELECT v.tenant_id, v.line_id, v.id, v.created_at, v.updated_at, v.status, v.is_canonical,
          jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone) AS contact
        FROM saas.conversations v
        JOIN saas.history_contacts(${tenantId}::uuid, ${lineId}::uuid) c ON c.id = v.citizen_id
        WHERE (v.tenant_id, v.line_id) = (${tenantId}::uuid, ${lineId}::uuid)
          AND (${status}::text IS NULL OR v.status = ${status})
          AND (${input.scope}::text = 'all' OR (v.is_canonical = (${input.scope}::text = 'canonical')))
          AND (${q}::text IS NULL OR strpos(lower(c.name), lower(${q}::text)) > 0
            OR strpos(c.phone, ${q}::text) > 0 OR EXISTS (
              SELECT FROM saas.messages m
              WHERE (m.tenant_id, m.line_id, m.conversation_id) = (v.tenant_id, v.line_id, v.id)
                AND strpos(lower(m.body), lower(${q}::text)) > 0
            ))
      ), anchor AS (
        SELECT created_at, id FROM eligible WHERE id = ${cursor}::uuid
      ), selected AS (
        SELECT * FROM eligible
        WHERE ${cursor}::uuid IS NULL OR (created_at, id) < (SELECT created_at, id FROM anchor)
        ORDER BY created_at DESC, id DESC LIMIT ${limit + 1}
      )
      SELECT (SELECT count(*)::text FROM eligible) AS total,
        (${cursor}::uuid IS NULL OR EXISTS (SELECT FROM anchor)) AS "cursorFound",
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', v.id, 'createdAt', v.created_at, 'updatedAt', v.updated_at, 'status', v.status,
          'isCanonical', v.is_canonical, 'contact', v.contact, 'unreadCount', ${unreadSql(membershipId)}
        ) ORDER BY v.created_at DESC, v.id DESC) FROM selected v), '[]'::jsonb) AS items
    `;
    return page(result, limit);
  },

  async detail(
    tx: Transaction,
    { tenantId, lineId, conversationId, membershipId }: ConversationScope,
  ): Promise<ConversationDetail> {
    const [result] = await tx.$queryRaw<ConversationDetail[]>`
      SELECT v.id, v.status, v.channel, v.is_canonical AS "isCanonical", v.attendance_mode AS "attendanceMode",
        v.bot_enabled AS "botEnabled", v.realtime_version AS "realtimeVersion",
        v.created_at AS "createdAt", v.updated_at AS "updatedAt", ${unreadSql(membershipId)} AS "unreadCount",
        jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone) AS contact,
        jsonb_build_object('flowState', cm.flow_state, 'version', cm.version, 'updatedAt', cm.updated_at) AS meta,
        (SELECT r.last_message_id FROM saas.conversation_reads r
         WHERE (r.tenant_id, r.line_id, r.conversation_id, r.membership_id)
           = (v.tenant_id, v.line_id, v.id, ${membershipId}::uuid)) AS "lastReadMessageId",
        COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t."createdAt" DESC, t.id DESC) FROM (
          SELECT id, status, priority, title, created_at AS "createdAt", closed_at AS "closedAt"
          FROM saas.tickets t WHERE (t.tenant_id, t.line_id, t.conversation_id) = (v.tenant_id, v.line_id, v.id)
          ORDER BY created_at DESC, id DESC LIMIT 50
        ) t), '[]'::jsonb) AS tickets,
        COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a."assignedAt" DESC, a.id DESC) FROM (
          SELECT id, membership_id AS "membershipId", ticket_id AS "ticketId",
            assigned_at AS "assignedAt", ended_at AS "endedAt"
          FROM saas.conversation_assignments a
          WHERE (a.tenant_id, a.line_id, a.conversation_id) = (v.tenant_id, v.line_id, v.id)
          ORDER BY assigned_at DESC, id DESC LIMIT 50
        ) a), '[]'::jsonb) AS assignments
      FROM saas.conversations v
      JOIN saas.conversation_meta cm ON (cm.tenant_id, cm.line_id, cm.conversation_id) = (v.tenant_id, v.line_id, v.id)
      JOIN saas.history_contacts(${tenantId}::uuid, ${lineId}::uuid) c ON c.id = v.citizen_id
      WHERE (v.tenant_id, v.line_id, v.id) = (${tenantId}::uuid, ${lineId}::uuid, ${conversationId}::uuid)
    `;
    if (!result) throw new SaasError(404, 'not_found');
    return result;
  },

  async messages(
    tx: Transaction,
    scope: ConversationScope,
    input: z.infer<typeof historyPageQuery>,
  ): Promise<Page<MessageEntry>> {
    await requireConversation(tx, scope);
    const { tenantId, lineId, conversationId } = scope;
    const { limit } = input;
    const cursor = sqlOptional(input.cursor);
    const [result] = await tx.$queryRaw<QueryPage<MessageEntry>[]>`
      WITH eligible AS NOT MATERIALIZED (
        SELECT m.tenant_id, m.line_id, m.conversation_id, m.id, m.direction, m.message_type, m.body, m.created_at
        FROM saas.messages m
        WHERE (m.tenant_id, m.line_id, m.conversation_id) = (${tenantId}::uuid, ${lineId}::uuid, ${conversationId}::uuid)
      ), anchor AS (SELECT created_at, id FROM eligible WHERE id = ${cursor}::uuid),
      selected AS (
        SELECT * FROM eligible WHERE ${cursor}::uuid IS NULL OR (created_at, id) < (SELECT created_at, id FROM anchor)
        ORDER BY created_at DESC, id DESC LIMIT ${limit + 1}
      )
      SELECT (SELECT count(*)::text FROM eligible) AS total,
        (${cursor}::uuid IS NULL OR EXISTS (SELECT FROM anchor)) AS "cursorFound",
        COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', m.id, 'body', m.body, 'direction', m.direction, 'type', m.message_type, 'createdAt', m.created_at,
          'ticketId', tm.ticket_id,
          'statuses', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s."occurredAt" DESC, s.id DESC) FROM (
            SELECT id, status, occurred_at AS "occurredAt" FROM saas.message_statuses s
            WHERE (s.tenant_id, s.line_id, s.conversation_id, s.message_id) = (m.tenant_id, m.line_id, m.conversation_id, m.id)
            ORDER BY occurred_at DESC, id DESC LIMIT 20
          ) s), '[]'::jsonb),
          'attachments', COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM (
            SELECT id, file_name AS "fileName", mime_type AS "mimeType", size_bytes::text AS "sizeBytes"
            FROM saas.conversation_attachments a
            WHERE (a.tenant_id, a.line_id, a.conversation_id, a.message_id) = (m.tenant_id, m.line_id, m.conversation_id, m.id)
            ORDER BY id LIMIT 50
          ) a), '[]'::jsonb)
        ) ORDER BY m.created_at DESC, m.id DESC)
        FROM selected m
        LEFT JOIN saas.ticket_messages tm ON (tm.tenant_id, tm.line_id, tm.conversation_id, tm.message_id)
          = (m.tenant_id, m.line_id, m.conversation_id, m.id)
        ), '[]'::jsonb) AS items
    `;
    return page(result, limit);
  },

  async attachment(
    tx: Transaction,
    { tenantId, lineId, conversationId }: ConversationScope,
    attachmentId: string,
  ): Promise<AttachmentDetail & { downloadAvailable: false }> {
    const [result] = await tx.$queryRaw<AttachmentDetail[]>`
      SELECT id, message_id AS "messageId", file_name AS "fileName", mime_type AS "mimeType",
        size_bytes::text AS "sizeBytes", created_at AS "createdAt"
      FROM saas.conversation_attachments
      WHERE (tenant_id, line_id, conversation_id, id)
        = (${tenantId}::uuid, ${lineId}::uuid, ${conversationId}::uuid, ${attachmentId}::uuid)
    `;
    if (!result) throw new SaasError(404, 'not_found');
    return { ...result, downloadAvailable: false };
  },
};
