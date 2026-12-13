/**
 * Phase 2.7E §26 — bounded early reactivation of parked Inbox events.
 *
 * An invalidation only says a capability/tenant/line/membership MAY have
 * changed. Before making a parked event eligible again this service:
 *   1. selects a small bounded batch owned by the affected scope,
 *   2. re-reads the persisted owner, line, tenant status and capability through
 *      the same execution boundary used by every transport,
 *   3. only shortens `parked_until` for events whose decision is now allowed,
 *   4. keeps the row `pending`, unlocked, with its payload, owner, line and
 *      park_count untouched.
 *
 * It never enqueues new work, never creates contacts/messages/tickets and never
 * resets rate-limit budgets or semaphores. Jitter prevents a reactivation
 * stampede; the normal claim batch and admission limits bound the work.
 */
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';
import { resolveInboundExecution } from '../ingress/inbound-execution-boundary';
import type { AuthorizationInvalidationMessage } from './authorization-invalidation.contracts';
import type { ParkedReactivationTarget } from './authorization-invalidation.handlers';

export class InboxParkedReactivationService implements ParkedReactivationTarget {
  constructor(
    private readonly prisma: PrismaService,
    private readonly capabilities?: TenantCapabilityService,
    private readonly options: { batchSize?: number; jitterSeconds?: number } = {},
  ) {}

  async reactivateForInvalidation(
    message: AuthorizationInvalidationMessage,
  ): Promise<number> {
    // Without an authoritative capability resolver the event cannot be proven
    // eligible; leave it parked.
    if (!this.capabilities) return 0;

    const scope = this.scopeFor(message);
    if (!scope) return 0;

    const candidates = await this.prisma.inboxEvent.findMany({
      where: {
        status: 'pending',
        lockedAt: null,
        parkedUntil: { gt: new Date() },
        ...scope,
      },
      orderBy: { createdAt: 'asc' },
      take: this.options.batchSize ?? 50,
      select: {
        id: true,
        tenantId: true,
        communicationLineId: true,
        wamid: true,
        correlationId: true,
        idempotencyKey: true,
        createdAt: true,
      },
    });

    let reactivated = 0;
    for (const event of candidates) {
      const decision = await resolveInboundExecution(this.prisma, this.capabilities, event);
      if (!decision.allowed) continue;
      const jitterSeconds = Math.random() * (this.options.jitterSeconds ?? 5);
      const updated = await this.prisma.$executeRaw(Prisma.sql`
        UPDATE inbox_events
        SET parked_until = clock_timestamp() + make_interval(secs => ${jitterSeconds})
        WHERE id = ${event.id}::uuid
          AND status = 'pending'
          AND locked_at IS NULL
          AND parked_until > clock_timestamp()
      `);
      if (updated === 1) reactivated += 1;
    }
    return reactivated;
  }

  private scopeFor(
    message: AuthorizationInvalidationMessage,
  ): { tenantId?: string; communicationLineId?: string } | null {
    switch (message.subject) {
      case 'tenant':
        return { tenantId: message.subjectId };
      case 'line':
        return { communicationLineId: message.subjectId };
      case 'capability':
      case 'membership':
        return message.tenantId ? { tenantId: message.tenantId } : null;
      default:
        return null;
    }
  }
}
