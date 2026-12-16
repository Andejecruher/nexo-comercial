import {
  MessageDirection,
  MessageType,
  type Campaign,
  type CampaignExecution,
  type CampaignExecutionStatus,
} from '@prisma/client';
import {
  CampaignRecipientRepository,
  CampaignRepository,
} from '../../repositories/campaign.repository';
import {
  campaignScopeTenantId,
  requireCampaignExecute,
  type CampaignRepositoryScope,
} from '../../repositories/campaign-scope';
import { verifiedTenantMessagingScope } from '../../repositories/messaging-scope';
import { MessageRepository } from '../../repositories/message.repository';
import { TENANT_MESSAGING_SEND_PERMISSION_SLUG } from '../../repositories/tenant-membership.repository';
import { formatPhoneForMeta } from '../../utils/phone-normalizer';
import { AppError } from '../../utils/app-error';
import { createStructuredLogger } from '../../utils/structured-logger';
import type { PrismaService } from '../prisma.service';
import { TENANT_CAPABILITY } from '../tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';
import type { TenantOutboundMessagingGate } from '../tenants/tenant-messaging-availability';
import { serializeOutboxPayload } from '../events/outbox-payload';
import {
  OutboxQueueSaturatedError,
  type OutboxAdmissionService,
} from '../events/outbox-admission.service';
import type { MetaTemplate } from '../templates/template-management.service';
import { WhatsAppLineConfigResolver } from '../whatsapp/whatsapp-line-config.resolver';
import { buildCampaignPayload, campaignMediaType, templateVariables } from './campaign-contract';
import { CampaignEligibilityService } from './campaign-eligibility.service';

const log = createStructuredLogger('CampaignExecution');
const INTENT_BATCH_SIZE = 200;
const EXECUTION_KEY_MAX = 255;

export interface CampaignExecutionDeps {
  capabilities: TenantCapabilityService;
  gate: TenantOutboundMessagingGate;
  /** Optional technical queue admission shared with individual messaging. */
  outboxAdmission?: OutboxAdmissionService;
}

export interface CampaignExecutionResult {
  executionId: string;
  campaignId: string;
  status: CampaignExecutionStatus;
  /** Authorization is not a send: no recipient is marked accepted here. */
  authorization: 'created' | 'replayed';
  preparedRecipients: number;
  blockedRecipients: number;
  blockedByCode: Record<string, number>;
  totalRecipients: number;
}

/**
 * Durable campaign execution authorization (Phase 2.6F).
 *
 * It persists an execution owned by the tenant/actor/line and one outbox intent
 * per eligible recipient. It never calls the WhatsApp provider, never
 * materializes media and never marks a recipient as sent. Sending is performed
 * only by the outbox worker after its own revalidation.
 *
 * The chain is explicit: execute permission AND messaging.send AND campaigns
 * capability AND messaging_outbound capability AND the global gate AND active
 * tenant/membership AND owned campaign/line/template/audience.
 */
export class CampaignExecutionService {
  private readonly campaigns: CampaignRepository;
  private readonly recipients: CampaignRecipientRepository;
  private readonly eligibility: CampaignEligibilityService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: CampaignRepositoryScope,
    private readonly deps: CampaignExecutionDeps,
  ) {
    requireCampaignExecute(scope);
    this.campaigns = new CampaignRepository(prisma, scope);
    this.recipients = new CampaignRecipientRepository(prisma, scope);
    this.eligibility = new CampaignEligibilityService(prisma);
  }

  private tenantId(): string {
    const tenantId = campaignScopeTenantId(this.scope);
    if (!tenantId) {
      throw new AppError('Campaign tenant scope is required', 403, 'CAMPAIGN_SCOPE_REQUIRED');
    }
    return tenantId;
  }

  async execute(campaignId: string, idempotencyKey: string): Promise<CampaignExecutionResult> {
    const tenantId = this.tenantId();
    if (idempotencyKey.length < 8 || idempotencyKey.length > 200) {
      throw new AppError('Invalid Idempotency-Key', 422, 'INVALID_IDEMPOTENCY_KEY');
    }
    await this.assertExecutionAuthorized(tenantId);

    const campaign = await this.campaigns.findForExecution(campaignId);
    if (!campaign) throw AppError.notFound('Campaña inexistente');

    const line = await this.assertLine(campaign);
    const snapshot = campaign.templateSnapshot as unknown as MetaTemplate;
    // Local compatibility only. Full provider revalidation happens immediately
    // before each external send, never at authorization time.
    templateVariables(snapshot);
    const mediaType = campaignMediaType(snapshot);
    const attachment = mediaType
      ? await this.prisma.campaignAttachment.findFirst({
          where: { campaignId: campaign.id, tenantId },
          select: { id: true },
        })
      : null;
    if (mediaType && !attachment) {
      throw new AppError(
        'La campaña requiere un adjunto privado',
        409,
        'CAMPAIGN_MEDIA_REQUIRED',
      );
    }
    if (campaign.templateId !== snapshot.id) {
      throw new AppError(
        'La plantilla de la campaña no coincide con su snapshot',
        409,
        'CAMPAIGN_TEMPLATE_MISMATCH',
      );
    }

    const execution = await this.ensureExecution(campaign, line.id, idempotencyKey);
    if (execution.status === 'prepared' || execution.status === 'revoked') {
      return this.summary(execution, 'replayed');
    }

    return this.prepare(campaign, execution, snapshot, mediaType !== undefined);
  }

  private async assertExecutionAuthorized(tenantId: string): Promise<void> {
    if (this.scope.kind === 'tenant') {
      const context = this.scope.context;
      if (context.membershipStatus !== 'active' || context.tenantStatus !== 'active') {
        throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
      }
      if (!context.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)) {
        throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
      }
    }
    await this.assertCapability(tenantId, TENANT_CAPABILITY.campaigns);
    this.deps.gate.assertEnabled();
    await this.assertCapability(tenantId, TENANT_CAPABILITY.messagingOutbound);
  }

  private async assertCapability(
    tenantId: string,
    capability: (typeof TENANT_CAPABILITY)[keyof typeof TENANT_CAPABILITY],
  ): Promise<void> {
    if (!(await this.deps.capabilities.isEnabledForTenant(tenantId, capability))) {
      throw new AppError('Tenant capability is not enabled', 403, 'TENANT_CAPABILITY_DISABLED');
    }
  }

  /** Line ownership, provider identity and WABA evidence; no fallback. */
  private async assertLine(campaign: Campaign): Promise<{ id: string }> {
    const tenantId = this.tenantId();
    const line = await this.prisma.communicationLine.findFirst({
      where: { id: campaign.lineId, tenantId },
      select: { id: true, isActive: true, channel: true },
    });
    if (!line) throw AppError.notFound('Línea inexistente');
    if (!line.isActive) {
      throw new AppError('Communication line is inactive', 409, 'COMMUNICATION_LINE_INACTIVE');
    }
    if (line.channel !== 'whatsapp') {
      throw new AppError(
        'Communication line is not a WhatsApp line',
        409,
        'COMMUNICATION_LINE_CHANNEL_INVALID',
      );
    }
    const config = await new WhatsAppLineConfigResolver(this.prisma).resolve({
      lineId: line.id,
      tenantId,
      requireTenantOwnership: true,
      allowDefault: false,
      bypassCache: true,
    });
    if (config.tenantId !== tenantId) throw AppError.notFound('Línea inexistente');
    if (config.phoneNumberId !== campaign.phoneNumberId) {
      throw new AppError(
        'La línea de la campaña cambió de número',
        409,
        'CAMPAIGN_LINE_PHONE_MISMATCH',
      );
    }
    if (!config.businessAccountId || !/^\d+$/.test(config.businessAccountId)) {
      throw new AppError('Configura el WABA ID de la línea', 409, 'WABA_NOT_CONFIGURED');
    }
    return { id: line.id };
  }

  private async ensureExecution(
    campaign: Campaign,
    lineId: string,
    idempotencyKey: string,
  ): Promise<CampaignExecution> {
    const tenantId = this.tenantId();
    const existing = await this.prisma.campaignExecution.findFirst({
      where: { tenantId, campaignId: campaign.id },
    });
    if (existing) return existing;

    try {
      return await this.prisma.campaignExecution.create({
        data: {
          tenantId,
          campaignId: campaign.id,
          actorUserId: this.actorUserId(),
          communicationLineId: lineId,
          templateId: campaign.templateId,
          correlationId: `campaign:${campaign.id}:execution`,
          idempotencyKey,
        },
      });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      const byKey = await this.prisma.campaignExecution.findFirst({
        where: { tenantId, idempotencyKey },
      });
      if (byKey && byKey.campaignId !== campaign.id) {
        throw AppError.conflict('La clave de idempotencia ya se usó para otra campaña');
      }
      const winner = await this.prisma.campaignExecution.findFirst({
        where: { tenantId, campaignId: campaign.id },
      });
      if (winner) return winner;
      throw AppError.conflict('La campaña ya está siendo autorizada; reintenta');
    }
  }

  private actorUserId(): string {
    if (this.scope.kind === 'tenant') return this.scope.context.userId;
    throw new AppError(
      'An actor context is required to authorize a campaign',
      403,
      'CAMPAIGN_ACTOR_REQUIRED',
    );
  }

  private async prepare(
    campaign: Campaign,
    execution: CampaignExecution,
    snapshot: MetaTemplate,
    requiresMedia: boolean,
  ): Promise<CampaignExecutionResult> {
    const tenantId = this.tenantId();
    const prepared: string[] = [];
    const blockedByCode: Record<string, number> = {};
    let blocked = 0;
    let cursor: string | undefined;

    for (;;) {
      const page = await this.recipients.listForExecution(
        campaign.id,
        cursor,
        INTENT_BATCH_SIZE,
      );
      if (page.length === 0) break;
      for (const recipient of page) {
        cursor = recipient.id;
        if (recipient.executionId === execution.id) {
          prepared.push(recipient.id);
          continue;
        }
        if (recipient.executionId) {
          blocked += 1;
          blockedByCode.RECIPIENT_OWNED_BY_OTHER_EXECUTION =
            (blockedByCode.RECIPIENT_OWNED_BY_OTHER_EXECUTION ?? 0) + 1;
          continue;
        }
        const decision = await this.eligibility.evaluate({ campaign, recipient });
        if (!decision.eligible) {
          await this.prisma.campaignRecipient.updateMany({
            where: { id: recipient.id, executionId: null },
            data: { eligibilityCode: decision.code },
          });
          blocked += 1;
          blockedByCode[decision.code] = (blockedByCode[decision.code] ?? 0) + 1;
          continue;
        }
        try {
          await this.persistIntent(campaign, execution, recipient, snapshot, requiresMedia);
          prepared.push(recipient.id);
        } catch (error) {
          if (error instanceof AppError) {
            if (error.code === 'CAMPAIGN_PREPARATION_BACKPRESSURE') {
              // Durable, resumable state: a partially prepared campaign is
              // never reported as prepared.
              await this.prisma.campaignExecution.updateMany({
                where: { id: execution.id, status: { in: ['authorized', 'preparing'] } },
                data: { status: 'preparing' },
              });
            }
            throw error;
          }
          log('error', 'campaign.prepare_failed', execution.id, {
            tenantId,
            campaignId: campaign.id,
            recipientId: recipient.id,
          });
          await this.prisma.campaignExecution.updateMany({
            where: { id: execution.id, status: { in: ['authorized', 'preparing'] } },
            data: { status: 'preparing' },
          });
          // The durable execution and already prepared intents are recoverable:
          // a retry resumes from the recipients still lacking an intent.
          throw new AppError(
            'La preparación de la campaña quedó incompleta; reintenta',
            503,
            'CAMPAIGN_PREPARATION_INCOMPLETE',
          );
        }
      }
    }

    if (prepared.length === 0) {
      await this.prisma.campaignExecution.updateMany({
        where: { id: execution.id, status: { in: ['authorized', 'preparing'] } },
        data: {
          status: 'revoked',
          revokedAt: new Date(),
          revokeReason: 'NO_ELIGIBLE_RECIPIENTS',
        },
      });
      throw new AppError(
        'La campaña no tiene destinatarios elegibles',
        409,
        'CAMPAIGN_NO_ELIGIBLE_RECIPIENTS',
      );
    }

    const updated = await this.prisma.campaignExecution.updateMany({
      where: { id: execution.id, status: { in: ['authorized', 'preparing'] } },
      data: { status: 'prepared', preparedAt: new Date() },
    });
    await this.prisma.campaign.updateMany({
      where: { id: campaign.id, tenantId },
      data: { status: 'running' },
    });
    const current = await this.prisma.campaignExecution.findUniqueOrThrow({
      where: { id: execution.id },
    });
    void updated;
    return this.summary(current, 'created', {
      prepared: prepared.length,
      blocked,
      byCode: blockedByCode,
    });
  }

  /**
   * One recipient intent = Message + OutboxEvent + recipient link in a single
   * transaction. A concurrent/retried preparation replays the existing rows
   * instead of creating a second intent.
   */
  private async persistIntent(
    campaign: Campaign,
    execution: CampaignExecution,
    recipient: {
      id: string;
      citizenId: string | null;
      phone: string;
      variables: unknown;
    },
    snapshot: MetaTemplate,
    requiresMedia: boolean,
  ): Promise<void> {
    if (!recipient.citizenId) {
      throw new AppError(
        'El destinatario no tiene evidencia individual de consentimiento',
        409,
        'CAMPAIGN_CSV_EXECUTION_BLOCKED',
      );
    }
    const tenantId = this.tenantId();
    const conversationId = await this.resolveConversation(
      tenantId,
      recipient.citizenId,
      campaign.lineId,
    );
    const key = `tenant:${tenantId}:campaign:${campaign.id}:recipient:${recipient.id}`;
    if (key.length > EXECUTION_KEY_MAX) {
      throw new AppError('Campaign intent key too long', 500, 'CAMPAIGN_INTENT_KEY_INVALID');
    }
    const values = { ...(recipient.variables as Record<string, string>) };
    if (requiresMedia) values['header.media'] = '0';
    const payload = buildCampaignPayload(
      snapshot,
      values,
      formatPhoneForMeta(recipient.phone),
      recipient.id,
    );
    const lineContext = { lineId: campaign.lineId };
    const messageRepo = new MessageRepository(
      this.prisma,
      verifiedTenantMessagingScope(tenantId, 'campaign.execute', 'write'),
    );

    await this.prisma.$transaction(
      async (tx) => {
        const existingOutbox = await tx.outboxEvent.findFirst({
          where: { tenantId, campaignRecipientId: recipient.id },
          select: { id: true },
        });
        if (!existingOutbox) {
          // Atomic admission under a per-tenant advisory lock: a saturated
          // tenant cannot lose recipients or duplicate intents. The preparation
          // stays `preparing` and is resumable from the recipients still
          // lacking an intent.
          if (this.deps.outboxAdmission) {
            try {
              await this.deps.outboxAdmission.assertTenantCapacity(tx, tenantId);
            } catch (error) {
              if (error instanceof OutboxQueueSaturatedError) {
                log('warn', 'campaign.preparation_backpressure', execution.id, {
                  tenantId,
                  campaignId: campaign.id,
                  pending: error.pending,
                  limit: error.limit,
                });
                // The execution row is updated outside this rolled-back
                // transaction by the preparation loop; the durable intent and
                // the audience are untouched.
                throw new AppError(
                  'La cola outbound del tenant está saturada; la preparación se reanudará',
                  503,
                  'CAMPAIGN_PREPARATION_BACKPRESSURE',
                );
              }
              throw error;
            }
          }
          let message = await tx.message.findUnique({
            where: { idempotencyKey: key },
            select: { id: true },
          });
          if (!message) {
            message = await messageRepo.createInTransaction(tx, {
              conversationId,
              body: `campaign:${snapshot.name}`,
              direction: MessageDirection.outbound,
              messageType: MessageType.template,
              idempotencyKey: key,
              sendByUserId: execution.actorUserId,
              meta: {
                lineId: campaign.lineId,
                campaignId: campaign.id,
                campaignRecipientId: recipient.id,
                source: 'campaign',
              },
            });
          }
          await tx.outboxEvent.create({
            data: {
              tenantId,
              conversationId,
              messageId: message.id,
              communicationLineId: campaign.lineId,
              actorUserId: execution.actorUserId,
              campaignRecipientId: recipient.id,
              correlationId: key,
              phone: recipient.phone,
              idempotencyKey: key,
              payload: serializeOutboxPayload(payload, lineContext) as object,
            },
            select: { id: true },
          });
        }
        const linked = await tx.campaignRecipient.updateMany({
          where: { id: recipient.id, executionId: null },
          data: {
            executionId: execution.id,
            authorizedAt: new Date(),
            eligibilityCode: 'ELIGIBLE',
          },
        });
        if (linked.count !== 1) {
          // A concurrent preparation of the SAME execution is a replay, not a
          // conflict: the other transaction already linked this recipient.
          const owner = await tx.campaignRecipient.findUnique({
            where: { id: recipient.id },
            select: { executionId: true },
          });
          if (owner?.executionId !== execution.id) {
            throw new AppError(
              'El destinatario ya pertenece a otra ejecución',
              409,
              'CAMPAIGN_RECIPIENT_ALREADY_AUTHORIZED',
            );
          }
        }
      },
      { timeout: 20_000 },
    );
  }

  /**
   * Reuses the citizen's conversation on the campaign line. It never reactivates
   * a closed cycle, never closes tickets and never creates one: execution does
   * not need a ticket to be authorized.
   */
  private async resolveConversation(
    tenantId: string,
    citizenId: string,
    lineId: string,
  ): Promise<string> {
    const where = { citizenId, tenantId, communicationLineId: lineId };
    return this.prisma.$transaction(async (tx) => {
      // Serializes concurrent preparations for the same contact/line without
      // relying on a constraint that may not exist for every line binding.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`campaign-conversation:${tenantId}:${citizenId}:${lineId}`}, 0))`;
      const existing = await tx.conversation.findFirst({
        where,
        orderBy: { updatedAt: 'desc' },
        select: { id: true },
      });
      if (existing) return existing.id;
      const created = await tx.conversation.create({
        data: {
          citizenId,
          tenantId,
          communicationLineId: lineId,
          meta: { create: { tenantId, communicationLineId: lineId } },
        },
        select: { id: true },
      });
      return created.id;
    });
  }

  private async summary(
    execution: CampaignExecution,
    authorization: 'created' | 'replayed',
    extra?: {
      prepared: number;
      blocked: number;
      byCode: Record<string, number>;
    },
  ): Promise<CampaignExecutionResult> {
    const totalRecipients = await this.prisma.campaignRecipient.count({
      where: { campaignId: execution.campaignId },
    });
    const prepared =
      extra?.prepared ??
      (await this.prisma.campaignRecipient.count({
        where: { executionId: execution.id, eligibilityCode: 'ELIGIBLE' },
      }));
    const byCode = extra?.byCode ?? {};
    return {
      executionId: execution.id,
      campaignId: execution.campaignId,
      status: execution.status,
      authorization,
      preparedRecipients: prepared,
      blockedRecipients: extra?.blocked ?? 0,
      blockedByCode: byCode,
      totalRecipients,
    };
  }
}
