import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { z, ZodError } from 'zod';
import {
  TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG,
  tenantCampaignScope,
} from '../repositories/campaign-scope';
import { TENANT_CRM_READ_PERMISSION_SLUG } from '../repositories/tenant-membership.repository';
import { verifiedTenantTemplateScope } from '../repositories/template-scope';
import { CampaignService } from '../services/campaigns/campaign.service';
import { CampaignExecutionService } from '../services/campaigns/campaign-execution.service';
import { CampaignAnalyticsService } from '../services/campaigns/campaign-analytics.service';
import type { OutboxAdmissionService } from '../services/events/outbox-admission.service';
import {
  campaignMediaType,
  createCampaignSchema,
  templateVariables,
} from '../services/campaigns/campaign-contract';
import { validateCampaignMedia } from '../services/campaigns/campaign-media.service';
import {
  PrivateTenantMediaStore,
  type PrivateMediaStorage,
} from '../services/media/private-tenant-media.store';
import type { PrismaService } from '../services/prisma.service';
import { TemplateManagementService } from '../services/templates/template-management.service';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import type { TenantOutboundMessagingGate } from '../services/tenants/tenant-messaging-availability';
import { AppError, ValidationError } from '../utils/app-error';
import { parseMultipartForm } from '../utils/multipart';

const Uuid = z.string().uuid();

const PageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
});

const MediaFields = z
  .object({
    lineId: Uuid,
    templateId: z.string().regex(/^\d+$/).max(100),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  try {
    return schema.parse(input);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ValidationError(
        'Invalid request',
        error.issues.map((issue) => ({
          path: issue.path.join('.') || 'request',
          message: issue.message,
        })),
      );
    }
    throw error;
  }
}

function campaignNotFound(): AppError {
  return new AppError('Campaign not found', 404, 'CAMPAIGN_NOT_FOUND');
}

function attachmentNotFound(): AppError {
  return new AppError('Attachment not found', 404, 'CAMPAIGN_ATTACHMENT_NOT_FOUND');
}

function requireContext(req: Request) {
  if (!req.tenantContext) {
    throw new AppError('Workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
  }
  return req.tenantContext;
}

export type CampaignAttachmentPersist = (data: {
  id: string;
  tenantId: string;
  createdBy: string;
  lineId: string;
  templateId: string;
  fileId: string;
  folderId: string;
  filename: string;
  mimeType: string;
  mediaType: string;
  url: string;
  viewUrl: string;
}) => Promise<{ id: string; filename: string; mediaType: string }>;

/**
 * Tenant-aware campaign HTTP boundary (Phase 2.6E).
 *
 * Each handler builds the minimal branded scope from the already-authorized
 * TenantContext. The tenant id, actor, line, template, attachment and audience
 * are never taken from the request body as ownership proof. Private campaigns
 * are persisted without dispatch: no worker task, provider call or message
 * projection is produced here.
 */
export class TenantCampaignsController {
  private readonly media: PrivateTenantMediaStore;
  private readonly persistAttachment: CampaignAttachmentPersist;

  constructor(
    private readonly prisma: PrismaService,
    mediaStorage?: PrivateMediaStorage,
    persistAttachment?: CampaignAttachmentPersist,
    private readonly capabilities?: TenantCapabilityService,
    private readonly outboundGate?: TenantOutboundMessagingGate,
    private readonly outboxAdmission?: OutboxAdmissionService,
  ) {
    this.media = new PrivateTenantMediaStore(
      mediaStorage ? () => mediaStorage : undefined,
    );
    this.persistAttachment =
      persistAttachment ??
      ((data) =>
        this.prisma.campaignAttachment.create({
          data,
          select: { id: true, filename: true, mediaType: true },
        }));
  }

  list = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const context = requireContext(req);
    const { page } = parse(PageQuery, req.query);
    const service = new CampaignService(
      this.prisma,
      tenantCampaignScope(context, 'read'),
    );
    res.json(await service.list(page));
  };

  get = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const context = requireContext(req);
    const id = parse(Uuid, req.params.campaignId);
    const { page } = parse(PageQuery, req.query);
    const service = new CampaignService(
      this.prisma,
      tenantCampaignScope(context, 'read'),
    );
    try {
      res.json(await service.detail(id, page));
    } catch (error) {
      // A foreign UUID is indistinguishable from a missing one.
      if (error instanceof AppError && error.statusCode === 404) throw campaignNotFound();
      throw error;
    }
  };

  /**
   * Contextualized campaign results.
   *
   * Read-only, tenant-scoped and derived from persisted states. It returns
   * aggregate metrics only: never phones, message bodies or media references.
   * Mutually exclusive buckets and cumulative evidence are separate fields, so
   * delivered and read can never be summed as independent categories.
   */
  results = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const context = requireContext(req);
    const id = parse(Uuid, req.params.campaignId);
    const service = new CampaignAnalyticsService(
      this.prisma,
      tenantCampaignScope(context, 'read'),
    );
    try {
      const payload = await service.results(id);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(payload);
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 404) throw campaignNotFound();
      throw error;
    }
  };

  create = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {    const context = requireContext(req);
    if (!req.user) throw AppError.unauthorized();
    const input = parse(createCampaignSchema, req.body);
    const key = parse(Uuid, req.get('Idempotency-Key'));

    // Selecting Citizen is a CRM operation: it needs the CRM capability and
    // the CRM permission in addition to campaign manage. The CSV source stays
    // inside the campaign contract and never links a Citizen.
    if (input.audience.source === 'citizen') {
      if (!context.capabilities.crm) {
        throw new AppError(
          'Tenant capability is not enabled',
          403,
          'TENANT_CAPABILITY_DISABLED',
        );
      }
      if (!context.permissions.includes(TENANT_CRM_READ_PERMISSION_SLUG)) {
        throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
      }
    }

    const service = new CampaignService(
      this.prisma,
      tenantCampaignScope(context, 'write'),
    );
    res.status(202).json(await service.create(input, req.user.id, key));
  };

  /**
   * Explicit execution authorization.
   *
   * It persists a durable execution and one outbox intent per eligible
   * recipient and returns 202. It never sends: 202 means authorized/prepared,
   * not accepted by the provider.
   */
  execute = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const context = requireContext(req);
    if (!this.capabilities || !this.outboundGate) {
      throw new AppError('Campaign execution is not available', 403, 'TENANT_CAPABILITY_DISABLED');
    }
    const campaignId = parse(Uuid, req.params.campaignId);
    const key = parse(Uuid, req.get('Idempotency-Key'));
    const service = new CampaignExecutionService(
      this.prisma,
      tenantCampaignScope(context, 'execute'),
      {
        capabilities: this.capabilities,
        gate: this.outboundGate,
        ...(this.outboxAdmission ? { outboxAdmission: this.outboxAdmission } : {}),
      },
    );
    try {
      res.status(202).json(await service.execute(campaignId, key));
    } catch (error) {
      // A foreign UUID is indistinguishable from a missing one.
      if (error instanceof AppError && error.statusCode === 404) throw campaignNotFound();
      throw error;
    }
  };

  /**
   * Private campaign media upload.
   *
   * The file is written to the tenant's private namespace and only its
   * metadata is persisted. It never starts a send, never materializes media
   * against Meta and never falls back to the public bucket. If PostgreSQL
   * rejects the row, only the exact object created by this operation is
   * deleted.
   */
  uploadMedia = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const context = requireContext(req);
    if (!req.user) throw AppError.unauthorized();
    const form = parseMultipartForm(req);
    const fields = parse(MediaFields, form.fields);
    if (!form.files.file || Object.keys(form.files).length !== 1) {
      throw AppError.badRequest('Archivo de adjunto requerido');
    }
    const file = form.files.file;

    const templateService = new TemplateManagementService(
      this.prisma,
      verifiedTenantTemplateScope(context.tenantId, 'campaign.media', 'read'),
    );
    // A foreign line is a 404; the WABA/template must belong to it.
    await templateService.config(fields.lineId);
    const template = await templateService.assertOwnership(fields.lineId, fields.templateId);
    templateVariables(template);
    const kind = campaignMediaType(template);
    if (!kind) throw AppError.badRequest('La plantilla no requiere un adjunto');
    validateCampaignMedia(file, kind);

    this.media.assertConfigured();
    const id = randomUUID();
    const stored = await this.media.put({
      tenantId: context.tenantId,
      category: 'campaigns',
      attachmentId: id,
      filename: file.filename,
      mimeType: file.mimeType,
      buffer: file.buffer,
    });

    try {
      const persisted = await this.persistAttachment({
        id,
        tenantId: context.tenantId,
        createdBy: req.user.id,
        lineId: fields.lineId,
        templateId: fields.templateId,
        fileId: stored.storageKey,
        folderId: `tenants/${context.tenantId.toLowerCase()}/campaigns/${id}`,
        filename: file.filename.slice(0, 255),
        mimeType: file.mimeType,
        mediaType: kind,
        // Private marker, never a public URL. Materialization is 2.6F.
        url: `private://${stored.storageKey}`,
        viewUrl: `private://${stored.storageKey}`,
      });
      res.status(201).json({ ...persisted, filename: file.filename, mediaType: kind });
    } catch {
      try {
        await this.media.delete({
          tenantId: context.tenantId,
          category: 'campaigns',
          storageKey: stored.storageKey,
          attachmentId: id,
        });
      } catch {
        // The orphan is bounded by the recorded storage key. Never delete an
        // object this operation did not create.
        console.error('[Campaign] No se pudo compensar el adjunto privado', { attachmentId: id });
      }
      throw new AppError(
        'No se pudo registrar el adjunto de campaña',
        502,
        'CAMPAIGN_MEDIA_PERSIST_FAILED',
      );
    }
  };

  /**
   * Signs a private campaign attachment after re-checking ownership.
   *
   * The tenant namespace alone is not authorization: the persisted row must
   * belong to the selected tenant. Historical (tenant NULL) rows are rejected
   * from a private context. An already-issued URL remains valid until expiry.
   */
  signMedia = async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const context = requireContext(req);
    const id = parse(Uuid, req.params.attachmentId);
    const row = await this.prisma.campaignAttachment.findFirst({
      where: { id, tenantId: context.tenantId },
      select: {
        id: true,
        fileId: true,
        filename: true,
        mimeType: true,
        campaignId: true,
      },
    });
    if (!row) throw attachmentNotFound();
    if (row.campaignId) {
      const campaign = await this.prisma.campaign.findFirst({
        where: { id: row.campaignId, tenantId: context.tenantId },
        select: { id: true },
      });
      if (!campaign) throw attachmentNotFound();
    }
    const signed = await this.media.signedUrl({
      tenantId: context.tenantId,
      category: 'campaigns',
      storageKey: row.fileId,
      filename: row.filename,
      mimeType: row.mimeType,
    });
    res.json({ id: row.id, url: signed.url, expiresAt: signed.expiresAt });
  };
}

/** Re-exported for the route contract: execute is catalogued but not wired. */
export const CAMPAIGNS_MANAGE_PERMISSION = TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG;
