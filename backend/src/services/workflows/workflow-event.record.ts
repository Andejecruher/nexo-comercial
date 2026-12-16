import { Prisma } from '@prisma/client';
import { WORKFLOW_WAIT_LIMITS, findWorkflowEvent } from './workflow-event.catalog';
import { jsonBytes, sha256 } from './workflow-data';
import { validateAgainstSchema } from './workflow-step.executors';

/**
 * Phase 2.8E.1 - one durable event write, shared by the authenticated manual
 * path and the inbound producer.
 *
 * The event is transport evidence, never authority. This helper only writes the
 * row: it does not create an execution, an AI run, a wait or a permission. The
 * caller must already be inside a transaction that also persists the source of
 * truth (the message for the inbound producer, the wait for manual resume).
 */

export interface RecordEventInput {
  tenantId: string;
  eventType: string;
  resourceId: string;
  payload: Record<string, unknown>;
  occurredAt?: Date;
  externalEventId?: string;
  correlationId?: string;
}

export type RecordEventResult =
  | { kind: 'recorded' | 'replayed'; eventId: string }
  | { kind: 'not_admissible'; reason: string }
  | { kind: 'invalid'; reason: string }
  | { kind: 'incompatible'; reason: string };

export async function recordWorkflowEventInTransaction(
  tx: Prisma.TransactionClient,
  input: RecordEventInput,
): Promise<RecordEventResult> {
  // The catalogue is the closed authority for the producer and the resource
  // kind. A caller never supplies either.
  const entry = findWorkflowEvent(input.eventType);
  if (!entry || entry.status !== 'enabled') {
    return { kind: 'not_admissible', reason: 'event_not_admissible' };
  }
  const issues = validateAgainstSchema(input.payload, entry.payloadSchema);
  if (issues.length > 0) return { kind: 'invalid', reason: issues.slice(0, 5).join('; ') };
  if (jsonBytes(input.payload) > WORKFLOW_WAIT_LIMITS.maxPayloadBytes) {
    return { kind: 'invalid', reason: 'payload_too_large' };
  }
  const payloadHash = sha256(input.payload);

  // Owning the resource is proven by the persisted conversation row. A tenant
  // id inside the payload is never ownership evidence.
  const owned = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM conversations
    WHERE id = ${input.resourceId}::uuid AND conversation_tenant_id = ${input.tenantId}::uuid`;
  if (owned.length === 0) return { kind: 'invalid', reason: 'resource_not_owned' };

  if (input.externalEventId) {
    const existing = await tx.workflowEventInbox.findFirst({
      where: {
        tenantId: input.tenantId,
        producer: entry.producer,
        externalEventId: input.externalEventId,
      },
      select: { id: true, payloadHash: true },
    });
    if (existing) {
      return existing.payloadHash === payloadHash
        ? { kind: 'replayed', eventId: existing.id }
        : { kind: 'incompatible', reason: 'external_event_id_reused_with_other_payload' };
    }
  }

  // ON CONFLICT makes two concurrent producers of the same external id safe:
  // the loser reads the winner instead of aborting the surrounding message
  // transaction with a unique violation.
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO workflow_event_inbox
      (id, tenant_id, event_type, resource_kind, resource_id, producer,
       occurred_at, recorded_at, external_event_id, correlation_id, payload,
       payload_hash, status)
    VALUES
      (gen_random_uuid(), ${input.tenantId}::uuid, ${input.eventType},
       ${entry.resourceKind}, ${input.resourceId}::uuid, ${entry.producer},
       COALESCE(${input.occurredAt ?? null}::timestamptz, clock_timestamp()),
       clock_timestamp(), ${input.externalEventId ?? null},
       ${input.correlationId ?? null}::uuid, ${JSON.stringify(input.payload)}::jsonb,
       ${payloadHash}, 'pending')
    ON CONFLICT ("tenant_id", "producer", "external_event_id")
      WHERE "external_event_id" IS NOT NULL DO NOTHING
    RETURNING id`;
  if (inserted[0]) return { kind: 'recorded', eventId: inserted[0].id };

  const existing = input.externalEventId
    ? await tx.workflowEventInbox.findFirst({
        where: {
          tenantId: input.tenantId,
          producer: entry.producer,
          externalEventId: input.externalEventId,
        },
        select: { id: true, payloadHash: true },
      })
    : undefined;
  if (!existing) return { kind: 'invalid', reason: 'event_insert_conflict' };
  return existing.payloadHash === payloadHash
    ? { kind: 'replayed', eventId: existing.id }
    : { kind: 'incompatible', reason: 'external_event_id_reused_with_other_payload' };
}
