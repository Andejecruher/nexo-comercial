import { AppError } from '../../utils/app-error';
import {
  CampaignRecipientRepository,
  CampaignRepository,
} from '../../repositories/campaign.repository';
import {
  campaignScopeTenantId,
  requireCampaignRead,
  type CampaignRepositoryScope,
} from '../../repositories/campaign-scope';
import type { PrismaService } from '../prisma.service';

/**
 * Campaign result metrics (Phase 2.6G.3).
 *
 * Every query is contextualized by `CampaignRepositoryScope`: a campaign of
 * another tenant is indistinguishable from a missing one. Metrics are derived
 * exclusively from persisted recipient/outbox/execution rows; nothing is
 * inferred from provider text or from the outbox JSON payload.
 *
 * Two families are deliberately separated:
 *
 * - `buckets` are MUTUALLY EXCLUSIVE (they add up to the audience total).
 * - `evidence` is CUMULATIVE and overlapping: `delivered` includes `read`.
 *
 * Summing delivered + read as independent categories is therefore forbidden by
 * the type/shape of the response and documented in CAMPAIGN_ANALYTICS_AND_REALTIME.md.
 */
export interface CampaignResults {
  campaignId: string;
  tenantId: string;
  execution: {
    id: string;
    status: string;
    authorizedAt: string;
    preparedAt: string | null;
    revokedAt: string | null;
    revokeReason: string | null;
  } | null;
  audience: {
    total: number;
    authorized: number;
    blocked: number;
    blockedByCode: Record<string, number>;
  };
  /** Mutually exclusive; the sum equals `audience.total`. */
  buckets: {
    notAuthorized: number;
    queued: number;
    sending: number;
    accepted: number;
    delivered: number;
    read: number;
    failed: number;
    finished: number;
    uncertain: number;
  };
  /** Cumulative and overlapping. `delivered` already includes `read`. */
  evidence: {
    accepted: number;
    delivered: number;
    read: number;
    failed: number;
  };
  processing: {
    outbox: {
      pending: number;
      sending: number;
      failed: number;
      sent: number;
      deadLettered: number;
    };
    /** No intent is still pending/sending/failed and no recipient is queued. */
    complete: boolean;
    /** Every accepted recipient reached at least `delivered`. */
    deliveryComplete: boolean;
    state:
      | 'preparing'
      | 'dispatching'
      | 'awaiting_results'
      | 'completed'
      | 'needs_review'
      | 'blocked';
  };
  rates: {
    audienceCoverage: number | null;
    acceptance: number | null;
    delivery: number | null;
    read: number | null;
    failure: number | null;
    exclusion: number | null;
  };
  /** Explicit denominator for every rate; 0 means the rate is null. */
  denominators: {
    audienceCoverage: number;
    acceptance: number;
    delivery: number;
    read: number;
    failure: number;
    exclusion: number;
  };
}

function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

export class CampaignAnalyticsService {
  private readonly campaigns: CampaignRepository;
  private readonly recipients: CampaignRecipientRepository;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: CampaignRepositoryScope,
  ) {
    requireCampaignRead(scope);
    this.campaigns = new CampaignRepository(prisma, scope);
    this.recipients = new CampaignRecipientRepository(prisma, scope);
  }

  async results(campaignId: string): Promise<CampaignResults> {
    const tenantId = campaignScopeTenantId(this.scope);
    if (!tenantId) {
      // Analytics is a private-tenant surface; historical campaigns keep their
      // legacy dashboard and are never mixed into private results.
      throw new AppError('Campaign tenant scope is required', 403, 'CAMPAIGN_SCOPE_REQUIRED');
    }
    const campaign = await this.campaigns.findById(campaignId);
    if (!campaign) throw AppError.notFound('Campaña inexistente');

    const [rows, eligibility, outbox, execution] = await Promise.all([
      this.recipients.listMetricsRows(campaignId),
      this.recipients.groupByEligibilityCode(campaignId),
      this.recipients.groupOutboxByStatus(campaignId),
      this.prisma.campaignExecution.findFirst({
        where: { campaignId, tenantId },
        select: {
          id: true,
          status: true,
          authorizedAt: true,
          preparedAt: true,
          revokedAt: true,
          revokeReason: true,
        },
      }),
    ]);

    const buckets: CampaignResults['buckets'] = {
      notAuthorized: 0,
      queued: 0,
      sending: 0,
      accepted: 0,
      delivered: 0,
      read: 0,
      failed: 0,
      finished: 0,
      uncertain: 0,
    };
    const evidence = { accepted: 0, delivered: 0, read: 0, failed: 0 };
    // Unique attempted recipients: accepted once, plus failures/uncertainties
    // that never got a provider id. A recipient accepted and later failed is
    // still one attempt, so it is never double-counted in a denominator.
    let failedNotAccepted = 0;
    let uncertainNotAccepted = 0;
    for (const row of rows) {
      // Uncertain is classified first: provider evidence is recorded but the
      // aggregate stays in quarantine until an explicit reconciliation.
      if (!row.executionId) buckets.notAuthorized += 1;
      else if (row.dispatchState === 'uncertain') buckets.uncertain += 1;
      else if (row.status === 'read') buckets.read += 1;
      else if (row.status === 'delivered') buckets.delivered += 1;
      else if (row.status === 'failed') buckets.failed += 1;
      else if (row.dispatchState === 'accepted') buckets.accepted += 1;
      else if (row.dispatchState === 'finished') buckets.finished += 1;
      else if (row.dispatchState === 'sending') buckets.sending += 1;
      else buckets.queued += 1;

      if (row.acceptedAt) evidence.accepted += 1;
      if (row.deliveredAt) evidence.delivered += 1;
      if (row.readAt) evidence.read += 1;
      if (row.failedAt) evidence.failed += 1;
      if (row.failedAt && !row.acceptedAt) failedNotAccepted += 1;
      if (row.dispatchState === 'uncertain' && !row.acceptedAt) uncertainNotAccepted += 1;
    }

    const blockedByCode: Record<string, number> = {};
    let blocked = 0;
    for (const group of eligibility) {
      if (!group.eligibilityCode || group.eligibilityCode === 'ELIGIBLE') continue;
      blockedByCode[group.eligibilityCode] =
        (blockedByCode[group.eligibilityCode] ?? 0) + group._count._all;
      blocked += group._count._all;
    }

    const outboxCounts = { pending: 0, sending: 0, failed: 0, sent: 0, deadLettered: 0 };
    for (const group of outbox) {
      if (group.status === 'pending') outboxCounts.pending += group._count._all;
      else if (group.status === 'sending') outboxCounts.sending += group._count._all;
      else if (group.status === 'failed') outboxCounts.failed += group._count._all;
      else if (group.status === 'sent') outboxCounts.sent += group._count._all;
      else if (group.status === 'dead_lettered') outboxCounts.deadLettered += group._count._all;
    }

    const total = rows.length;
    const authorized = rows.filter((row) => row.executionId !== null).length;
    // Processing completion is about intents, not about provider delivery.
    const dispatchComplete =
      outboxCounts.pending + outboxCounts.sending + outboxCounts.failed === 0 &&
      buckets.queued + buckets.sending === 0;
    const deliveryComplete =
      dispatchComplete && evidence.accepted > 0 && evidence.delivered >= evidence.accepted;

    const state: CampaignResults['processing']['state'] = (() => {
      if (!execution || execution.status === 'authorized' || execution.status === 'preparing')
        return 'preparing';
      if (execution.status === 'revoked') return 'blocked';
      if (buckets.uncertain > 0) return 'needs_review';
      if (!dispatchComplete) return 'dispatching';
      if (evidence.accepted > evidence.delivered) return 'awaiting_results';
      return 'completed';
    })();

    const attempted = evidence.accepted + failedNotAccepted + uncertainNotAccepted;
    const acceptanceDenominator = attempted;
    const deliveryDenominator = evidence.accepted;
    const failureDenominator = attempted;

    return {
      campaignId,
      tenantId,
      execution: execution
        ? {
            id: execution.id,
            status: execution.status,
            authorizedAt: execution.authorizedAt.toISOString(),
            preparedAt: execution.preparedAt?.toISOString() ?? null,
            revokedAt: execution.revokedAt?.toISOString() ?? null,
            revokeReason: execution.revokeReason ?? null,
          }
        : null,
      audience: { total, authorized, blocked, blockedByCode },
      buckets,
      evidence,
      processing: {
        outbox: outboxCounts,
        complete: dispatchComplete,
        deliveryComplete,
        state,
      },
      rates: {
        audienceCoverage: rate(authorized, total),
        acceptance: rate(evidence.accepted, acceptanceDenominator),
        delivery: rate(evidence.delivered, deliveryDenominator),
        read: rate(evidence.read, deliveryDenominator),
        failure: rate(evidence.failed, failureDenominator),
        exclusion: rate(blocked, total),
      },
      denominators: {
        audienceCoverage: total,
        acceptance: acceptanceDenominator,
        delivery: deliveryDenominator,
        read: deliveryDenominator,
        failure: failureDenominator,
        exclusion: total,
      },
    };
  }
}
