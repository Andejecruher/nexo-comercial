import type { NextFunction, Request, Response } from 'express';
import { z, ZodError } from 'zod';
import { CitizenRepository } from '../repositories/citizen.repository';
import { tenantCrmScope } from '../repositories/crm-scope';
import { DepartmentRepository } from '../repositories/department.repository';
import { NeighborhoodRepository } from '../repositories/neighborhood.repository';
import { TagRepository } from '../repositories/tag.repository';
import {
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import {
  CitizenBulkTagSchema,
  CitizensService,
  CreateCitizenSchema,
  UpdateCitizenSchema,
} from '../services/citizens.service';
import {
  CreateDepartmentSchema,
  DepartmentsService,
  UpdateDepartmentSchema,
} from '../services/departments.service';
import { NeighborhoodsService } from '../services/neighborhoods.service';
import type { PrismaService } from '../services/prisma.service';
import { CreateTagSchema, TagsService, UpdateTagSchema } from '../services/tags.service';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import { AppError, ValidationError } from '../utils/app-error';

const Uuid = z.string().uuid();

const PaginationSchema = z.object({
  cursor: Uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const QueryBoolean = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

const ContactListSchema = PaginationSchema.extend({
  search: z.string().trim().min(1).max(255).optional(),
  phone: z.string().trim().min(3).max(30).optional(),
  consentGiven: QueryBoolean.optional(),
  hasPhone: QueryBoolean.optional(),
  leadStatus: z.string().trim().min(1).max(50).optional(),
  sourceChannel: z.string().trim().min(1).max(50).optional(),
  neighborhoodId: Uuid.optional(),
  tagIds: z
    .union([Uuid, z.array(Uuid)])
    .transform((value) => (Array.isArray(value) ? value : [value]))
    .pipe(z.array(Uuid).max(20))
    .optional(),
});

const TagListSchema = PaginationSchema.extend({
  search: z.string().trim().min(1).max(255).optional(),
  color: z.string().trim().min(1).max(20).optional(),
});

const DepartmentListSchema = PaginationSchema.extend({
  search: z.string().trim().min(1).max(255).optional(),
  isActive: QueryBoolean.optional(),
});

const AvailabilityQuerySchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  at: z.string().trim().min(1),
});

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

/**
 * Tenant-scoped CRM HTTP boundary (Phase 2.3.2).
 *
 * Every service is built per request from the already resolved `TenantContext`.
 * The tenant id is NEVER read from the URL, query string or body: client input
 * can only narrow the authorized partition. The repository scope is mandatory
 * and fails closed when the permission is missing.
 */
export class TenantCrmController {
  constructor(private readonly prisma: PrismaService) {}

  private context(req: Request): Extract<TenantContext, { kind: 'tenant' }> {
    const context = req.tenantContext;
    if (!context || context.kind !== 'tenant') {
      throw new AppError('Active workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
    }
    return context;
  }

  private contacts(req: Request, access: 'read' | 'write'): CitizensService {
    const permission =
      access === 'read' ? TENANT_CRM_READ_PERMISSION_SLUG : TENANT_CRM_WRITE_PERMISSION_SLUG;
    return new CitizensService(
      new CitizenRepository(this.prisma),
      tenantCrmScope(this.context(req), permission),
    );
  }

  private tags(req: Request, access: 'read' | 'write'): TagsService {
    const permission =
      access === 'read' ? TENANT_CRM_READ_PERMISSION_SLUG : TENANT_CRM_WRITE_PERMISSION_SLUG;
    return new TagsService(
      new TagRepository(this.prisma),
      tenantCrmScope(this.context(req), permission),
    );
  }

  private departments(req: Request, access: 'read' | 'write'): DepartmentsService {
    const permission =
      access === 'read' ? TENANT_CRM_READ_PERMISSION_SLUG : TENANT_CRM_WRITE_PERMISSION_SLUG;
    return new DepartmentsService(
      new DepartmentRepository(this.prisma),
      tenantCrmScope(this.context(req), permission),
    );
  }

  // ── Contacts ───────────────────────────────────────────────────────────────

  listContacts = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = parse(ContactListSchema, req.query);
      const { cursor, limit, ...filters } = query;
      const result = await this.contacts(req, 'read').list({ cursor, limit, filters });
      res.json({ citizens: result.items, meta: result.meta });
    } catch (error) {
      next(error);
    }
  };

  getContact = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parse(Uuid, req.params.id);
      const citizen = await this.contacts(req, 'read').getById(id);
      res.json({ citizen });
    } catch (error) {
      next(error);
    }
  };

  contactProfile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parse(Uuid, req.params.id);
      const profile = await this.contacts(req, 'read').getProfile(id);
      res.json(profile);
    } catch (error) {
      next(error);
    }
  };

  createContact = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parse(CreateCitizenSchema, req.body);
      const citizen = await this.contacts(req, 'write').create(data);
      res.status(201).json({ citizen });
    } catch (error) {
      next(error);
    }
  };

  updateContact = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parse(Uuid, req.params.id);
      const data = parse(UpdateCitizenSchema, req.body);
      const citizen = await this.contacts(req, 'write').update(id, data);
      res.json({ citizen });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Contact deletion stays blocked for tenants. Citizen owns conversations,
   * event registrations and other rows in modules that are not tenant-isolated
   * yet (ON DELETE CASCADE), so deleting one could destroy data outside the CRM
   * boundary. It is refused until those dependencies are isolated.
   */
  deleteContact = (_req: Request, _res: Response, next: NextFunction): Promise<void> => {
    next(
      new AppError(
        'Contact deletion is blocked until dependent modules are tenant-isolated',
        409,
        'CRM_DELETE_BLOCKED_DEPENDENCY',
      ),
    );
    return Promise.resolve();
  };

  assignTag = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id, tagId } = parse(
        z.object({ id: Uuid, tagId: Uuid }),
        req.params,
      );
      const assigned = await this.contacts(req, 'write').assignTag(id, tagId, this.context(req).userId);
      res.status(201).json({ assigned });
    } catch (error) {
      next(error);
    }
  };

  removeTag = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { id, tagId } = parse(z.object({ id: Uuid, tagId: Uuid }), req.params);
      const removed = await this.contacts(req, 'write').removeTag(id, tagId);
      res.json({ removed });
    } catch (error) {
      next(error);
    }
  };

  bulkTags = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const payload = parse(CitizenBulkTagSchema, req.body);
      const result = await this.contacts(req, 'write').bulkTagAssignmentPartial(
        payload,
        this.context(req).userId,
      );
      res.json(result);
    } catch (error) {
      next(error);
    }
  };

  // ── Tags ───────────────────────────────────────────────────────────────────

  listTags = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = parse(TagListSchema, req.query);
      const { cursor, limit, ...filters } = query;
      const result = await this.tags(req, 'read').list({ cursor, limit, filters });
      res.json(result);
    } catch (error) {
      next(error);
    }
  };

  createTag = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parse(CreateTagSchema, req.body);
      const tag = await this.tags(req, 'write').create(data);
      res.status(201).json({ tag });
    } catch (error) {
      next(error);
    }
  };

  updateTag = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parse(Uuid, req.params.id);
      const data = parse(UpdateTagSchema, req.body);
      const tag = await this.tags(req, 'write').update(id, data);
      res.json({ tag });
    } catch (error) {
      next(error);
    }
  };

  deleteTag = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parse(Uuid, req.params.id);
      const tag = await this.tags(req, 'write').deleteTag(id);
      res.json({ tag });
    } catch (error) {
      next(error);
    }
  };

  // ── Departments & schedules ───────────────────────────────────────────────

  listDepartments = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = parse(DepartmentListSchema, req.query);
      const { cursor, limit, ...filters } = query;
      const result = await this.departments(req, 'read').list({ cursor, limit, filters });
      res.json(result);
    } catch (error) {
      next(error);
    }
  };

  getDepartment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parse(Uuid, req.params.id);
      const department = await this.departments(req, 'read').getById(id);
      res.json({ department });
    } catch (error) {
      next(error);
    }
  };

  createDepartment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = parse(CreateDepartmentSchema, req.body);
      const department = await this.departments(req, 'write').create(data);
      res.status(201).json({ department });
    } catch (error) {
      next(error);
    }
  };

  updateDepartment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parse(Uuid, req.params.id);
      const data = parse(UpdateDepartmentSchema, req.body);
      const department = await this.departments(req, 'write').update(id, data);
      res.json({ department });
    } catch (error) {
      next(error);
    }
  };

  deactivateDepartment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parse(Uuid, req.params.id);
      const department = await this.departments(req, 'write').deactivate(id);
      res.json({ department });
    } catch (error) {
      next(error);
    }
  };

  departmentAvailability = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { slug, at } = parse(AvailabilityQuerySchema, req.query);
      const availability = await this.departments(req, 'read').availability(slug, at);
      res.json(availability);
    } catch (error) {
      next(error);
    }
  };

  // ── Neighborhood (global catalog, read-only) ──────────────────────────────

  /**
   * Neighborhood is a shared geographic catalog, not tenant-owned. Tenants may
   * read it through this boundary but the router exposes no mutation: a private
   * workspace can never edit a global row.
   */
  listNeighborhoods = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = parse(PaginationSchema, req.query);
      const service = new NeighborhoodsService(new NeighborhoodRepository(this.prisma));
      const result = await service.list({ cursor: query.cursor, limit: query.limit, filters: {} });
      res.json(result);
    } catch (error) {
      next(error);
    }
  };
}
