import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { z, ZodError } from 'zod';
import type { TenantBrandingService } from '../services/tenants/tenant-branding.service';
import type { TenantLogoService } from '../services/tenants/tenant-logo.service';
import type { TenantProvisioningService } from '../services/tenants/tenant-provisioning.service';
import type { TenantService } from '../services/tenants/tenant.service';
import {
  SaveOwnerBrandingSchema,
  TenantIdParamSchema,
  TenantListQuerySchema,
  UpdateTenantStatusSchema,
  type TenantLogoUpload,
} from '../services/tenants/tenant.contract';
import { toTenantDto, toTenantRegistrationReceipt } from '../services/tenants/tenant.mapper';
import type { AuditService } from '../services/audit.service';
import { AppError, ForbiddenError, ValidationError } from '../utils/app-error';
import { parseMultipartForm, type MultipartFilePart } from '../utils/multipart';

/**
 * HTTP layer of the tenant module: parses and delegates to the services.
 * Business rules live in `services/tenants`; errors reach the global error handler.
 */
export class TenantsController {
  constructor(
    private readonly tenants: TenantService,
    private readonly provisioning: TenantProvisioningService,
    private readonly branding: TenantBrandingService,
    private readonly logo: TenantLogoService,
    private readonly audit: Pick<AuditService, 'log'>,
  ) {}

  checkSlug: RequestHandler = handle(async (req, res) => {
    const { slug } = CheckSlugQuerySchema.parse(req.query);
    res.json(await this.tenants.checkSlug(slug));
  });

  /** Public registration: multipart only, creates the tenant and its Owner account. */
  register: RequestHandler = handle(async (req, res) => {
    const form = readTenantRegistrationMultipart(req);
    const result = await this.provisioning.provision(form.fields, form.logo);
    await this.audit.log({
      action: 'tenant.register',
      targetType: 'Tenant',
      targetId: result.tenant.id,
      metadata: {
        logo: form.logo !== undefined,
        invitationStatus: result.onboarding.invitationStatus,
      },
    });
    res.status(201).json(toTenantRegistrationReceipt(result.tenant, this.logo, result.onboarding));
  });

  /** Admin creation: JSON or multipart (with optional logo); same provisioning use case. */
  create: RequestHandler = handle(async (req, res) => {
    const form = req.is('multipart/form-data')
      ? readTenantRegistrationMultipart(req)
      : { fields: req.body as unknown, logo: undefined };
    const result = await this.provisioning.provision(form.fields, form.logo, {
      ...(req.user?.id !== undefined ? { actorId: req.user.id } : {}),
    });
    await this.audit.log({
      actorId: req.user?.id,
      action: 'tenant.create',
      targetType: 'Tenant',
      targetId: result.tenant.id,
      metadata: { logo: form.logo !== undefined },
    });
    res.status(201).json(toTenantDto(result.tenant, this.logo));
  });

  list: RequestHandler = handle(async (req, res) => {
    const { search, status } = HttpTenantListQuerySchema.parse(req.query);
    const page = await this.tenants.list({
      search,
      status,
      cursor: req.pagination.cursor,
      limit: req.pagination.limit,
    });
    res.json({ tenants: page.items, meta: page.meta });
  });

  get: RequestHandler = handle(async (req, res) => {
    const { id } = TenantIdParamSchema.parse(req.params);
    res.json(await this.tenants.getById(id));
  });

  update: RequestHandler = handle(async (req, res) => {
    const { id } = TenantIdParamSchema.parse(req.params);
    const tenant = await this.tenants.updateInfo(id, req.body as unknown);
    await this.audit.log({
      actorId: req.user?.id,
      action: 'tenant.update',
      targetType: 'Tenant',
      targetId: id,
    });
    res.json(tenant);
  });

  updateStatus: RequestHandler = handle(async (req, res) => {
    const { id } = TenantIdParamSchema.parse(req.params);
    const { status } = UpdateTenantStatusSchema.parse(req.body);
    const tenant = await this.tenants.updateStatus(id, status);
    await this.audit.log({
      actorId: req.user?.id,
      action: 'tenant.status.change',
      targetType: 'Tenant',
      targetId: id,
      metadata: { to: status },
    });
    res.json(tenant);
  });

  getBranding: RequestHandler = handle(async (req, res) => {
    const { id } = TenantIdParamSchema.parse(req.params);
    res.json(await this.branding.getByTenantId(id));
  });

  updateBranding: RequestHandler = handle(async (req, res) => {
    const { id } = TenantIdParamSchema.parse(req.params);
    const branding = await this.branding.update(id, req.body as unknown);
    await this.audit.log({
      actorId: req.user?.id,
      action: 'tenant.branding.update',
      targetType: 'TenantBranding',
      targetId: id,
      metadata: { primaryColor: branding.primaryColor, secondaryColor: branding.secondaryColor },
    });
    res.json(branding);
  });

  uploadLogo: RequestHandler = handle(async (req, res) => {
    const { id } = TenantIdParamSchema.parse(req.params);
    const { logo } = readLogoMultipart(req);
    await this.logo.upload(id, logo);
    await this.audit.log({
      actorId: req.user?.id,
      action: 'tenant.logo.upload',
      targetType: 'TenantBranding',
      targetId: id,
    });
    res.json(await this.branding.getByTenantId(id));
  });

  deleteLogo: RequestHandler = handle(async (req, res) => {
    const { id } = TenantIdParamSchema.parse(req.params);
    await this.logo.remove(id);
    await this.audit.log({
      actorId: req.user?.id,
      action: 'tenant.logo.delete',
      targetType: 'TenantBranding',
      targetId: id,
    });
    res.status(204).send();
  });

  /**
   * Tenants of the authenticated user. Mounted without tenant-context
   * middleware: the client needs this list to choose the tenant it will send
   * afterwards as `X-Tenant-Id`.
   */
  listMyTenants: RequestHandler = handle(async (req, res) => {
    if (!req.user) throw AppError.unauthorized();
    const memberships = await this.provisioning.listUserTenants(req.user.id);
    res.json({ memberships });
  });

  /** Owner's own tenant + branding for the welcome screen. Never accepts a tenant id. */
  getOwnerContext: RequestHandler = handle(async (req, res) => {
    if (!req.user || !req.tenantId) throw AppError.unauthorized();
    const context = await this.provisioning.getOwnerContext(req.user.id, req.tenantId);
    if (context === null) throw new ForbiddenError('Tenant ownership required');
    res.json(context);
  });

  saveOwnerBranding: RequestHandler = handle(async (req, res) => {
    if (!req.user || !req.tenantId) throw AppError.unauthorized();
    const { id: ownerId } = req.user;
    const tenantId = req.tenantId;
    const context = await this.provisioning.getOwnerContext(ownerId, tenantId);
    if (context?.accountStatus !== 'active') throw new ForbiddenError('Tenant ownership required');

    const form = req.is('multipart/form-data')
      ? parseMultipartForm(req, { maxParts: 3 })
      : { fields: req.body as unknown, files: {} };
    const colors = SaveOwnerBrandingSchema.parse(form.fields);
    const file = readLogoPart(form.files);
    const branding = await this.branding.saveForOwner(tenantId, ownerId, colors, file);
    await this.audit.log({
      actorId: ownerId,
      action: 'tenant.branding.update',
      targetType: 'TenantBranding',
      targetId: tenantId,
      metadata: { source: 'onboarding', logo: file !== undefined },
    });
    res.json(branding);
  });

  /**
   * Public resend for a pending Owner invitation. The response is identical
   * whether or not the email matches an eligible account (no enumeration).
   */
  resendOwnerInvitation: RequestHandler = handle(async (req, res) => {
    await this.provisioning.resendOwnerInvitation(req.body as unknown);
    res.status(202).json({
      message:
        'Si el correo corresponde a una cuenta pendiente, enviamos una nueva invitación. Revisá tu bandeja.',
    });
  });
}

/** Loose on purpose: the service normalizes and validates the slug itself. */
const CheckSlugQuerySchema = z.strictObject({ slug: z.string().min(1).max(200) });
const HttpTenantListQuerySchema = TenantListQuerySchema.extend({
  cursor: z.uuid().optional(),
  limit: z.string().optional(),
});

/** Runs an async handler and normalizes validation errors for the global error handler. */
function handle(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void fn(req, res).catch((error: unknown) => {
      if (error instanceof ZodError) {
        next(
          new ValidationError(
            'Datos inválidos',
            error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
          ),
        );
        return;
      }
      next(error);
    });
  };
}

function readTenantRegistrationMultipart(req: Request): {
  fields: Record<string, string>;
  logo: TenantLogoUpload | undefined;
} {
  // 9 campos de texto + logo; holgura para que el schema estricto rechace
  // campos desconocidos en lugar del límite del envelope.
  const form = parseMultipartForm(req, { maxParts: 12 });
  return { fields: form.fields, logo: readLogoPart(form.files) };
}

function readLogoMultipart(req: Request): { logo: TenantLogoUpload } {
  const form = parseMultipartForm(req, { maxParts: 1 });
  const logo = readLogoPart(form.files);
  if (logo === undefined)
    throw AppError.badRequest('Debes adjuntar exactamente un archivo "logo".');
  return { logo };
}

/** Accepts at most one file part, and it must be named `logo`. */
function readLogoPart(files: Record<string, MultipartFilePart>): TenantLogoUpload | undefined {
  const names = Object.keys(files);
  if (names.some((name) => name !== 'logo')) {
    throw AppError.badRequest('Solo se admite un archivo "logo".');
  }
  return files.logo;
}
