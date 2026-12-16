import { createHash, randomUUID } from 'crypto';
import { Prisma, type Campaign, type CampaignRecipient } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { TemplateManagementService } from '../templates/template-management.service';
import {
  historicalPlatformTemplateScope,
  verifiedTenantTemplateScope,
} from '../../repositories/template-scope';
import { BackgroundTaskDispatcher } from '../tasks/cloud-tasks-dispatcher.service';
import {
  WhatsAppLineConfigResolver,
  type WhatsAppLineRuntimeConfig,
} from '../whatsapp/whatsapp-line-config.resolver';
import { CitizenRepository } from '../../repositories/citizen.repository';
import {
  historicalPlatformCrmScope,
  tenantCrmScope,
  verifiedTenantCrmScope,
  type CrmRepositoryScope,
} from '../../repositories/crm-scope';
import { TENANT_CRM_READ_PERMISSION_SLUG } from '../../repositories/tenant-membership.repository';
import {
  CampaignRecipientRepository,
  CampaignRepository,
} from '../../repositories/campaign.repository';
import {
  assertCampaignRepositoryScope,
  campaignScopeTenantId,
  isPrivateCampaignScope,
  requireCampaignWrite,
  type CampaignRepositoryScope,
} from '../../repositories/campaign-scope';
import { AppError } from '../../utils/app-error';
import {
  CampaignInput,
  campaignMediaType,
  citizenFields,
  normalizePhone,
  resolveVariables,
  templateVariables,
} from './campaign-contract';

type CampaignSummary = Pick<Campaign, 'id' | 'name' | 'purpose' | 'status' | 'total' | 'createdAt'>;
type CampaignDetail = CampaignSummary & {
  counts: Record<CampaignRecipient['status'], number>;
  deliveredTotal: number;
  sentTotal: number;
  uncertain: number;
  recipients: Array<
    Pick<CampaignRecipient, 'id' | 'phone' | 'status' | 'dispatchState' | 'errorCode' | 'messageId'>
  >;
  page: number;
  pageSize: number;
};

const PAGE_SIZE = 25;
const RECIPIENT_PAGE_SIZE = 50;

export class CampaignService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: CampaignRepositoryScope,
    private readonly dispatcher?: BackgroundTaskDispatcher,
  ) {
    assertCampaignRepositoryScope(scope);
  }

  private get campaigns(): CampaignRepository {
    return new CampaignRepository(this.prisma, this.scope);
  }

  private get recipients(): CampaignRecipientRepository {
    return new CampaignRecipientRepository(this.prisma, this.scope);
  }

  private get tenantId(): string | null {
    return campaignScopeTenantId(this.scope);
  }

  /** The template scope mirrors the campaign partition; never a default. */
  private get templates(): TemplateManagementService {
    const tenantId = this.tenantId;
    return new TemplateManagementService(
      this.prisma,
      tenantId === null
        ? historicalPlatformTemplateScope('campaign.create', 'write')
        : verifiedTenantTemplateScope(tenantId, 'campaign.create', 'write'),
    );
  }

  /**
   * Resolves the line inside the authorized context. The legacy/historical path
   * keeps its platform-only checks; the private path proves tenant ownership and
   * provider identity without falling back to another scope.
   */
  private async resolveLine(lineId: string): Promise<WhatsAppLineRuntimeConfig> {
    if (this.scope.kind === 'platform-historical') {
      return this.templates.config(lineId);
    }
    const tenantId = this.tenantId;
    if (tenantId === null)
      throw new AppError('Campaign tenant scope is required', 403, 'CAMPAIGN_SCOPE_REQUIRED');
    let config: WhatsAppLineRuntimeConfig;
    try {
      config = await new WhatsAppLineConfigResolver(this.prisma).resolve({
        lineId,
        tenantId,
        requireTenantOwnership: true,
        allowDefault: false,
        bypassCache: true,
      });
    } catch (error) {
      // An unresolvable line in a private context is reported as a missing
      // resource: the same 404 for foreign, historical and unknown lines.
      if (error instanceof Error && error.message === 'No communication line resolved') {
        throw AppError.notFound('Línea inexistente');
      }
      throw error;
    }
    // A foreign line is indistinguishable from a missing one: no existence leak.
    if (config.tenantId !== tenantId) throw AppError.notFound('Línea inexistente');
    if (!config.businessAccountId || !/^\d+$/.test(config.businessAccountId))
      throw AppError.badRequest('Configura el WABA ID de la línea');
    return config;
  }

  /** CRM scope for audience selection: never derived without the required grant. */
  private audienceCrmScope(): CrmRepositoryScope {
    if (this.scope.kind === 'tenant') {
      return tenantCrmScope(this.scope.context, TENANT_CRM_READ_PERMISSION_SLUG);
    }
    if (this.scope.kind === 'verified-tenant') {
      return verifiedTenantCrmScope(this.scope.tenantId, 'campaign.audience');
    }
    return historicalPlatformCrmScope('campaign.audience');
  }

  async create(
    input: CampaignInput,
    userId: string,
    idempotencyKey: string,
  ): Promise<Pick<Campaign, 'id' | 'total' | 'status'>> {
    requireCampaignWrite(this.scope);
    const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const replay = (existing: Campaign): Pick<Campaign, 'id' | 'total' | 'status'> => {
      if (existing.requestHash !== requestHash)
        throw AppError.conflict('La clave de idempotencia ya se usó con otros datos');
      return { id: existing.id, total: existing.total, status: existing.status };
    };
    const existing = await this.campaigns.findByIdempotencyKey(userId, idempotencyKey);
    if (existing) return replay(existing);

    const config = await this.resolveLine(input.lineId);
    // Template ownership is resolved inside the same tenant partition as the
    // campaign: a foreign line, WABA or template id is never authorization.
    const template = await this.templates.assertOwnership(input.lineId, input.templateId);
    const variables = templateVariables(template);
    const mediaType = campaignMediaType(template);
    const attachment = input.attachmentId
      ? await this.campaigns.findClaimableAttachment({
          id: input.attachmentId,
          createdBy: userId,
          lineId: input.lineId,
          templateId: input.templateId,
        })
      : null;
    if (
      (mediaType && (!attachment || attachment.mediaType !== mediaType)) ||
      (!mediaType && input.attachmentId)
    )
      throw AppError.badRequest('Carga un adjunto compatible con esta plantilla y campaña');

    const recipients: Array<{
      phone: string;
      citizenId?: string;
      variables: Record<string, string>;
    }> = [];
    const seen = new Set<string>();
    const add = (row: Record<string, string>, rawPhone: string, citizenId?: string) => {
      const phone = normalizePhone(rawPhone);
      if (seen.has(phone)) throw AppError.badRequest('Hay teléfonos duplicados en la audiencia');
      seen.add(phone);
      recipients.push({
        phone,
        citizenId,
        variables: {
          ...resolveVariables(variables, input.mappings, row),
          ...(attachment ? { 'header.media': attachment.url } : {}),
        },
      });
    };

    if (input.audience.source === 'citizen') {
      if (
        Object.values(input.mappings).some(
          (m) =>
            m.mode === 'dynamic' &&
            !citizenFields.includes(m.field as (typeof citizenFields)[number]),
        )
      )
        throw AppError.badRequest('Campo de ciudadano no permitido');
      const ids = [...new Set(input.audience.citizenIds)];
      // UUIDs are not authorization: the CRM repository constrains every row to
      // the campaign tenant (or the historical partition) before filtering.
      const citizens = await new CitizenRepository(this.prisma).list({
        where: { id: { in: ids }, consentGiven: true, phone: { not: null } },
        limit: ids.length,
        scope: this.audienceCrmScope(),
      });
      if (citizens.length !== ids.length)
        throw AppError.badRequest('Hay ciudadanos sin teléfono, consentimiento o inexistentes');
      for (const citizen of citizens)
        add(
          Object.fromEntries(citizenFields.map((k) => [k, citizen[k] ?? ''])),
          citizen.phone!,
          citizen.id,
        );
    } else {
      for (const row of input.audience.rows) {
        if (Object.keys(row).length > 100) throw AppError.badRequest('Máximo 100 columnas');
        // CSV recipients inherit ownership from the campaign only. A phone
        // match never links (or enriches with) a Citizen of any tenant.
        add(
          row,
          Object.prototype.hasOwnProperty.call(row, input.audience.phoneColumn)
            ? row[input.audience.phoneColumn]
            : '',
        );
      }
    }

    const id = attachment?.id ?? randomUUID();
    try {
      await this.campaigns.createWithAudience({
        campaign: {
          id,
          name: input.name,
          purpose: input.purpose,
          lineId: input.lineId,
          phoneNumberId: config.phoneNumberId,
          templateId: template.id,
          templateSnapshot: template as unknown as Prisma.InputJsonValue,
          mappings: input.mappings,
          source: input.audience.source,
          total: recipients.length,
          createdBy: userId,
          consentConfirmedAt: new Date(),
          idempotencyKey,
          requestHash,
        },
        ...(attachment
          ? {
              attachment: {
                id: attachment.id,
                createdBy: userId,
                lineId: input.lineId,
                templateId: input.templateId,
              },
            }
          : {}),
        recipients,
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        // Bounded retry with a contextualized lookup: a concurrent winner is
        // only replayed when it belongs to this same scope.
        for (let attempt = 0; attempt < 3; attempt++) {
          const winner = await this.campaigns.findByIdempotencyKey(userId, idempotencyKey);
          if (winner) return replay(winner);
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        // A concurrent creation (or attachment claim) won without a replayable
        // row in this scope. Report a controlled conflict, never another
        // tenant's campaign and never a raw persistence error.
        throw AppError.conflict('La campaña ya está siendo creada; reintenta');
      }
      throw error;
    }
    // Private campaigns must not produce any execution effect (2.6C). The
    // durable row is preserved for the tenant-aware path in 2.6F.
    if (!isPrivateCampaignScope(this.scope)) {
      await this.dispatcher?.dispatchCampaign?.(id).catch(() => {
        console.warn('[Campaign] Dispatch pendiente de reconciliación', { campaignId: id });
      });
    }
    return { id, total: recipients.length, status: 'queued' };
  }

  async list(page: number): Promise<{
    rows: CampaignSummary[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const { rows, total } = await this.campaigns.list(page, PAGE_SIZE);
    return { rows, total, page, pageSize: PAGE_SIZE };
  }

  async detail(id: string, page: number): Promise<CampaignDetail> {
    // UUID is not authorization: the repository only returns the scoped row.
    const campaign = await this.campaigns.findSummaryById(id);
    if (!campaign) throw AppError.notFound('Campaña inexistente');
    const [groups, dispatch, recipients] = await Promise.all([
      this.recipients.groupByStatus(id),
      this.recipients.groupByDispatchState(id),
      this.recipients.listByCampaign(id, page, RECIPIENT_PAGE_SIZE),
    ]);
    const counts = { pending: 0, sent: 0, delivered: 0, read: 0, failed: 0 };
    for (const g of groups) counts[g.status] = g._count._all;
    return {
      ...campaign,
      counts,
      deliveredTotal: counts.delivered + counts.read,
      sentTotal: counts.sent + counts.delivered + counts.read,
      uncertain: dispatch.find((g) => g.dispatchState === 'uncertain')?._count._all ?? 0,
      recipients,
      page,
      pageSize: RECIPIENT_PAGE_SIZE,
    };
  }
}
