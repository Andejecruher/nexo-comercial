import type { CampaignMessageStatus, Prisma } from '@prisma/client';

/**
 * Private campaign delivery projection (Phase 2.6G.1).
 *
 * The provider webhook is authenticated by the messaging layer (HMAC + line),
 * and the message status timeline is already persisted by
 * `MessageRepository.upsertStatusInTransaction` inside the owning tenant scope.
 * This module only projects that verified evidence onto the campaign recipient
 * that owns the same provider wamid.
 *
 * Correlation is strictly persisted identity:
 *
 *   wamid + tenant + communication line
 *     -> outbox_events (campaign_recipient_id)
 *     -> campaign_recipients (campaign_id, execution_id)
 *     -> campaigns.tenant_id / campaign_executions.tenant_id + line
 *
 * A phone number, a template name or an approximate timestamp is NEVER used to
 * guess the campaign. An unknown wamid is left to the durable webhook retry
 * (the receipt stays unprocessed in `webhook_event_logs`).
 */
export type IncomingCampaignStatus = 'sent' | 'delivered' | 'read' | 'failed';

export interface CampaignDeliveryInput {
  tenantId: string;
  lineId: string;
  wamid: string;
  status: IncomingCampaignStatus;
  timestamp: Date;
  errorCode?: number;
  errorTitle?: string;
}

export interface CampaignDeliveryOutcome {
  /** A campaign intent was found for this wamid/tenant/line. */
  matched: boolean;
  /** The recipient aggregate actually changed. */
  applied: boolean;
  campaignId?: string;
  recipientId?: string;
  executionId?: string;
  previousStatus?: CampaignMessageStatus;
  status?: CampaignMessageStatus;
  dispatchState?: string;
}

/**
 * Provider result semantics, mirrored from the historical campaign webhook:
 *
 * - `sent` only advances a pending/sent recipient.
 * - `delivered` may repair an earlier failure but never a read.
 * - `read` is terminal-positive.
 * - `failed` never degrades delivered/read evidence.
 *
 * This is intentionally stricter than a plain rank comparison: a late failure
 * must not erase a delivery that the provider already confirmed.
 */
export const ALLOWED_PREVIOUS_CAMPAIGN_STATUS: Record<
  IncomingCampaignStatus,
  CampaignMessageStatus[]
> = {
  sent: ['pending', 'sent'],
  delivered: ['pending', 'sent', 'failed', 'delivered'],
  read: ['pending', 'sent', 'delivered', 'failed', 'read'],
  failed: ['pending', 'sent', 'failed'],
};

export function campaignStatusDecision(
  current: CampaignMessageStatus,
  incoming: IncomingCampaignStatus,
): boolean {
  return ALLOWED_PREVIOUS_CAMPAIGN_STATUS[incoming].includes(current) && current !== incoming;
}

function nextDispatchState(
  current: string,
  incoming: IncomingCampaignStatus,
): 'accepted' | 'finished' | 'uncertain' {
  // An uncertain attempt is never resolved by a projection: it requires an
  // explicit, auditable reconciliation. The evidence is still recorded.
  if (current === 'uncertain') return 'uncertain';
  return incoming === 'failed' ? 'finished' : 'accepted';
}

/**
 * Projects one verified provider status onto its campaign recipient.
 *
 * It must run inside the same transaction that persisted the `message_statuses`
 * row, so a rollback leaves no partial campaign state and no realtime event.
 */
export async function projectCampaignDelivery(
  tx: Prisma.TransactionClient,
  input: CampaignDeliveryInput,
): Promise<CampaignDeliveryOutcome> {
  const intent = await tx.outboxEvent.findFirst({
    where: {
      tenantId: input.tenantId,
      communicationLineId: input.lineId,
      wamid: input.wamid,
    },
    select: { campaignRecipientId: true },
  });
  if (!intent?.campaignRecipientId) return { matched: false, applied: false };

  const recipientId = intent.campaignRecipientId;
  // Serializes projection against preparation/reconciliation writers for the
  // same recipient. The lock is transaction-scoped and released at commit.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`campaign-recipient:${recipientId}`}, 0))`;

  const recipient = await tx.campaignRecipient.findFirst({
    where: { id: recipientId },
    select: {
      id: true,
      campaignId: true,
      executionId: true,
      status: true,
      dispatchState: true,
      sentAt: true,
      deliveredAt: true,
      readAt: true,
      failedAt: true,
      campaign: { select: { tenantId: true } },
      execution: {
        select: { id: true, tenantId: true, campaignId: true, communicationLineId: true },
      },
    },
  });
  // Ownership must be proven by every persisted hop. A mismatch is contained:
  // no write, no event, and the webhook stays retryable.
  if (
    !recipient ||
    !recipient.execution ||
    recipient.campaign.tenantId !== input.tenantId ||
    recipient.execution.tenantId !== input.tenantId ||
    recipient.execution.campaignId !== recipient.campaignId ||
    recipient.execution.communicationLineId !== input.lineId
  ) {
    return { matched: false, applied: false };
  }

  const previousStatus = recipient.status;
  const dispatchState = nextDispatchState(recipient.dispatchState, input.status);
  const applies = campaignStatusDecision(previousStatus, input.status);

  if (applies) {
    const updated = await tx.campaignRecipient.updateMany({
      // Optimistic fence: only the aggregate observed under the advisory lock.
      where: {
        id: recipient.id,
        status: previousStatus,
        dispatchState: recipient.dispatchState,
      },
      data: {
        status: input.status,
        dispatchState,
        errorCode:
          input.status === 'failed'
            ? String(input.errorCode ?? 'META_FAILED').slice(0, 80)
            : null,
      },
    });
    if (updated.count !== 1) return { matched: true, applied: false };
  }

  // Milestones are append-only: first evidence wins and is never replaced.
  // Each write is conditional on the column still being NULL, so two concurrent
  // receipts can never overwrite the first evidence.
  const milestones: Array<['sentAt' | 'deliveredAt' | 'readAt' | 'failedAt', Date]> = [];
  if (input.status === 'sent' && recipient.sentAt === null) milestones.push(['sentAt', input.timestamp]);
  if (
    (input.status === 'delivered' || input.status === 'read') &&
    recipient.deliveredAt === null
  )
    milestones.push(['deliveredAt', input.timestamp]);
  if (input.status === 'read' && recipient.readAt === null) milestones.push(['readAt', input.timestamp]);
  if (input.status === 'failed' && recipient.failedAt === null)
    milestones.push(['failedAt', input.timestamp]);
  for (const [field, value] of applies ? milestones : []) {
    await tx.campaignRecipient.updateMany({
      where: { id: recipient.id, [field]: null },
      data: { [field]: value },
    });
  }

  return {
    matched: true,
    applied: applies,
    campaignId: recipient.campaignId,
    recipientId: recipient.id,
    executionId: recipient.execution.id,
    previousStatus,
    status: applies ? input.status : previousStatus,
    dispatchState: applies ? dispatchState : recipient.dispatchState,
  };
}
