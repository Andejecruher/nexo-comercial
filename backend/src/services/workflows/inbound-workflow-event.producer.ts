import type { Prisma } from '@prisma/client';
import { env } from '../../config/env.config';
import { findWorkflowEvent } from './workflow-event.catalog';
import { recordWorkflowEventInTransaction } from './workflow-event.record';

/**
 * Phase 2.8E.1 - authenticated inbound message → durable workflow event
 * candidate.
 *
 * This is not a trigger system and not a second event inbox. It reuses
 * `workflow_event_inbox` (migration 96) and can only produce an event for an
 * already persisted, verified inbound message. It never creates a workflow
 * execution, an AI run or a wait, and it never selects a principal.
 *
 * The producer is a closed server-side component: its identity, event type and
 * resource kind come from the catalogue, and every correlation fact is re-read
 * from persisted rows inside the same transaction that wrote the message. The
 * webhook payload (or any model output) is never accepted as an authenticated
 * event.
 */

export const INBOUND_MESSAGE_EVENT_TYPE = 'conversation.message_received';
export const INBOUND_EVENT_TEXT_LIMIT = 4000;

/** Operational gate, independent from receiving messages and from resuming. */
export function inboundWorkflowEventProductionEnabled(): boolean {
  return env.WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED;
}

export interface InboundEventSource {
  /** Durable inbox row that authenticated and owns the message. */
  inboxEventId: string;
  /** Persisted inbound message. Never a payload-supplied UUID alone. */
  messageId: string;
}

export type InboundEventOutcome =
  | { kind: 'recorded' | 'replayed'; eventId: string }
  | { kind: 'skipped'; reason: 'gate_disabled' | 'catalog_blocked' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'incompatible'; reason: string };

interface BoundSource {
  inbox_id: string;
  inbox_tenant_id: string | null;
  inbox_line_id: string | null;
  wamid: string;
  inbox_message_id: string | null;
  inbox_correlation_id: string | null;
  inbox_created_at: Date;
  line_id: string;
  line_tenant_id: string | null;
  line_active: boolean;
  message_id: string;
  message_tenant_id: string | null;
  conversation_id: string;
  conversation_tenant_id: string | null;
  conversation_line_id: string | null;
  citizen_tenant_id: string | null;
  external_message_id: string | null;
  direction: string;
  body: string;
  message_type: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Strict, bounded projection. It carries references and content only: no
 * tenant, line, conversation, principal, scope, permission, prompt, credential
 * or document bytes. `messageId` is the persisted message UUID.
 */
export function projectInboundEventPayload(message: {
  id: string;
  body: string;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = { messageId: message.id };
  // A long body is omitted rather than truncated: a silent truncation would
  // change the meaning of the customer's text. The wait's schema then refuses
  // the payload and the wait stays untouched.
  if (message.body.length > 0 && message.body.length <= INBOUND_EVENT_TEXT_LIMIT) {
    payload.text = message.body;
  }
  return payload;
}

/**
 * Correlation time is the persisted, authenticated receipt time of the message,
 * clamped to the database clock. The provider timestamp stays inside
 * `InboxEvent.payload` as evidence but is deliberately not an authority for the
 * wait window: it is second-truncated and provider-controlled, so a message
 * received just after a wait was claimed could otherwise look "historical".
 */
export function occurrenceFromReceipt(receivedAt: Date, now: Date): Date {
  return receivedAt.getTime() > now.getTime() ? now : receivedAt;
}

function correlationUuid(value: string | null): string | undefined {
  return value && UUID_RE.test(value) ? value : undefined;
}

export class InboundWorkflowEventProducer {
  constructor(
    private readonly gate: () => boolean = inboundWorkflowEventProductionEnabled,
  ) {}

  /**
   * Records at most one `conversation.message_received` event for one
   * persisted inbound message. Must run inside the transaction that persists
   * the message (or a durable successor of it), so there is no in-memory
   * delivery step after commit.
   */
  async produceFromPersistedMessage(
    tx: Prisma.TransactionClient,
    source: InboundEventSource,
  ): Promise<InboundEventOutcome> {
    if (!this.gate()) return { kind: 'skipped', reason: 'gate_disabled' };
    const entry = findWorkflowEvent(INBOUND_MESSAGE_EVENT_TYPE);
    if (!entry || entry.status !== 'enabled') {
      return { kind: 'skipped', reason: 'catalog_blocked' };
    }

    // One query rebuilds the ownership chain:
    // InboxEvent → CommunicationLine → Message → Conversation → Citizen.
    // A supplied tenantId/lineId/conversationId/messageId is only a selector.
    const [row] = await tx.$queryRaw<BoundSource[]>`
      SELECT i.id AS inbox_id, i.tenant_id AS inbox_tenant_id,
             i.communication_line_id AS inbox_line_id, i.wamid,
             i.message_id AS inbox_message_id,
             i.correlation_id AS inbox_correlation_id, i.created_at AS inbox_created_at,
             l.id AS line_id, l.communication_line_tenant_id AS line_tenant_id,
             l.is_active AS line_active,
             m.id AS message_id, m.tenant_id AS message_tenant_id,
             m.conversation_id, m.external_message_id, m.direction::text AS direction,
             m.body, m.message_type::text AS message_type,
             c.id AS conversation_id,
             c.conversation_tenant_id AS conversation_tenant_id,
             c.communication_line_id AS conversation_line_id, c.citizen_id,
             ct.citizen_tenant_id AS citizen_tenant_id
      FROM inbox_events i
      JOIN communication_lines l ON l.id = i.communication_line_id
      JOIN messages m ON m.id = ${source.messageId}::uuid
      JOIN conversations c ON c.id = m.conversation_id
      JOIN citizens ct ON ct.id = c.citizen_id
      WHERE i.id = ${source.inboxEventId}::uuid
      LIMIT 1`;

    if (!row) return { kind: 'invalid', reason: 'source_not_found' };
    if (!row.inbox_tenant_id) return { kind: 'invalid', reason: 'inbox_owner_missing' };
    if (row.line_tenant_id !== row.inbox_tenant_id) {
      return { kind: 'invalid', reason: 'line_owner_mismatch' };
    }
    if (!row.line_active) return { kind: 'invalid', reason: 'line_inactive' };
    if (row.message_tenant_id !== row.inbox_tenant_id) {
      return { kind: 'invalid', reason: 'message_owner_mismatch' };
    }
    if (row.conversation_tenant_id !== row.inbox_tenant_id) {
      return { kind: 'invalid', reason: 'conversation_owner_mismatch' };
    }
    if (row.conversation_line_id !== row.line_id) {
      return { kind: 'invalid', reason: 'conversation_line_mismatch' };
    }
    if (row.citizen_tenant_id !== row.inbox_tenant_id) {
      return { kind: 'invalid', reason: 'citizen_owner_mismatch' };
    }
    if (row.external_message_id !== row.wamid) {
      return { kind: 'invalid', reason: 'message_external_id_mismatch' };
    }
    if (row.direction !== 'inbound') return { kind: 'invalid', reason: 'message_not_inbound' };
    if (row.inbox_message_id !== row.message_id) {
      return { kind: 'invalid', reason: 'inbox_message_mismatch' };
    }

    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const now = clock!.now;
    const occurredAt = occurrenceFromReceipt(row.inbox_created_at, now);
    const correlationId = correlationUuid(row.inbox_correlation_id);

    const recorded = await recordWorkflowEventInTransaction(tx, {
      tenantId: row.inbox_tenant_id,
      eventType: INBOUND_MESSAGE_EVENT_TYPE,
      resourceId: row.conversation_id,
      payload: projectInboundEventPayload({ id: row.message_id, body: row.body }),
      occurredAt,
      externalEventId: row.wamid,
      ...(correlationId ? { correlationId } : {}),
    });

    if (recorded.kind === 'not_admissible') {
      return { kind: 'skipped', reason: 'catalog_blocked' };
    }
    return recorded;
  }
}
