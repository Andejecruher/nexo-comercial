import type { NextFunction, Request, Response } from 'express';
import { z, ZodError } from 'zod';
import { MessageRepository, serializeMessageForJson } from '../repositories/message.repository';
import { verifiedTenantMessagingScope } from '../repositories/messaging-scope';
import {
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_TICKETS_READ_PERMISSION_SLUG,
} from '../repositories/tenant-membership.repository';
import type { TicketWithRelations } from '../repositories/ticket.repository';
import { TicketRepository } from '../repositories/ticket.repository';
import { tenantTicketScope } from '../repositories/ticket-scope';
import type { GcsMediaStorage } from '../services/media/gcs-media-storage';
import { withSignedMediaUrls } from '../services/media/message-media-urls.service';
import type { PrismaService } from '../services/prisma.service';
import { TENANT_CAPABILITY } from '../services/tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import { TicketService } from '../services/tickets/ticket.service';
import {
  TicketPriority,
  TicketSource,
  TicketStatus,
  type Ticket,
} from '../services/tickets/ticket.types';
import { AppError, ValidationError } from '../utils/app-error';

const Uuid = z.string().uuid();

const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(500).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  sortBy: z.enum(['updatedAt', 'createdAt', 'priority']).optional(),
  sort: z.enum(['asc', 'desc']).optional(),
  citizenId: Uuid.optional(),
  status: z.nativeEnum(TicketStatus).optional(),
  priority: z.nativeEnum(TicketPriority).optional(),
  departmentSlug: z.string().trim().min(1).max(100).optional(),
  assignedUserId: Uuid.optional(),
  search: z.string().trim().min(1).max(255).optional(),
});

const MessagesQuerySchema = z.object({
  cursor: Uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const CreateTicketBody = z.object({
  conversationId: Uuid,
  citizenId: Uuid,
  title: z.string().trim().min(1).max(255).optional(),
  description: z.string().trim().min(1).max(10_000).optional(),
  priority: z.nativeEnum(TicketPriority).optional(),
  source: z.nativeEnum(TicketSource).optional(),
  departmentSlug: z.string().trim().min(1).max(100).optional(),
});

const UpdateStatusBody = z.object({
  status: z.nativeEnum(TicketStatus),
  escalationReason: z.string().trim().min(1).max(500).optional(),
});

const CloseTicketBody = z.object({
  reason: z.string().trim().min(1).max(50).optional(),
  summary: z.string().trim().min(1).max(2000).optional(),
});

const AssignTicketBody = z
  .object({
    userId: Uuid.nullable().optional(),
    departmentSlug: z.string().trim().min(1).max(100).optional(),
  })
  .refine((value) => value.userId !== undefined || value.departmentSlug !== undefined, {
    message: 'userId or departmentSlug is required',
  });

const TransferTicketBody = z.object({
  departmentSlug: z.string().trim().min(1).max(100),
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

function ticketNotFound(): AppError {
  return new AppError('Ticket not found', 404, 'TICKET_NOT_FOUND');
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

/** Safe ticket DTO: no secrets, storage keys or internal tenant columns. */
function ticketToJson(row: TicketWithRelations) {
  return {
    id: row.id,
    folio: row.folio,
    conversationId: row.conversationId,
    citizenId: row.citizenId,
    citizenName: row.citizen?.name ?? row.conversation?.citizen?.name ?? null,
    citizenPhone: row.citizen?.phone ?? row.conversation?.citizen?.phone ?? null,
    channel: row.conversation?.channel ?? null,
    flowState: row.conversation?.meta?.flowState ?? null,
    conversationStatus: row.conversation?.status ?? null,
    status: row.status,
    priority: row.priority,
    source: row.source,
    departmentSlug: row.departmentSlug ?? null,
    assignedUserId: row.assignedUserId ?? null,
    title: row.title ?? null,
    description: row.description ?? null,
    closeReason: row.closeReason ?? null,
    closeSummary: row.closeSummary ?? null,
    closedAt: iso(row.closedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    conversation: row.conversation
      ? {
          id: row.conversation.id,
          citizenId: row.conversation.citizenId,
          status: row.conversation.status,
          channel: row.conversation.channel,
          assignedDept: row.conversation.assignedDept,
          assignedUserId: row.conversation.assignedUserId,
          flowState: row.conversation.meta?.flowState ?? null,
          departmentSlug: row.conversation.meta?.departmentSlug ?? null,
          createdAt: row.conversation.createdAt.toISOString(),
          updatedAt: row.conversation.updatedAt.toISOString(),
          citizen: row.conversation.citizen,
        }
      : null,
  };
}

function createdTicketToJson(row: Ticket) {
  return {
    id: row.id,
    folio: row.folio,
    conversationId: row.conversationId,
    citizenId: row.citizenId,
    status: row.status,
    priority: row.priority,
    source: row.source,
    departmentSlug: row.departmentSlug ?? null,
    assignedUserId: row.assignedUserId ?? null,
    title: row.title ?? null,
    description: row.description ?? null,
    closedAt: iso(row.closedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Tenant-scoped ticket HTTP boundary (Phase 2.5D).
 *
 * Every service is built per request from the already resolved
 * `TenantContext`. The tenant id is never read from the URL, query or body, and
 * the repository scope is branded and runtime-validated. Read handlers get a
 * read scope; mutation handlers get a write scope. A write scope is never
 * reused to serve a read route.
 */
export class TenantTicketsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimeNotifier?: ConstructorParameters<typeof TicketService>[2],
    private readonly capabilities?: TenantCapabilityService,
    private readonly mediaStorage?: Pick<GcsMediaStorage, 'getSignedUrl'>,
  ) {}

  private context(req: Request): Extract<TenantContext, { kind: 'tenant' }> {
    const context = req.tenantContext;
    if (!context || context.kind !== 'tenant') {
      throw new AppError('Active workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
    }
    return context;
  }

  private service(req: Request, access: 'read' | 'write'): TicketService {
    const context = this.context(req);
    const permission =
      access === 'read'
        ? [TENANT_TICKETS_READ_PERMISSION_SLUG, TENANT_TICKETS_MANAGE_PERMISSION_SLUG]
        : [TENANT_TICKETS_MANAGE_PERMISSION_SLUG];
    if (!permission.some((slug) => context.permissions.includes(slug))) {
      throw new AppError('Ticket permission denied', 403, 'TICKET_PERMISSION_DENIED');
    }
    const scope = tenantTicketScope(context, access);
    return new TicketService(
      new TicketRepository(this.prisma, scope),
      scope,
      this.realtimeNotifier,
      this.prisma,
    );
  }

  /**
   * Messages are read through the messaging repository because it owns the
   * media/status serialization. The scope is server-derived from the already
   * authorized TenantContext and is only reached after the ticket itself was
   * resolved inside the ticket scope: no request value can name another tenant.
   */
  private messagesRepository(req: Request): MessageRepository {
    const context = this.context(req);
    return new MessageRepository(
      this.prisma,
      verifiedTenantMessagingScope(
        context.tenantId,
        'tenant-tickets.messages',
        'read',
      ),
    );
  }

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = parse(ListQuerySchema, req.query);
      const result = await this.service(req, 'read').listTicketsPage({
        page: query.page,
        limit: query.limit,
        ...(query.sortBy ? { sortBy: query.sortBy } : {}),
        ...(query.sort ? { sort: query.sort } : {}),
        ...(query.citizenId ? { citizenId: query.citizenId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.priority ? { priority: query.priority } : {}),
        ...(query.departmentSlug ? { departmentSlug: query.departmentSlug } : {}),
        ...(query.assignedUserId ? { assignedUserId: query.assignedUserId } : {}),
        ...(query.search ? { search: query.search } : {}),
      });

      res.json({
        data: result.rows.map(ticketToJson),
        pagination: {
          totalItems: result.totalItems,
          totalPages: result.totalPages,
          currentPage: result.currentPage,
          itemsPerPage: result.itemsPerPage,
          hasNextPage: result.hasNextPage,
          hasPrevPage: result.hasPrevPage,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ticketId = parse(Uuid, req.params.ticketId);
      const service = this.service(req, 'read');
      const ticket = await service.getTicketDetail(ticketId);
      if (!ticket) throw ticketNotFound();
      res.json({
        ticket: {
          ...ticketToJson(ticket),
          assigneeEligibility: await service.getAssigneeEligibility(ticketId),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  messages = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const ticketId = parse(Uuid, req.params.ticketId);
      const query = parse(MessagesQuerySchema, req.query);
      // Ownership of the ticket is verified before any message is read.
      const ticket = await this.service(req, 'read').getTicketById(ticketId);
      if (!ticket) throw ticketNotFound();

      const { items, hasNextPage } = await this.messagesRepository(req).listByTicket({
        ticketId,
        ...(query.cursor ? { cursor: query.cursor } : {}),
        limit: query.limit,
      });
      // Ticket authorization grants the ticket thread, not media delivery.
      // Signed URLs are only minted when the actor also holds messaging read
      // AND the tenant's messaging_media capability; otherwise attachment
      // metadata is returned without any URL or storage reference.
      const context = this.context(req);
      const mediaAuthorized =
        context.permissions.includes(TENANT_MESSAGING_READ_PERMISSION_SLUG) &&
        (await this.capabilities?.isEnabledForTenant(
          context.tenantId,
          TENANT_CAPABILITY.messagingMedia,
        )) === true;
      const signedItems = mediaAuthorized
        ? await withSignedMediaUrls(items, this.mediaStorage)
        : items;
      res.json({
        items: signedItems.map(serializeMessageForJson),
        meta: {
          nextCursor: hasNextPage && items.length > 0 ? items[0].id : null,
          hasNextPage,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = parse(CreateTicketBody, req.body);
      const context = this.context(req);
      if (body.departmentSlug) {
        const department = await this.prisma.department.findFirst({
          where: { tenantId: context.tenantId, slug: body.departmentSlug },
          select: { id: true },
        });
        if (!department) {
          throw new AppError('Department not found', 404, 'DEPARTMENT_NOT_FOUND');
        }
      }
      const service = this.service(req, 'write');
      const created = await service.createTicket(body);
      const detail = await service.getTicketDetail(created.id);
      res.status(201).json({ ticket: detail ? ticketToJson(detail) : createdTicketToJson(created) });
    } catch (error) {
      next(error);
    }
  };

  updateStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ticketId = parse(Uuid, req.params.ticketId);
      const body = parse(UpdateStatusBody, req.body);
      const service = this.service(req, 'write');
      await service.updateStatus(
        ticketId,
        body.status,
        body.escalationReason !== undefined
          ? { escalationReason: body.escalationReason }
          : undefined,
      );
      const detail = await service.getTicketDetail(ticketId);
      if (!detail) throw ticketNotFound();
      res.json({ ticket: ticketToJson(detail) });
    } catch (error) {
      next(error);
    }
  };

  close = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ticketId = parse(Uuid, req.params.ticketId);
      const body = parse(CloseTicketBody, req.body);
      const service = this.service(req, 'write');
      const result = await service.closeActiveTicketByRef(
        { ticketId },
        {
          ...(body.reason !== undefined ? { reason: body.reason } : {}),
          ...(body.summary !== undefined ? { summary: body.summary } : {}),
        },
      );
      res.json({
        ticket: {
          id: result.ticketId,
          conversationId: result.conversationId,
          folio: result.folio,
          status: TicketStatus.CLOSED,
          closedAt: result.closedAt.toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  assign = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ticketId = parse(Uuid, req.params.ticketId);
      const body = parse(AssignTicketBody, req.body);
      const service = this.service(req, 'write');
      await service.assignTicket(ticketId, {
        ...(body.userId !== undefined ? { userId: body.userId } : {}),
        ...(body.departmentSlug !== undefined ? { departmentSlug: body.departmentSlug } : {}),
      });
      const detail = await service.getTicketDetail(ticketId);
      if (!detail) throw ticketNotFound();
      res.json({
        ticket: {
          ...ticketToJson(detail),
          assigneeEligibility: await service.getAssigneeEligibility(ticketId),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  transfer = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ticketId = parse(Uuid, req.params.ticketId);
      const body = parse(TransferTicketBody, req.body);
      const service = this.service(req, 'write');
      await service.transferTicket(ticketId, { departmentSlug: body.departmentSlug });
      const detail = await service.getTicketDetail(ticketId);
      if (!detail) throw ticketNotFound();
      res.json({
        ticket: {
          ...ticketToJson(detail),
          assigneeEligibility: await service.getAssigneeEligibility(ticketId),
        },
      });
    } catch (error) {
      next(error);
    }
  };
}
