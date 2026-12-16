/**
 * Closed catalogue of work classes that share the durable tenant cursor
 * (`tenant_work_scheduler`).
 *
 * Phase 2.8D.5.1: the cursor is partitioned by `(tenant_id, work_class)` so one
 * class serving a tenant cannot move that tenant to the back of another class.
 *
 * The catalogue is closed on purpose:
 * - It is not read from a payload, a header or tenant input.
 * - Each value belongs to a real claim path in the repository.
 * - Campaigns and individual messaging intentionally share `outbox`: they are
 *   the same consumer and the same line/tenant budgets.
 * - Adding a class requires a migration (the database CHECK constraint) and a
 *   consumer that actually claims that kind of work.
 */
export const WORK_CLASSES = ['outbox', 'bulk', 'workflow', 'ai', 'document', 'quotation'] as const;

export type WorkClass = (typeof WORK_CLASSES)[number];

export const WORK_CLASS = {
  /** Individual outbound messaging and campaigns (shared consumer/budgets). */
  outbox: 'outbox',
  /** Conversation bulk actions claimed by the bulk worker. */
  bulk: 'bulk',
  /** Durable workflow steps claimed by the workflow runner. */
  workflow: 'workflow',
  /** Private AI runs claimed by the AI execution worker. */
  ai: 'ai',
  /** Private document processing jobs claimed by the document worker. */
  document: 'document',
  /** Quotation requests claimed by the durable quotation consumer. */
  quotation: 'quotation',
} as const satisfies Record<string, WorkClass>;

export function isWorkClass(value: unknown): value is WorkClass {
  return typeof value === 'string' && (WORK_CLASSES as readonly string[]).includes(value);
}
