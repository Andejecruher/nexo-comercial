/**
 * Reads the live conversational-control facts from persisted rows.
 *
 * Callers pass their own transaction so the read participates in the same
 * isolation as the decision it feeds. Nothing is cached and nothing comes from
 * a payload: the conversation id is already bound by the caller's verified
 * authority and, when supplied, the tenant filter is part of the query.
 */
import { Prisma } from '@prisma/client';
import {
  evaluateConversationalControl,
  type ConversationalControlFacts,
  type ConversationalControlState,
} from '../config/conversational-control';

export interface ConversationalControlSnapshot {
  state: ConversationalControlState;
  facts: ConversationalControlFacts;
}

export async function readConversationalControl(
  tx: Prisma.TransactionClient,
  conversationId: string,
  tenantId?: string,
): Promise<ConversationalControlSnapshot | undefined> {
  const [row] = await tx.$queryRaw<ConversationalControlFacts[]>`
    SELECT c.attendance_mode::text AS "attendanceMode",
           c.bot_enabled AS "botEnabled",
           c.status::text AS "conversationStatus",
           cm.flow_state::text AS "flowState",
           cm.handover_at AS "handoverAt"
    FROM conversations c
    LEFT JOIN conversation_meta cm ON cm.conversation_id = c.id
    WHERE c.id = ${conversationId}::uuid
      ${tenantId ? Prisma.sql`AND c.conversation_tenant_id = ${tenantId}::uuid` : Prisma.empty}
    LIMIT 1`;
  if (!row) return undefined;
  return { state: evaluateConversationalControl(row), facts: row };
}
