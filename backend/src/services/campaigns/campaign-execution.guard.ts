import type {
  CampaignDispatchState,
  CampaignMessageStatus,
  OutboxEvent,
} from '@prisma/client';
import { TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG } from '../../repositories/campaign-scope';
import { verifiedTenantTemplateScope } from '../../repositories/template-scope';
import {
  resolveTenantMemberAuthorization,
  TENANT_MESSAGING_SEND_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { formatPhoneForMeta } from '../../utils/phone-normalizer';
import { AppError } from '../../utils/app-error';
import type { WaOutboundMessage } from '../../types/whatsapp.types';
import type { PrismaService } from '../prisma.service';
import { TENANT_CAPABILITY } from '../tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';
import { TemplateManagementService } from '../templates/template-management.service';
import { WhatsAppProvider } from '../whatsapp/whatsapp.provider';
import { PrivateTenantMediaStore } from '../media/private-tenant-media.store';
import { buildCampaignPayload, campaignMediaType, templateVariables } from './campaign-contract';
import { CampaignEligibilityService } from './campaign-eligibility.service';
import {
  DistributedRateLimiter,
  RateLimitCoordinationError,
} from '../rate-limit/distributed-rate-limiter.service';
import { destinationBucketKey } from '../rate-limit/rate-limit-keys';
import { RATE_LIMIT_POLICY } from '../rate-limit/rate-limit-policy';

/**
 * What the worker must do with a campaign-origin intent before any provider
 * call. The guard itself never sends.
 */
export type CampaignGuardOutcome =
  | { kind: 'send'; payload: WaOutboundMessage }
  | { kind: 'park'; reason: string; retryAfterMs: number }
  | { kind: 'retry'; reason: string; retryAfterMs: number }
  | { kind: 'deny'; reason: string; outcome: 'failed' | 'cancelled' };

export type CampaignGuardBlock = Exclude<CampaignGuardOutcome, { kind: 'send' }>;

export interface CampaignExecutionGuardDeps {
  provider: Pick<WhatsAppProvider, 'uploadMedia'>;
  capabilities?: TenantCapabilityService;
  outboundEnabled: () => boolean;
  mediaStore?: PrivateTenantMediaStore;
  distributedRateLimiter?: DistributedRateLimiter;
}

const MAX_PARK_MS = 60_000;

/**
 * Final pre-send revalidation for campaign intents (Phase 2.6F).
 *
 * Everything is re-read from persisted rows: owner, actor, line, template,
 * recipient consent/opt-out and media. A tampered outbox payload is never
 * trusted: the payload is rebuilt from the campaign, the revalidated template
 * and the recipient's stored variables.
 *
 * It runs BEFORE the provider send and before the send-attempt fence is
 * consumed by a real send, so a denial never creates an ambiguous external
 * result. Media upload is the only external call it performs; its failure is
 * retryable because no message was sent.
 */
export class CampaignExecutionGuard {
  private readonly eligibility: CampaignEligibilityService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly deps: CampaignExecutionGuardDeps,
  ) {
    this.eligibility = new CampaignEligibilityService(prisma);
  }

  async prepare(event: OutboxEvent): Promise<CampaignGuardOutcome> {
    try {
      return await this.evaluate(event);
    } catch (error) {
      if (error instanceof AppError) {
        const retryable = error.statusCode >= 500 || error.statusCode === 429;
        return retryable
          ? { kind: 'retry', reason: error.code ?? 'CAMPAIGN_GUARD_ERROR', retryAfterMs: 30_000 }
          : {
              kind: 'deny',
              reason: error.code ?? 'CAMPAIGN_GUARD_DENIED',
              outcome: 'failed',
            };
      }
      // Unknown failure before any send: safe to retry, never uncertain.
      return { kind: 'retry', reason: 'CAMPAIGN_GUARD_UNKNOWN', retryAfterMs: 30_000 };
    }
  }

  /**
   * Second, cheap revalidation after a concurrency slot was acquired and
   * immediately before the provider call. It re-reads the same persisted
   * conditions (execution, recipient, line, tenant, actor, capability, gate,
   * consent/opt-out) but never re-uploads media or consumes rate budget.
   */
  async revalidateAfterAdmission(event: OutboxEvent): Promise<CampaignGuardBlock | null> {
    const tenantId = event.tenantId;
    const recipientId = event.campaignRecipientId;
    if (!tenantId || !recipientId || !event.communicationLineId) {
      return { kind: 'deny', reason: 'CAMPAIGN_INTENT_OWNERSHIP_MISSING', outcome: 'failed' };
    }
    const recipient = await this.prisma.campaignRecipient.findFirst({
      where: { id: recipientId },
      include: { campaign: true, execution: true },
    });
    if (!recipient?.campaign || !recipient.execution) {
      return {
        kind: 'deny',
        reason: 'CAMPAIGN_EXECUTION_OWNERSHIP_MISMATCH',
        outcome: 'failed',
      };
    }
    if (
      recipient.campaign.tenantId !== tenantId ||
      recipient.execution.tenantId !== tenantId ||
      recipient.execution.id !== recipient.executionId
    ) {
      return {
        kind: 'deny',
        reason: 'CAMPAIGN_EXECUTION_OWNERSHIP_MISMATCH',
        outcome: 'failed',
      };
    }
    return this.revalidateBeforeSend({
      tenantId,
      executionId: recipient.execution.id,
      actorUserId: recipient.execution.actorUserId,
      recipientId,
      lineId: event.communicationLineId,
      requiresMedia: false,
      campaign: recipient.campaign,
      recipient,
    });
  }

  private async evaluate(event: OutboxEvent): Promise<CampaignGuardOutcome> {
    const tenantId = event.tenantId;
    const recipientId = event.campaignRecipientId;
    if (!tenantId || !recipientId || !event.communicationLineId) {
      return { kind: 'deny', reason: 'CAMPAIGN_INTENT_OWNERSHIP_MISSING', outcome: 'failed' };
    }

    const recipient = await this.prisma.campaignRecipient.findFirst({
      where: { id: recipientId },
      include: { campaign: { include: { attachment: true } }, execution: true },
    });
    const campaign = recipient?.campaign;
    const execution = recipient?.execution;
    if (
      !recipient ||
      !campaign ||
      !execution ||
      campaign.tenantId !== tenantId ||
      execution.tenantId !== tenantId ||
      execution.campaignId !== campaign.id ||
      execution.id !== recipient.executionId ||
      execution.communicationLineId !== event.communicationLineId ||
      execution.templateId !== campaign.templateId
    ) {
      return { kind: 'deny', reason: 'CAMPAIGN_EXECUTION_OWNERSHIP_MISMATCH', outcome: 'failed' };
    }
    if (execution.status === 'revoked') {
      return { kind: 'deny', reason: 'CAMPAIGN_EXECUTION_REVOKED', outcome: 'cancelled' };
    }
    if (recipient.status !== 'pending') {
      return { kind: 'deny', reason: 'CAMPAIGN_RECIPIENT_TERMINAL', outcome: 'failed' };
    }
    if (recipient.dispatchState === 'uncertain') {
      return { kind: 'deny', reason: 'CAMPAIGN_RECIPIENT_UNCERTAIN', outcome: 'failed' };
    }
    if (recipient.dispatchState === 'accepted' || recipient.dispatchState === 'finished') {
      return { kind: 'deny', reason: 'CAMPAIGN_RECIPIENT_TERMINAL', outcome: 'failed' };
    }

    const line = await this.prisma.communicationLine.findFirst({
      where: { id: event.communicationLineId, tenantId },
      select: {
        id: true,
        isActive: true,
        channel: true,
        whatsappPhoneNumberId: true,
        whatsappAccessToken: true,
        whatsappAppSecret: true,
      },
    });
    if (!line) return { kind: 'deny', reason: 'COMMUNICATION_LINE_NOT_FOUND', outcome: 'failed' };
    if (!line.isActive) {
      return { kind: 'deny', reason: 'COMMUNICATION_LINE_INACTIVE', outcome: 'cancelled' };
    }
    if (line.channel !== 'whatsapp' || !line.whatsappPhoneNumberId) {
      return { kind: 'deny', reason: 'COMMUNICATION_LINE_CHANNEL_INVALID', outcome: 'failed' };
    }
    if (!line.whatsappAccessToken || !line.whatsappAppSecret) {
      return { kind: 'deny', reason: 'COMMUNICATION_LINE_NOT_CONFIGURED', outcome: 'failed' };
    }
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true },
    });
    if (tenant?.status !== 'active') {
      return { kind: 'park', reason: 'TENANT_NOT_ACTIVE', retryAfterMs: MAX_PARK_MS };
    }

    const actor = await resolveTenantMemberAuthorization(
      this.prisma,
      tenantId,
      execution.actorUserId,
    );
    if (!actor || actor.status !== 'active') {
      return { kind: 'deny', reason: 'CAMPAIGN_ACTOR_MEMBERSHIP_REVOKED', outcome: 'cancelled' };
    }
    if (!actor.userActive) {
      return { kind: 'deny', reason: 'CAMPAIGN_ACTOR_USER_INACTIVE', outcome: 'cancelled' };
    }
    if (!actor.permissions.includes(TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG)) {
      return { kind: 'deny', reason: 'CAMPAIGN_EXECUTE_PERMISSION_REVOKED', outcome: 'cancelled' };
    }
    if (!actor.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)) {
      return { kind: 'deny', reason: 'MESSAGING_SEND_PERMISSION_REVOKED', outcome: 'cancelled' };
    }

    if (!this.deps.outboundEnabled()) {
      return { kind: 'park', reason: 'TENANT_OUTBOUND_MESSAGING_DISABLED', retryAfterMs: MAX_PARK_MS };
    }
    if (this.deps.capabilities) {
      const campaigns = await this.deps.capabilities.isEnabledForTenant(
        tenantId,
        TENANT_CAPABILITY.campaigns,
      );
      if (!campaigns) {
        return { kind: 'park', reason: 'CAMPAIGNS_CAPABILITY_DISABLED', retryAfterMs: MAX_PARK_MS };
      }
      const outbound = await this.deps.capabilities.isEnabledForTenant(
        tenantId,
        TENANT_CAPABILITY.messagingOutbound,
      );
      if (!outbound) {
        return {
          kind: 'park',
          reason: 'MESSAGING_OUTBOUND_CAPABILITY_DISABLED',
          retryAfterMs: MAX_PARK_MS,
        };
      }
    }

    const eligibility = await this.eligibility.evaluate({ campaign, recipient });
    if (!eligibility.eligible) {
      const reason =
        eligibility.code === 'OPT_OUT' || eligibility.code === 'CONSENT_MISSING'
          ? 'CAMPAIGN_RECIPIENT_NOT_ELIGIBLE'
          : `CAMPAIGN_RECIPIENT_${eligibility.code}`;
      return {
        kind: 'deny',
        reason,
        outcome: eligibility.code === 'RECIPIENT_UNCERTAIN' ? 'failed' : 'cancelled',
      };
    }

    // Template identity, language, approval and components are re-checked
    // against the owning line's WABA immediately before send.
    const templateService = new TemplateManagementService(
      this.prisma,
      verifiedTenantTemplateScope(tenantId, 'campaign.execute', 'read'),
    );
    const template = await templateService.assertOwnership(line.id, campaign.templateId);
    const snapshot = campaign.templateSnapshot as unknown as {
      id?: string;
      name?: string;
      language?: string;
    };
    if (template.id !== campaign.templateId || template.language !== snapshot.language) {
      return { kind: 'deny', reason: 'CAMPAIGN_TEMPLATE_CHANGED', outcome: 'failed' };
    }
    if (template.status !== 'APPROVED') {
      return { kind: 'deny', reason: 'CAMPAIGN_TEMPLATE_NOT_APPROVED', outcome: 'failed' };
    }
    templateVariables(template);

    const mediaType = campaignMediaType(template);
    let mediaId: string | undefined;
    if (mediaType) {
      if (
        this.deps.capabilities &&
        !(await this.deps.capabilities.isEnabledForTenant(
          tenantId,
          TENANT_CAPABILITY.messagingMedia,
        ))
      ) {
        return { kind: 'park', reason: 'MESSAGING_MEDIA_CAPABILITY_DISABLED', retryAfterMs: MAX_PARK_MS };
      }
      const materialized = await this.materializeMedia(campaign, line.id, tenantId);
      if (materialized.kind !== 'send') return materialized;
      mediaId = materialized.mediaId;
    }

    // Template lookup and media upload are external/slow operations that ran
    // after the first authorization read. Revalidate the sensitive mutable
    // conditions immediately before the send so a revocation during that
    // window is not ignored. This narrows, but does not eliminate, the TOCTOU
    // window: the provider call itself is not transactional.
    const finalCheck = await this.revalidateBeforeSend({
      tenantId,
      executionId: execution.id,
      actorUserId: execution.actorUserId,
      recipientId: recipient.id,
      lineId: line.id,
      requiresMedia: Boolean(mediaType),
      campaign,
      recipient,
    });
    if (finalCheck) return finalCheck;

    if (this.deps.distributedRateLimiter) {
      // Presupuesto compartido con la mensajería individual: misma política,
      // misma línea, mismo tenant. La adquisición ocurre después de preparar
      // recursos y antes de la revalidación final + envío.
      try {
        const budget = await this.deps.distributedRateLimiter.acquire({
          policy: RATE_LIMIT_POLICY.outboundMessage,
          dimensions: {
            tenant: tenantId,
            line: line.id,
            destination: destinationBucketKey(recipient.phone),
          },
        });
        if (!budget.admitted) {
          const jitterMs = Math.floor(Math.random() * 250);
          return {
            kind: 'park',
            reason: 'CAMPAIGN_LINE_RATE_LIMIT',
            retryAfterMs: Math.min(
              MAX_PARK_MS,
              budget.retryAfterSeconds * 1000 + jitterMs,
            ),
          };
        }
      } catch (error) {
        // Sin coordinación no hay envío: se difiere, nunca se falla abierto.
        if (error instanceof RateLimitCoordinationError) {
          return {
            kind: 'retry',
            reason: 'RATE_LIMIT_COORDINATION_UNAVAILABLE',
            retryAfterMs: 5_000,
          };
        }
        throw error;
      }
    }

    const values = { ...(recipient.variables as Record<string, string>) };
    if (mediaId) values['header.media'] = mediaId;
    const payload = buildCampaignPayload(
      template,
      values,
      formatPhoneForMeta(recipient.phone),
      recipient.id,
    );
    return { kind: 'send', payload };
  }

  /**
   * Cheap final re-read before the provider call. It covers the conditions
   * that can change while a template lookup or media upload is in flight:
   * execution revocation, recipient terminal state, line/tenant availability,
   * actor membership/permissions and recipient consent/opt-out.
   */
  private async revalidateBeforeSend(input: {
    tenantId: string;
    executionId: string;
    actorUserId: string;
    recipientId: string;
    lineId: string;
    requiresMedia: boolean;
    campaign: { id: string; tenantId: string | null; source: string };
    recipient: {
      id: string;
      citizenId: string | null;
      phone: string;
      status: CampaignMessageStatus;
      dispatchState: CampaignDispatchState;
    };
  }): Promise<CampaignGuardBlock | null> {
    const [execution, recipient, line, tenant] = await Promise.all([
      this.prisma.campaignExecution.findFirst({
        where: { id: input.executionId, tenantId: input.tenantId },
        select: { status: true },
      }),
      this.prisma.campaignRecipient.findFirst({
        where: { id: input.recipientId },
        select: { status: true, dispatchState: true },
      }),
      this.prisma.communicationLine.findFirst({
        where: { id: input.lineId, tenantId: input.tenantId },
        select: { isActive: true },
      }),
      this.prisma.tenant.findUnique({
        where: { id: input.tenantId },
        select: { status: true },
      }),
    ]);
    if (execution?.status === 'revoked') {
      return { kind: 'deny', reason: 'CAMPAIGN_EXECUTION_REVOKED', outcome: 'cancelled' };
    }
    if (
      !recipient ||
      recipient.status !== 'pending' ||
      recipient.dispatchState === 'accepted' ||
      recipient.dispatchState === 'finished' ||
      recipient.dispatchState === 'uncertain'
    ) {
      return { kind: 'deny', reason: 'CAMPAIGN_RECIPIENT_TERMINAL', outcome: 'failed' };
    }
    if (!line?.isActive) {
      return { kind: 'deny', reason: 'COMMUNICATION_LINE_INACTIVE', outcome: 'cancelled' };
    }
    if (tenant?.status !== 'active') {
      return { kind: 'park', reason: 'TENANT_NOT_ACTIVE', retryAfterMs: MAX_PARK_MS };
    }
    const actor = await resolveTenantMemberAuthorization(
      this.prisma,
      input.tenantId,
      input.actorUserId,
    );
    if (!actor || actor.status !== 'active' || !actor.userActive) {
      return { kind: 'deny', reason: 'CAMPAIGN_ACTOR_MEMBERSHIP_REVOKED', outcome: 'cancelled' };
    }
    if (
      !actor.permissions.includes(TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG) ||
      !actor.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)
    ) {
      return { kind: 'deny', reason: 'CAMPAIGN_EXECUTE_PERMISSION_REVOKED', outcome: 'cancelled' };
    }
    // The global gate and both capabilities can also change during the
    // template/media window. Re-read them here: parking is always safe because
    // no provider message was sent yet.
    if (!this.deps.outboundEnabled()) {
      return { kind: 'park', reason: 'TENANT_OUTBOUND_MESSAGING_DISABLED', retryAfterMs: MAX_PARK_MS };
    }
    if (this.deps.capabilities) {
      if (
        !(await this.deps.capabilities.isEnabledForTenant(
          input.tenantId,
          TENANT_CAPABILITY.campaigns,
        ))
      ) {
        return { kind: 'park', reason: 'CAMPAIGNS_CAPABILITY_DISABLED', retryAfterMs: MAX_PARK_MS };
      }
      if (
        !(await this.deps.capabilities.isEnabledForTenant(
          input.tenantId,
          TENANT_CAPABILITY.messagingOutbound,
        ))
      ) {
        return {
          kind: 'park',
          reason: 'MESSAGING_OUTBOUND_CAPABILITY_DISABLED',
          retryAfterMs: MAX_PARK_MS,
        };
      }
      if (
        input.requiresMedia &&
        !(await this.deps.capabilities.isEnabledForTenant(
          input.tenantId,
          TENANT_CAPABILITY.messagingMedia,
        ))
      ) {
        return {
          kind: 'park',
          reason: 'MESSAGING_MEDIA_CAPABILITY_DISABLED',
          retryAfterMs: MAX_PARK_MS,
        };
      }
    }
    const eligibility = await this.eligibility.evaluate({
      campaign: input.campaign,
      recipient: { ...input.recipient, ...recipient },
    });
    if (!eligibility.eligible) {
      return {
        kind: 'deny',
        reason:
          eligibility.code === 'OPT_OUT' || eligibility.code === 'CONSENT_MISSING'
            ? 'CAMPAIGN_RECIPIENT_NOT_ELIGIBLE'
            : `CAMPAIGN_RECIPIENT_${eligibility.code}`,
        outcome: eligibility.code === 'RECIPIENT_UNCERTAIN' ? 'failed' : 'cancelled',
      };
    }
    return null;
  }

  /**
   * Uploads the private attachment once per line/campaign and persists the
   * provider id before the message send. A concurrent uploader may win the
   * conditional update: the persisted id is then reused and the loser's
   * external object is an orphan (documented risk), never a second send.
   */
  private async materializeMedia(
    campaign: { id: string; tenantId: string | null; lineId: string; templateId: string; attachment: { id: string; tenantId: string | null; lineId: string; templateId: string; fileId: string; filename: string; mimeType: string; mediaType: string; providerMediaId: string | null; providerMediaLineId: string | null } | null },
    lineId: string,
    tenantId: string,
  ): Promise<{ kind: 'send'; mediaId: string } | CampaignGuardBlock> {
    const attachment = campaign.attachment;
    if (
      !attachment ||
      attachment.tenantId !== tenantId ||
      attachment.lineId !== lineId ||
      attachment.templateId !== campaign.templateId
    ) {
      return { kind: 'deny', reason: 'CAMPAIGN_MEDIA_OWNERSHIP_MISMATCH', outcome: 'failed' };
    }
    if (attachment.providerMediaId) {
      if (attachment.providerMediaLineId !== lineId) {
        return { kind: 'deny', reason: 'CAMPAIGN_MEDIA_LINE_MISMATCH', outcome: 'failed' };
      }
      return { kind: 'send', mediaId: attachment.providerMediaId };
    }
    const store = this.deps.mediaStore ?? new PrivateTenantMediaStore();
    let buffer: Buffer;
    try {
      buffer = await store.read({
        tenantId,
        category: 'campaigns',
        storageKey: attachment.fileId,
        attachmentId: attachment.id,
      });
    } catch (error) {
      return {
        kind: 'retry',
        reason:
          error instanceof AppError ? (error.code ?? 'CAMPAIGN_MEDIA_READ_FAILED') : 'CAMPAIGN_MEDIA_READ_FAILED',
        retryAfterMs: 30_000,
      };
    }
    let uploaded: { id: string };
    try {
      uploaded = await this.deps.provider.uploadMedia(
        buffer,
        attachment.mimeType,
        attachment.filename,
        { lineId, allowDefault: false, bypassCache: true },
      );
    } catch {
      // No message was sent: retry with backoff. The upload may have created an
      // external object, which is an orphan, not an accepted message.
      return { kind: 'retry', reason: 'CAMPAIGN_MEDIA_UPLOAD_FAILED', retryAfterMs: 30_000 };
    }
    if (!uploaded || typeof uploaded.id !== 'string' || !uploaded.id.trim()) {
      return { kind: 'retry', reason: 'CAMPAIGN_MEDIA_UPLOAD_INVALID', retryAfterMs: 30_000 };
    }
    await this.prisma.campaignAttachment.updateMany({
      where: { id: attachment.id, tenantId, providerMediaId: null },
      data: {
        providerMediaId: uploaded.id,
        providerMediaLineId: lineId,
        providerMediaAt: new Date(),
      },
    });
    const persisted = await this.prisma.campaignAttachment.findFirst({
      where: { id: attachment.id, tenantId },
      select: { providerMediaId: true, providerMediaLineId: true },
    });
    if (!persisted?.providerMediaId || persisted.providerMediaLineId !== lineId) {
      return { kind: 'retry', reason: 'CAMPAIGN_MEDIA_PERSIST_FAILED', retryAfterMs: 30_000 };
    }
    return { kind: 'send', mediaId: persisted.providerMediaId };
  }
}
