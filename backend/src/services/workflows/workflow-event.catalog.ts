/**
 * Phase 2.8D.4D - closed catalogue of business events a workflow wait may
 * consume.
 *
 * This is not a second trigger system. An event in this catalogue can only
 * satisfy an already admitted wait; it never starts a workflow, never creates an
 * execution and never grants a permission. `blocked` entries are recognised so
 * a definition can be rejected with a precise reason, but they have no
 * authorized producer in this phase.
 *
 * The database catalogue (`workflow_event_catalog`, migration 96) is the
 * physical authority for the same closed list: a wait or an event row cannot
 * reference a type that is absent there. `assertCatalogParity` keeps both in
 * sync in tests.
 */

export type WorkflowEventResourceKind = 'conversation';

export type WorkflowEventCatalogStatus = 'enabled' | 'blocked';

export interface WorkflowEventCatalogEntry {
  eventType: string;
  resourceKind: WorkflowEventResourceKind;
  producer: string;
  status: WorkflowEventCatalogStatus;
  /** Whether an authenticated tenant actor may deliver this event by hand. */
  manualResume: boolean;
  payloadSchema: Record<string, unknown>;
}

export const WORKFLOW_EVENT_CATALOG: readonly WorkflowEventCatalogEntry[] = Object.freeze([
  {
    eventType: 'customer.information_provided',
    resourceKind: 'conversation',
    producer: 'manual_resume',
    status: 'enabled',
    manualResume: true,
    payloadSchema: {
      type: 'object',
      properties: { text: { type: 'string', maxLength: 4000 } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    // Authenticated inbound message. Phase 2.8E.1 makes it an admissible
    // *candidate*: the producer is gated (WORKFLOW_INBOUND_EVENT_PRODUCTION_ENABLED,
    // default off), never selects a tenant or a principal, and can only satisfy
    // an already admitted wait after authority and human-control revalidation.
    // It never starts a workflow and has no manual resume.
    eventType: 'conversation.message_received',
    resourceKind: 'conversation',
    producer: 'inbound_provider',
    status: 'enabled',
    manualResume: false,
    payloadSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string', maxLength: 64 },
        text: { type: 'string', maxLength: 4000 },
      },
      required: ['messageId'],
      additionalProperties: false,
    },
  },
]);

const BY_TYPE = new Map(WORKFLOW_EVENT_CATALOG.map((entry) => [entry.eventType, entry]));

export function findWorkflowEvent(eventType: unknown): WorkflowEventCatalogEntry | undefined {
  return typeof eventType === 'string' ? BY_TYPE.get(eventType) : undefined;
}

/** A wait may only name an event that is both known and enabled. */
export function isAdmissibleWorkflowEvent(eventType: unknown): boolean {
  return findWorkflowEvent(eventType)?.status === 'enabled';
}

export const WORKFLOW_WAIT_LIMITS = {
  /** Bounded payload; a wait is not a data store. */
  maxPayloadBytes: 16 * 1024,
  /** Default step timeout when the definition does not declare one. */
  defaultTimeoutSeconds: 300,
  /** Hard cap regardless of the definition; the execution deadline still wins. */
  maxTimeoutSeconds: 86_400,
  /** Bounded maintenance batches. */
  expiryBatchSize: 20,
  matchBatchSize: 20,
} as const;
