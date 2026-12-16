import { ConversationStatus, TenantMembershipStatus } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';
import { z, ZodError } from 'zod';
import { ConversationRepository } from '../repositories/conversation.repository';
import {
  MessageRepository,
  serializeMessageForJson,
} from '../repositories/message.repository';
import { tenantMessagingScope, type MessagingAccess } from '../repositories/messaging-scope';
import { TENANT_MESSAGING_SEND_PERMISSION_SLUG } from '../repositories/tenant-membership.repository';
import type { PrismaService } from '../services/prisma.service';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import type { TenantOutboundMessagingService } from '../services/tenants/tenant-outbound-messaging.service';
import {
  TenantOutboundMessagingGate,
} from '../services/tenants/tenant-messaging-availability';
import type { RealtimeNotifier } from '../services/realtime/realtime-notifier.service';
import { AppError, ValidationError } from '../utils/app-error';

const Uuid = z.string().uuid();

const SendMessageBodySchema = z.object({
  body: z.string().min(1).max(4096),
});

const IdempotencyKeySchema = z.string().trim().min(8).max(200);

const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: Uuid.optional(),
  search: z.string().trim().max(200).optional(),
  inboxStatus: z.enum(['active', 'inactive']).optional(),
  communicationLineId: Uuid.optional(),
});

const StatusBodySchema = z.object({
  status: z.nativeEnum(ConversationStatus),
});

const AssignBodySchema = z.object({
  userId: Uuid,
  departmentSlug: z.string().trim().min(1).max(120).optional(),
});

const TransferBodySchema = z.object({
  departmentSlug: z.string().trim().min(1).max(120),
  reason: z.string().trim().max(500).optional(),
});

const ReleaseBodySchema = z
  .object({ reason: z.string().trim().max(200).optional() })
  .default({});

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

function conversationNotFound(): AppError {
  return new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
}

/**
 * Removes internal coordination fields from a conversation projection. The FSM
 * lock token is a capability to release another process's lock: it is never
 * exposed to an HTTP client, even one with read permission.
 */
function projectControlSafe<T>(conversation: T): T {
  if (!conversation || typeof conversation !== 'object') return conversation;
  const record = conversation as Record<string, unknown>;
  const meta = record.meta;
  if (!meta || typeof meta !== 'object') return conversation;
  const safeMeta = { ...(meta as Record<string, unknown>) };
  delete safeMeta.fsmLockToken;
  delete safeMeta.fsmLockedAt;
  return { ...record, meta: safeMeta } as T;
}

/**
 * Tenant-scoped messaging HTTP boundary (Phase 2.4D).
 *
 * Every repository is built per request from the already resolved
 * `TenantContext`; the tenant id is NEVER read from the URL, the query string or
 * the body, so client filters can only narrow the authorized partition. There is
 * no outbound send handler: commercial operation stays disabled.
 */
export class TenantMessagingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outboundService?: TenantOutboundMessagingService,
    private readonly outboundGate: TenantOutboundMessagingGate = new TenantOutboundMessagingGate(
      false,
    ),
    private readonly realtimeNotifier?: RealtimeNotifier,
  ) {}

  private context(req: Request): Extract<TenantContext, { kind: 'tenant' }> {
    const context = req.tenantContext;
    if (!context || context.kind !== 'tenant') {
      throw new AppError('Active workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
    }
    return context;
  }

  private conversations(req: Request, access: MessagingAccess): ConversationRepository {
    return new ConversationRepository(
      this.prisma,
      tenantMessagingScope(this.context(req), access),
      this.realtimeNotifier,
    );
  }

  private messages(req: Request, access: MessagingAccess): MessageRepository {
    return new MessageRepository(this.prisma, tenantMessagingScope(this.context(req), access));
  }

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = parse(ListQuerySchema, req.query);
      const result = await this.conversations(req, 'read').listWithContext(query);
      res.json({ ...result, items: result.items.map(projectControlSafe) });
    } catch (error) {
      next(error);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const conversationId = parse(Uuid, req.params.id);
      const conversation = await this.conversations(req, 'read').getConversationContext(
        conversationId,
      );
      if (!conversation) throw conversationNotFound();
      res.json({ conversation: projectControlSafe(conversation) });
    } catch (error) {
      next(error);
    }
  };

  listMessages = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const conversationId = parse(Uuid, req.params.id);
      const query = parse(ListQuerySchema.pick({ limit: true, cursor: true }), req.query);
      const conversation = await this.conversations(req, 'read').getConversationContext(
        conversationId,
      );
      if (!conversation) throw conversationNotFound();
      const result = await this.messages(req, 'read').listByConversation({
        conversationId,
        ...query,
      });
      res.json({
        items: result.items.map(serializeMessageForJson),
        hasNextPage: result.hasNextPage,
      });
    } catch (error) {
      next(error);
    }
  };

  markRead = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const conversationId = parse(Uuid, req.params.id);
      const userId = this.context(req).userId;
      await this.conversations(req, 'write').markConversationRead(userId, conversationId);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  updateStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const conversationId = parse(Uuid, req.params.id);
      const { status } = parse(StatusBodySchema, req.body);
      await this.conversations(req, 'write').updateConversationStatus(conversationId, status);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  assign = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const conversationId = parse(Uuid, req.params.id);
      const body = parse(AssignBodySchema, req.body);
      const tenantId = this.context(req).tenantId;
      // The assignee must be an active member of THIS tenant. A user id from
      // another workspace is rejected before any write happens (the database
      // trigger enforces the same rule as a second line of defense).
      const membership = await this.prisma.tenantMembership.findFirst({
        where: { tenantId, userId: body.userId, status: TenantMembershipStatus.active },
        select: { id: true },
      });
      if (!membership) {
        throw new AppError(
          'Assignee is not an active member of this workspace',
          422,
          'ASSIGNEE_NOT_TENANT_MEMBER',
        );
      }
      await this.conversations(req, 'write').applyAssignment({
        conversationId,
        userId: body.userId,
        departmentSlug: body.departmentSlug,
        lockMeta: true,
        setLockedAt: true,
      });
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  transfer = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const conversationId = parse(Uuid, req.params.id);
      const body = parse(TransferBodySchema, req.body);
      const context = this.context(req);
      await this.conversations(req, 'write').transferToDepartment({
        conversationId,
        departmentSlug: body.departmentSlug,
        transferredBy: context.userId,
        reason: body.reason ?? 'tenant_transfer',
        actorUserId: context.userId,
      });
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Explicit return of control to the bot. It only changes conversational
   * control: no workflow is resumed, no AI run is created and no permission is
   * granted. The response is an allowlisted projection of the control state.
   */
  release = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const conversationId = parse(Uuid, req.params.id);
      const body = parse(ReleaseBodySchema, req.body ?? {});
      const context = this.context(req);
      const outcome = await this.conversations(req, 'write').returnControlToAutomation({
        conversationId,
        actorUserId: context.userId,
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
      });
      res.status(200).json({
        data: {
          conversationId,
          changed: outcome.changed,
          control: {
            previous: outcome.previousState,
            current: outcome.currentState,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Outbound send.
   *
   * The module gate is evaluated first and is server-owned: a tenant permission
   * alone never enables the capability. When enabled, the context is the only
   * source of tenant identity (the body cannot carry a tenant) and the service
   * persists message + outbox intent in one transaction.
   */
  send = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      this.outboundGate.assertEnabled();
      const context = this.context(req);
      if (!context.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)) {
        throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
      }
      if (!this.outboundService) {
        throw new AppError(
          'Tenant messaging send is not enabled',
          403,
          'TENANT_MESSAGING_SEND_NOT_ENABLED',
        );
      }
      const conversationId = parse(Uuid, req.params.id);
      const { body } = parse(SendMessageBodySchema, req.body);
      const idempotencyKey = parse(
        IdempotencyKeySchema,
        req.header('idempotency-key'),
      );
      const result = await this.outboundService.send({
        context,
        conversationId,
        body,
        idempotencyKey,
      });
      res.status(result.isReplay ? 200 : 201).json(result);
    } catch (error) {
      next(error);
    }
  };
}
