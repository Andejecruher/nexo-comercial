import { Prisma, type Campaign, type CampaignDispatchState, type CampaignMessageStatus } from '@prisma/client';
import type { PrismaService } from '../services/prisma.service';
import { AppError } from '../utils/app-error';
import {
  assertCampaignRepositoryScope,
  campaignParentFilter,
  campaignScopeTenantId,
  requireCampaignRead,
  requireCampaignExecute,
  requireCampaignWrite,
  withCampaignScope,
  type CampaignRepositoryScope,
} from './campaign-scope';

/** Summary shape shared by the list and detail endpoints. */
export const CAMPAIGN_SUMMARY_SELECT = {
  id: true,
  name: true,
  purpose: true,
  status: true,
  total: true,
  createdAt: true,
} satisfies Prisma.CampaignSelect;

export type CampaignSummaryRow = Prisma.CampaignGetPayload<{
  select: typeof CAMPAIGN_SUMMARY_SELECT;
}>;

export type CampaignRecipientWriteRow = Omit<
  Prisma.CampaignRecipientUncheckedCreateInput,
  'campaignId'
>;

export interface CampaignCreateWithAudienceInput {
  campaign: Prisma.CampaignUncheckedCreateInput;
  attachment?: { id: string; createdBy: string; lineId: string; templateId: string };
  recipients: CampaignRecipientWriteRow[];
}

/**
 * Scoped campaign persistence (Phase 2.6C).
 *
 * Every operation validates the branded scope at runtime and merges the scope
 * tenant LAST, so a caller filter can never widen or override ownership.
 * A foreign UUID, an idempotency key or an attachment id is never
 * authorization by itself.
 */
export class CampaignRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: CampaignRepositoryScope,
  ) {
    assertCampaignRepositoryScope(scope);
  }

  private get tenantId(): string | null {
    return campaignScopeTenantId(this.scope);
  }

  private where<T extends object>(where: T): T & { tenantId: string | null } {
    return withCampaignScope(this.scope, where);
  }

  async findById(id: string): Promise<Campaign | null> {
    requireCampaignRead(this.scope);
    return this.prisma.campaign.findFirst({ where: this.where({ id }) });
  }

  async findSummaryById(id: string): Promise<CampaignSummaryRow | null> {
    requireCampaignRead(this.scope);
    return this.prisma.campaign.findFirst({
      where: this.where({ id }),
      select: CAMPAIGN_SUMMARY_SELECT,
    });
  }

  /**
   * Execution-scoped campaign read. It requires the dedicated execute scope and
   * is never reachable through a plain read/manage grant.
   */
  async findForExecution(id: string): Promise<Campaign | null> {
    requireCampaignExecute(this.scope);
    return this.prisma.campaign.findFirst({ where: this.where({ id }) });
  }

  /** Idempotency lookup is contextualized: a key from another scope is invisible. */
  async findByIdempotencyKey(createdBy: string, idempotencyKey: string): Promise<Campaign | null> {
    requireCampaignRead(this.scope);
    return this.prisma.campaign.findFirst({ where: this.where({ createdBy, idempotencyKey }) });
  }

  async list(
    page: number,
    pageSize: number,
  ): Promise<{ rows: CampaignSummaryRow[]; total: number }> {
    requireCampaignRead(this.scope);
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.campaign.findMany({
        where: this.where({}),
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: CAMPAIGN_SUMMARY_SELECT,
      }),
      this.prisma.campaign.count({ where: this.where({}) }),
    ]);
    return { rows, total };
  }

  async count(): Promise<number> {
    requireCampaignRead(this.scope);
    return this.prisma.campaign.count({ where: this.where({}) });
  }

  /**
   * Looks up an unclaimed attachment in the authorized scope. `createdBy` is
   * an additional audit filter, never the owner proof: ownership comes from the
   * scope tenant (or the historical partition).
   */
  async findClaimableAttachment(input: {
    id: string;
    createdBy: string;
    lineId: string;
    templateId: string;
  }): Promise<{ id: string; mediaType: string; url: string } | null> {
    requireCampaignRead(this.scope);
    return this.prisma.campaignAttachment.findFirst({
      where: this.where({
        id: input.id,
        createdBy: input.createdBy,
        lineId: input.lineId,
        templateId: input.templateId,
        campaignId: null,
      }),
      select: { id: true, mediaType: true, url: true },
    });
  }

  /**
   * Persists campaign, attachment claim and recipients atomically. Either the
   * full audience exists or nothing does: no orphan recipients and no partial
   * attachment consumption.
   */
  async createWithAudience(input: CampaignCreateWithAudienceInput): Promise<Campaign> {
    requireCampaignWrite(this.scope);
    const tenantId = this.tenantId;
    return this.prisma.$transaction(
      async (tx) => {
        const campaign = await tx.campaign.create({
          data: { ...input.campaign, tenantId },
        });
        if (input.attachment) {
          const claimed = await tx.campaignAttachment.updateMany({
            where: {
              ...this.where({
                id: input.attachment.id,
                createdBy: input.attachment.createdBy,
                lineId: input.attachment.lineId,
                templateId: input.attachment.templateId,
                campaignId: null,
              }),
            },
            data: { campaignId: campaign.id },
          });
          if (claimed.count !== 1) {
            throw AppError.conflict('El adjunto ya pertenece a otra campaña');
          }
        }
        for (let offset = 0; offset < input.recipients.length; offset += 500) {
          await tx.campaignRecipient.createMany({
            data: input.recipients
              .slice(offset, offset + 500)
              .map((recipient) => ({ ...recipient, campaignId: campaign.id })),
          });
        }
        return campaign;
      },
      { timeout: 30_000 },
    );
  }

  /** Internal state update (worker/refresh), still scoped and never global. */
  async updateStatus(id: string, status: Campaign['status']): Promise<number> {
    requireCampaignWrite(this.scope);
    const result = await this.prisma.campaign.updateMany({
      where: this.where({ id }),
      data: { status },
    });
    return result.count;
  }
}

/**
 * Scoped recipient reads. Recipient rows inherit ownership from their campaign,
 * so every filter is constrained through the parent relation.
 */
export class CampaignRecipientRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: CampaignRepositoryScope,
  ) {
    assertCampaignRepositoryScope(scope);
  }

  private campaignFilter(): Prisma.CampaignRelationFilter {
    return { is: campaignParentFilter(this.scope) };
  }

  private where(campaignId: string): Prisma.CampaignRecipientWhereInput {
    return { campaignId, campaign: this.campaignFilter() };
  }

  async listByCampaign(
    campaignId: string,
    page: number,
    pageSize: number,
  ): Promise<
    Array<{
      id: string;
      phone: string;
      status: CampaignMessageStatus;
      dispatchState: CampaignDispatchState;
      errorCode: string | null;
      messageId: string | null;
    }>
  > {
    requireCampaignRead(this.scope);
    return this.prisma.campaignRecipient.findMany({
      where: this.where(campaignId),
      orderBy: { id: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        phone: true,
        status: true,
        dispatchState: true,
        errorCode: true,
        messageId: true,
      },
    });
  }

  async countByCampaign(campaignId: string): Promise<number> {
    requireCampaignRead(this.scope);
    return this.prisma.campaignRecipient.count({ where: this.where(campaignId) });
  }

  async groupByStatus(
    campaignId: string,
  ): Promise<Array<{ status: CampaignMessageStatus; _count: { _all: number } }>> {
    requireCampaignRead(this.scope);
    const rows = await this.prisma.campaignRecipient.groupBy({
      by: ['status'],
      where: this.where(campaignId),
      _count: { _all: true },
    });
    return rows;
  }

  async groupByDispatchState(
    campaignId: string,
  ): Promise<Array<{ dispatchState: CampaignDispatchState; _count: { _all: number } }>> {
    requireCampaignRead(this.scope);
    const rows = await this.prisma.campaignRecipient.groupBy({
      by: ['dispatchState'],
      where: this.where(campaignId),
      _count: { _all: true },
    });
    return rows;
  }

  /** Blocking reasons recorded during preparation (never inferred from text). */
  async groupByEligibilityCode(
    campaignId: string,
  ): Promise<Array<{ eligibilityCode: string | null; _count: { _all: number } }>> {
    requireCampaignRead(this.scope);
    const rows = await this.prisma.campaignRecipient.groupBy({
      by: ['eligibilityCode'],
      where: this.where(campaignId),
      _count: { _all: true },
    });
    return rows;
  }

  /**
   * Bounded per-campaign aggregate rows (MAX_RECIPIENTS = 2000 by contract).
   * Kept minimal so classification happens in one place without exposing
   * phones, variables or message content.
   */
  async listMetricsRows(campaignId: string): Promise<
    Array<{
      id: string;
      executionId: string | null;
      status: CampaignMessageStatus;
      dispatchState: CampaignDispatchState;
      acceptedAt: Date | null;
      deliveredAt: Date | null;
      readAt: Date | null;
      failedAt: Date | null;
    }>
  > {
    requireCampaignRead(this.scope);
    return this.prisma.campaignRecipient.findMany({
      where: this.where(campaignId),
      select: {
        id: true,
        executionId: true,
        status: true,
        dispatchState: true,
        acceptedAt: true,
        deliveredAt: true,
        readAt: true,
        failedAt: true,
      },
    });
  }

  /** Execution-scoped provider intents, for processing completion (not delivery). */
  async groupOutboxByStatus(
    campaignId: string,
  ): Promise<Array<{ status: string; _count: { _all: number } }>> {
    requireCampaignRead(this.scope);
    const rows = await this.prisma.outboxEvent.groupBy({
      by: ['status'],
      where: {
        campaignRecipientId: { not: null },
        campaignRecipient: { is: { campaignId, campaign: this.campaignFilter() } },
      },
      _count: { _all: true },
    });
    return rows;
  }

  /** Scoped lookup used to prove a recipient belongs to the authorized campaign. */
  async findById(id: string): Promise<{
    id: string;
    campaignId: string;
    phone: string;
    status: CampaignMessageStatus;
    messageId: string | null;
  } | null> {
    requireCampaignRead(this.scope);
    return this.prisma.campaignRecipient.findFirst({
      where: { id, campaign: this.campaignFilter() },
      select: { id: true, campaignId: true, phone: true, status: true, messageId: true },
    });
  }

  /** Execution-scoped recipient page (execute grant required). */
  async listForExecution(
    campaignId: string,
    cursor: string | undefined,
    take: number,
  ): Promise<
    Array<{
      id: string;
      citizenId: string | null;
      phone: string;
      variables: unknown;
      status: CampaignMessageStatus;
      dispatchState: CampaignDispatchState;
      executionId: string | null;
    }>
  > {
    requireCampaignExecute(this.scope);
    return this.prisma.campaignRecipient.findMany({
      where: this.where(campaignId),
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take,
      select: {
        id: true,
        citizenId: true,
        phone: true,
        variables: true,
        status: true,
        dispatchState: true,
        executionId: true,
      },
    });
  }

  async findForExecution(
    campaignId: string,
    recipientId: string,
  ): Promise<{
    id: string;
    campaignId: string;
    citizenId: string | null;
    phone: string;
    variables: unknown;
    status: CampaignMessageStatus;
    dispatchState: CampaignDispatchState;
    executionId: string | null;
  } | null> {
    requireCampaignExecute(this.scope);
    return this.prisma.campaignRecipient.findFirst({
      where: { id: recipientId, campaignId, campaign: this.campaignFilter() },
      select: {
        id: true,
        campaignId: true,
        citizenId: true,
        phone: true,
        variables: true,
        status: true,
        dispatchState: true,
        executionId: true,
      },
    });
  }
}
