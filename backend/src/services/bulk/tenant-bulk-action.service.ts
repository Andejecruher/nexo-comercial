import { TenantMembershipStatus, TenantStatus, TicketStatus } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';
import type { TenantContext } from '../tenants/tenant-context.service';
import type { TenantOutboundMessagingService } from '../tenants/tenant-outbound-messaging.service';
import type { TenantOutboundMessagingGate } from '../tenants/tenant-messaging-availability';
import { TENANT_CAPABILITY } from '../tenants/tenant-capability.catalog';
import {
  TENANT_ASSIGNABLE_PERMISSION_SLUGS,
  TENANT_MESSAGING_SEND_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_WORKSPACE_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import {
  ConversationBulkRepository,
  type BulkItemPage,
  type BulkJobDetail,
  type BulkJobPage,
} from '../../repositories/conversation-bulk.repository';
import {
  infrastructureBulkScope,
  tenantBulkScope,
  verifiedTenantBulkScope,
} from '../../repositories/bulk-scope';
import {
  verifiedTenantTicketScope,
} from '../../repositories/ticket-scope';
import { TicketRepository } from '../../repositories/ticket.repository';
import { TicketService } from '../tickets/ticket.service';
import type { RealtimeNotifier } from '../realtime/realtime-notifier.service';
import type { BulkActionQueue } from './bulk-action-queue.service';
import { BulkActionSchema, type BulkAction } from './bulk-action.schema';
import { AppError } from '../../utils/app-error';
import { createStructuredLogger } from '../../utils/structured-logger';
import { normalizedRecipientIdentity } from '../campaigns/campaign-eligibility.service';

const log = createStructuredLogger('tenant-bulk');
export const TENANT_BULK_OPERATIONS = ['send_message', 'close_tickets'] as const;
export const TENANT_BULK_LEASE_MS = 5 * 60_000;
export const TENANT_BULK_MAX_ATTEMPTS = 5;

type ExecutableAction = Extract<BulkAction, { action: 'send_message' | 'close_tickets' }>;

interface LoadedAuthority {
  membershipId: string;
  tenantSlug: string;
  permissions: string[];
  roles: Array<{ id: string; name: string; slug: string }>;
  branding: { primaryColor: string; secondaryColor: string };
}

/**
 * Tenant-aware bulk actions (Phase 2.7F).
 *
 * Creation is authorized by the HTTP boundary (TenantContext + domain
 * permission + capability) and persisted with an explicit owner. Execution
 * never trusts the job snapshot: every item re-reads the actor, membership,
 * tenant, permissions, capability and resource ownership before an effect, and
 * only then delegates to the domain service that owns the effect
 * (TenantOutboundMessagingService for sends, TicketService for ticket closes).
 *
 * Bot operations are not executable for tenants: they are rejected at creation
 * and blocked at execution until Phase 2.8 provides a verifiable AI context.
 */
export class TenantBulkActionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: BulkActionQueue,
    private readonly outbound: {
      service: Pick<TenantOutboundMessagingService, 'send'>;
      gate: Pick<TenantOutboundMessagingGate, 'assertEnabled'>;
    },
    private readonly capabilities: Pick<TenantCapabilityService, 'assertEnabled' | 'resolveSnapshot'>,
    private readonly realtimeNotifier?: RealtimeNotifier,
    private readonly options: { leaseMs?: number; maxAttempts?: number } = {},
  ) {}

  private repository(
    context: Extract<TenantContext, { kind: 'tenant' }>,
    access: 'read' | 'execute',
  ): ConversationBulkRepository {
    return new ConversationBulkRepository(this.prisma, tenantBulkScope(context, access));
  }

  async enqueue(
    context: TenantContext,
    requestKey: string,
    payload: unknown,
  ): Promise<{ job_id: string; total: number }> {
    const tenant = this.assertTenantContext(context);
    const action = BulkActionSchema.parse(payload);
    this.assertExecutableOperation(action.action);
    await this.assertOperationAuthorized(tenant, action.action);
    return this.queue.enqueue(tenant.userId, requestKey, action, {
      kind: 'tenant',
      tenantId: tenant.tenantId,
      membershipId: tenant.membershipId,
    });
  }

  async list(
    context: TenantContext,
    options: { limit: number; cursor?: string },
  ): Promise<BulkJobPage> {
    const tenant = this.assertTenantContext(context);
    return this.repository(tenant, 'read').listJobs(tenant.userId, options);
  }

  async get(context: TenantContext, jobId: string): Promise<BulkJobDetail> {
    const tenant = this.assertTenantContext(context);
    const job = await this.repository(tenant, 'read').getJob(tenant.userId, jobId);
    if (!job) throw AppError.notFound('Trabajo no encontrado');
    return job;
  }

  async items(
    context: TenantContext,
    jobId: string,
    options: { limit: number; cursor?: string },
  ): Promise<BulkItemPage> {
    const tenant = this.assertTenantContext(context);
    const page = await this.repository(tenant, 'read').listItems(tenant.userId, jobId, options);
    if (!page) throw AppError.notFound('Trabajo no encontrado');
    return page;
  }

  /** Processes one bounded chunk of tenant-owned items. */
  async tick(limit = 5): Promise<number> {
    const infrastructure = new ConversationBulkRepository(
      this.prisma,
      infrastructureBulkScope('bulk.claim'),
    );
    await infrastructure.expireLeases(this.options.leaseMs ?? TENANT_BULK_LEASE_MS);
    const claimed = await infrastructure.claimTenantItems(limit);
    for (const claim of claimed) {
      try {
        await this.executeClaim(claim.id, claim.attemptToken);
      } catch (error: unknown) {
        log('error', 'bulk.tenant_item_failed', claim.id, {
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
    return claimed.length;
  }

  private async executeClaim(itemId: string, attemptToken: string): Promise<void> {
    // Identity lookup before the tenant is known: it reads only the owner of
    // the claimed item, never payload or resources.
    const identity = await this.prisma.conversationBulkItem.findUnique({
      where: { id: itemId },
      select: { job: { select: { tenantId: true } } },
    });
    const tenantId = identity?.job.tenantId;
    if (!tenantId) {
      // A historical row can never be claimed by the tenant consumer.
      return;
    }
    const repository = new ConversationBulkRepository(
      this.prisma,
      verifiedTenantBulkScope(tenantId, 'bulk.execute', 'execute'),
    );
    const item = await repository.loadOwnedItem(itemId);
    if (!item || item.status !== 'running' || !item.attemptToken) return;
    if (item.attemptToken !== attemptToken) return;

    const job = item.job;
    if (job.tenantId !== tenantId || !job.membershipId) {
      await repository.finishItem({
        itemId,
        attemptToken,
        status: 'blocked',
        error: 'Propietario del trabajo no vigente',
      });
      return;
    }

    const authority = await this.loadAuthority(tenantId, job.actorId, job.membershipId);
    const parsed = BulkActionSchema.safeParse(job.payload);
    if (!parsed.success) {
      await repository.finishItem({
        itemId,
        attemptToken,
        status: 'blocked',
        error: 'Operación no válida',
      });
      return;
    }
    const action = parsed.data;
    if (!this.isExecutableOperation(action)) {
      await repository.finishItem({
        itemId,
        attemptToken,
        status: 'blocked',
        error: 'Operación bloqueada en este checkpoint',
      });
      return;
    }
    if (!authority) {
      await repository.finishItem({
        itemId,
        attemptToken,
        status: 'blocked',
        error: 'Autorización no vigente',
      });
      return;
    }

    const conversation = await this.prisma.conversation.findFirst({
      where: { id: item.conversationId, tenantId },
      select: { id: true, citizen: { select: { phone: true } } },
    });
    if (!conversation) {
      await repository.finishItem({
        itemId,
        attemptToken,
        status: 'blocked',
        error: 'Recurso no disponible',
      });
      return;
    }

    try {
      if (action.action === 'send_message') {
        await this.assertSendAuthorized(tenantId, authority);
        // A mass selection of existing conversations must not bypass a
        // registered commercial opt-out. The exclusion is tenant-scoped and
        // the destination is the same phone the outbound service will use.
        const phone = conversation.citizen.phone;
        if (
          phone &&
          (await this.prisma.campaignExclusion.findFirst({
            where: {
              tenantId,
              channel: 'whatsapp',
              recipientIdentity: normalizedRecipientIdentity(phone),
            },
            select: { id: true },
          }))
        ) {
          await repository.finishItem({
            itemId,
            attemptToken,
            status: 'blocked',
            error: 'Exclusión comercial vigente',
          });
          return;
        }
        const context = await this.buildWorkerContext(tenantId, job.actorId, authority);
        const result = await this.outbound.service.send({
          context,
          conversationId: item.conversationId,
          body: action.message,
          idempotencyKey: `bulk-${item.id}`,
        });
        await repository.finishItem({
          itemId,
          attemptToken,
          status: 'succeeded',
          result: { messageId: result.messageId, outboxEventId: result.outboxEventId },
        });
        return;
      }
      await this.assertCloseTicketsAuthorized(tenantId, authority);
      const scope = verifiedTenantTicketScope(tenantId, 'bulk.close_tickets', 'write');
      const tickets = new TicketService(
        new TicketRepository(this.prisma, scope),
        scope,
        this.realtimeNotifier,
        this.prisma,
      );
      // A recorded intent is the identity of the original effect. Recovery must
      // never resolve `getActiveTicketByConversation` again: a new ticket in the
      // same conversation would be a different target.
      const intent = readCloseTicketsIntent(item.result);
      if (intent) {
        const target = await tickets.getTicketById(intent.ticketId);
        if (!target) {
          await repository.finishItem({
            itemId,
            attemptToken,
            status: 'uncertain',
            error: 'Ticket objetivo no visible; no se repite el efecto',
          });
          return;
        }
        if (String(target.status) === TicketStatus.CLOSED) {
          await repository.finishItem({
            itemId,
            attemptToken,
            status: 'succeeded',
            result: { closed: true, ticketId: target.id, recovered: true },
          });
          return;
        }
        const closed = await tickets.closeTicket(target.id, { reason: 'bulk_action' });
        await repository.finishItem({
          itemId,
          attemptToken,
          status: 'succeeded',
          result: { closed: true, ticketId: closed.id, recovered: true },
        });
        return;
      }
      const active = await tickets.getActiveTicketByConversation(item.conversationId);
      if (!active) {
        await repository.finishItem({
          itemId,
          attemptToken,
          status: 'succeeded',
          result: { closed: false, reason: 'no_active_ticket' },
        });
        return;
      }
      // Persist the exact target before the effect. If this write loses the
      // lease, the effect is not produced.
      const recorded = await repository.recordItemIntent({
        itemId,
        attemptToken,
        intent: { operation: 'close_tickets', ticketId: active.id },
      });
      if (!recorded) return;
      const closed = await tickets.closeTicket(active.id, { reason: 'bulk_action' });
      await repository.finishItem({
        itemId,
        attemptToken,
        status: 'succeeded',
        result: { closed: true, ticketId: closed.id },
      });
    } catch (error: unknown) {
      if (this.isDeferral(error)) {
        const attempts = item.attempts;
        if (attempts >= (this.options.maxAttempts ?? TENANT_BULK_MAX_ATTEMPTS)) {
          await repository.finishItem({
            itemId,
            attemptToken,
            status: 'deferred',
            error: 'Capacidad no disponible; reintentar más tarde',
          });
          return;
        }
        await repository.deferItem({
          itemId,
          attemptToken,
          error: 'Diferido por admisión o límite de tasa',
        });
        return;
      }
      if (error instanceof AppError && (error.statusCode === 401 || error.statusCode === 403)) {
        await repository.finishItem({
          itemId,
          attemptToken,
          status: 'blocked',
          error: error.message,
        });
        return;
      }
      if (error instanceof AppError && error.statusCode < 500) {
        await repository.finishItem({
          itemId,
          attemptToken,
          status: 'failed',
          error: error.message,
        });
        return;
      }
      await repository.finishItem({
        itemId,
        attemptToken,
        status: 'uncertain',
        error: 'No se pudo confirmar el resultado; revisar antes de repetir',
      });
    }
  }

  private assertTenantContext(
    context: TenantContext,
  ): Extract<TenantContext, { kind: 'tenant' }> {
    if (context.kind !== 'tenant') {
      throw new AppError('Active workspace context required', 403, 'TENANT_CONTEXT_REQUIRED');
    }
    if (context.membershipStatus !== 'active' || context.tenantStatus !== 'active') {
      throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
    }
    return context;
  }

  private assertExecutableOperation(action: string): asserts action is ExecutableAction['action'] {
    if (!(TENANT_BULK_OPERATIONS as readonly string[]).includes(action)) {
      throw new AppError('Bulk operation not available', 409, 'BULK_OPERATION_BLOCKED', {
        operation: action,
        blockedUntil: 'phase-2.8',
      });
    }
  }

  private isExecutableOperation(action: BulkAction): action is ExecutableAction {
    return action.action === 'send_message' || action.action === 'close_tickets';
  }

  private async assertOperationAuthorized(
    context: Extract<TenantContext, { kind: 'tenant' }>,
    action: ExecutableAction['action'],
  ): Promise<void> {
    if (action === 'send_message') {
      if (!context.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)) {
        throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
      }
      await this.capabilities.assertEnabled(context.tenantId, TENANT_CAPABILITY.messagingOutbound);
      this.outbound.gate.assertEnabled();
      return;
    }
    if (!context.permissions.includes(TENANT_TICKETS_MANAGE_PERMISSION_SLUG)) {
      throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
    }
    await this.capabilities.assertEnabled(context.tenantId, TENANT_CAPABILITY.tickets);
  }

  private async assertSendAuthorized(
    tenantId: string,
    authority: LoadedAuthority,
  ): Promise<void> {
    if (!authority.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)) {
      throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
    }
    await this.capabilities.assertEnabled(tenantId, TENANT_CAPABILITY.messagingOutbound);
    this.outbound.gate.assertEnabled();
  }

  private async assertCloseTicketsAuthorized(
    tenantId: string,
    authority: LoadedAuthority,
  ): Promise<void> {
    if (!authority.permissions.includes(TENANT_TICKETS_MANAGE_PERMISSION_SLUG)) {
      throw new AppError('Workspace access denied', 403, 'TENANT_ACCESS_DENIED');
    }
    await this.capabilities.assertEnabled(tenantId, TENANT_CAPABILITY.tickets);
  }

  /**
   * Re-reads the persisted authority. A durable job context, a brand or a JWT
   * claim is never enough: the actor must still be an active user with an active
   * membership in an active tenant.
   */
  private async loadAuthority(
    tenantId: string,
    actorId: string,
    membershipId: string,
  ): Promise<LoadedAuthority | null> {
    const membership = await this.prisma.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId, userId: actorId } },
      select: {
        id: true,
        status: true,
        user: { select: { isActive: true } },
        tenant: {
          select: {
            id: true,
            slug: true,
            status: true,
            branding: { select: { primaryColor: true, secondaryColor: true } },
          },
        },
        tenantRoles: {
          select: {
            tenantRole: {
              select: {
                id: true,
                name: true,
                slug: true,
                permissions: {
                  where: { permission: { isActive: true } },
                  select: { permission: { select: { slug: true } } },
                },
              },
            },
          },
        },
      },
    });
    if (!membership || membership.id !== membershipId) return null;
    if (!membership.user.isActive) return null;
    if (membership.status !== TenantMembershipStatus.active) return null;
    if (membership.tenant.status !== TenantStatus.active) return null;
    const roles = membership.tenantRoles
      .map(({ tenantRole }) => ({
        id: tenantRole.id,
        name: tenantRole.name,
        slug: tenantRole.slug,
      }))
      .sort((left, right) => left.slug.localeCompare(right.slug));
    const permissions = Array.from(
      new Set(
        membership.tenantRoles.flatMap(({ tenantRole }) =>
          tenantRole.permissions
            .map(({ permission }) => permission.slug)
            .filter((slug) => TENANT_ASSIGNABLE_PERMISSION_SLUGS.includes(slug)),
        ),
      ),
    ).sort();
    if (!permissions.includes(TENANT_WORKSPACE_PERMISSION_SLUG)) return null;
    return {
      membershipId: membership.id,
      tenantSlug: membership.tenant.slug,
      permissions,
      roles,
      branding: {
        primaryColor: membership.tenant.branding?.primaryColor ?? '#0F172A',
        secondaryColor: membership.tenant.branding?.secondaryColor ?? '#FFFFFF',
      },
    };
  }

  /**
   * Worker-verified context built from persisted authority, not from a JWT.
   * It carries the same fields as a request context so the outbound service can
   * apply its own checks; it is never accepted from client input.
   */
  private async buildWorkerContext(
    tenantId: string,
    actorId: string,
    authority: LoadedAuthority,
  ): Promise<Extract<TenantContext, { kind: 'tenant' }>> {
    return {
      kind: 'tenant',
      requestId: `bulk:${actorId}`,
      actorType: 'user',
      userId: actorId,
      membershipId: authority.membershipId,
      membershipStatus: 'active',
      tenantId,
      tenantSlug: authority.tenantSlug,
      roles: authority.roles,
      permissions: authority.permissions,
      operationalModulesEnabled: false,
      tenantStatus: 'active',
      capabilities: await this.capabilities.resolveSnapshot(tenantId),
      branding: authority.branding,
    };
  }

  private isDeferral(error: unknown): boolean {
    return (
      error instanceof AppError &&
      (error.statusCode === 429 || error.code === 'OUTBOX_QUEUE_SATURATED')
    );
  }
}

/**
 * Reads the persisted intent of a previous attempt. Only an exact, closed
 * shape is accepted: anything else is treated as "no intent" and the item is
 * never replayed against a dynamically resolved target.
 */
function readCloseTicketsIntent(result: unknown): { ticketId: string } | null {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  const intent = (result as Record<string, unknown>).intent;
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return null;
  const record = intent as Record<string, unknown>;
  if (record.operation !== 'close_tickets') return null;
  if (typeof record.ticketId !== 'string' || record.ticketId.length === 0) return null;
  return { ticketId: record.ticketId };
}
