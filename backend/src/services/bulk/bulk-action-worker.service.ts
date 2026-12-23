import { MessageType } from '@prisma/client';
import { runAsSystem, runWithTenant } from '../../database/tenant-context';
import { PrismaService } from '../prisma.service';
import { ConversationsService } from '../conversations.service';
import { MessageService } from '../message.service';
import { TicketService } from '../tickets/ticket.service';
import { AuthorizationService } from '../authorization.service';
import { AppError } from '../../utils/app-error';
import { assertAdmissionOpen } from '../../utils/process-lifecycle';
import { createStructuredLogger } from '../../utils/structured-logger';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { BulkActionSchema, BULK_PERMISSIONS, type BulkAction } from './bulk-action.schema';

const log = createStructuredLogger('bulk-worker');
export const BULK_CHUNK_SIZE = 10;
export const BULK_CRON_CHUNK_SIZE = 100;
export const BULK_INTERVAL_MS = 1000; // cooldown mínimo entre lotes (sin cambios)
export const BULK_POLL_INTERVAL_MS = 5000; // intervalo de polling en reposo (W4.3-R3)

/** No automatic replay of uncertain side effects after process loss. MessageService
 * also receives a stable per-item idempotency key and dispatches via its existing outbox. */
export class BulkActionWorker {
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private inFlight?: Promise<unknown>;
  constructor(
    private readonly prisma: PrismaService,
    private readonly conversations: Pick<ConversationsService, 'transfer'>,
    private readonly messages: Pick<MessageService, 'sendMessage'>,
    private readonly tickets: Pick<TicketService, 'getActiveTicketByConversation' | 'closeTicket'>,
  ) {}

  async execute(
    payload: BulkAction,
    conversationId: string,
    actorId: string,
    itemId: string,
  ): Promise<void> {
    switch (payload.action) {
      case 'send_message':
        if (!(await this.tickets.getActiveTicketByConversation(conversationId))) {
          throw AppError.conflict('Conversación inactiva; no se envió el mensaje');
        }
        await this.messages.sendMessage({
          conversationId,
          senderId: actorId,
          body: payload.message,
          messageType: MessageType.text,
          idempotencyKey: `bulk-${itemId}`,
        });
        break;
      case 'activate_bot':
        await this.conversations.transfer(conversationId, { type: 'ai' }, { performedBy: actorId });
        break;
      case 'deactivate_bot':
        await this.conversations.transfer(conversationId, payload.target, { performedBy: actorId });
        break;
      case 'close_tickets': {
        const ticket = await this.tickets.getActiveTicketByConversation(conversationId);
        if (ticket) await this.tickets.closeTicket(ticket.id, { reason: 'user_request' });
        break;
      }
    }
  }

  async tick(chunkSize = BULK_CHUNK_SIZE, jobId?: string): Promise<number> {
    const claimed = await runAsSystem(
      () =>
        this.prisma.$transaction(async (tx) => {
          // Serialize claims across worker replicas. Never hold this lock during domain actions.
          const [lock] = await tx.$queryRaw<
            { acquired: boolean }[]
          >`SELECT pg_try_advisory_xact_lock(74623981) AS acquired`;
          if (!lock?.acquired) return [];
          await tx.conversationBulkItem.updateMany({
            where: { status: 'running', claimedAt: { lt: new Date(Date.now() - 5 * 60_000) } },
            data: {
              status: 'uncertain',
              error: 'Ejecución interrumpida: verificar el resultado antes de repetir',
              claimToken: null,
            },
          });
          if (await tx.conversationBulkItem.count({ where: { status: 'running' } })) return [];
          // A global cooldown also bounds throughput when several worker replicas poll.
          const latest = await tx.conversationBulkItem.findFirst({
            where: { claimedAt: { not: null } },
            orderBy: { claimedAt: 'desc' },
          });
          if (latest?.claimedAt && Date.now() - latest.claimedAt.getTime() < BULK_INTERVAL_MS)
            return [];
          const items = await tx.conversationBulkItem.findMany({
            where: { status: 'pending', ...(jobId ? { jobId } : {}) },
            orderBy: [{ job: { createdAt: 'asc' } }, { id: 'asc' }],
            take: chunkSize,
            include: { job: true },
          });
          const claimedItems = [];
          for (const item of items) {
            const token = randomUUID();
            const rows = await tx.$queryRaw<Array<{ attemptNumber: number }>>(Prisma.sql`
              UPDATE conversation_bulk_items
              SET status = 'running',
                  "claimedAt" = clock_timestamp(),
                  claim_token = ${token},
                  attempt_number = COALESCE(attempt_number, 0) + 1
              WHERE id = ${item.id}::uuid
                AND status = 'pending'
              RETURNING attempt_number AS "attemptNumber"
            `);
            if (rows.length !== 1) continue;
            claimedItems.push({
              ...item,
              claimToken: token,
              attemptNumber: rows[0].attemptNumber,
            });
          }
          return claimedItems;
        }),
      'bulk-actions:claim-next-batch',
    );
    for (const item of claimed) {
      await runWithTenant(item.tenantId, async () => {
        const tenant =
          typeof this.prisma.tenant?.findUnique === 'function'
            ? await this.prisma.tenant.findUnique({
                where: { id: item.tenantId },
                select: { status: true },
              })
            : null;
        if (tenant?.status === 'suspended') {
          if (typeof this.prisma.conversationBulkItem?.updateMany === 'function') {
            await this.prisma.conversationBulkItem.updateMany({
              where: { id: item.id, status: 'running', claimToken: item.claimToken ?? undefined },
              data: { status: 'pending', claimToken: null, claimedAt: null },
            });
          }
          return;
        }
        // Refresh the entire batch lease while progressing through slow domain services.
        await this.prisma.conversationBulkItem.updateMany({
          where: { id: { in: claimed.map((entry) => entry.id) }, status: 'running' },
          data: { claimedAt: new Date() },
        });
        const current = await this.prisma.conversationBulkItem.findUnique({
          where: { id: item.id },
        });
        if (current?.status !== 'running' || current?.claimToken !== (item.claimToken ?? null)) return;
        try {
          const permissions = await new AuthorizationService(this.prisma).getUserPermissionSlugs(
            item.job.actorId,
          );
          if (!BULK_PERMISSIONS.every((permission) => permissions.includes(permission)))
            throw AppError.forbidden('Permisos revocados');
          await this.execute(
            BulkActionSchema.parse(item.job.payload),
            item.conversationId,
            item.job.actorId,
            item.id,
          );
          await this.prisma.conversationBulkItem.updateMany({
            where: { id: item.id, status: 'running', claimToken: item.claimToken ?? undefined },
            data: { status: 'succeeded', error: null },
          });
        } catch (error) {
          await this.prisma.conversationBulkItem.updateMany({
            where: { id: item.id, status: 'running', claimToken: item.claimToken ?? undefined },
            data: {
              status: error instanceof AppError && error.statusCode < 500 ? 'failed' : 'uncertain',
              error:
                error instanceof AppError
                  ? error.message
                  : 'No se pudo confirmar el resultado; revisar antes de repetir',
            },
          });
        }
      });
    }
    return claimed.length;
  }

  async processJobById(jobId: string): Promise<'processed' | 'noop' | 'not_found'> {
    assertAdmissionOpen();
    const job = await runAsSystem(
      () =>
        this.prisma.conversationBulkJob.findUnique({
          where: { id: jobId },
          select: { id: true, tenantId: true },
        }),
      'bulk:load-job',
    );
    if (!job) return 'not_found';

    return runWithTenant(job.tenantId, async () => {
      const claimed = await this.tick(BULK_CRON_CHUNK_SIZE, jobId);
      return claimed > 0 ? 'processed' : 'noop';
    });
  }

  start(): void {
    const run = (): void => {
      if (this.stopped) return;
      this.inFlight = this.tick()
        .catch((error: unknown) => {
          log('error', 'bulk.tick_failed', undefined, {
            errorType: error instanceof Error ? error.name : 'UnknownError',
          });
        })
        .finally(() => {
          if (!this.stopped) this.timer = setTimeout(run, BULK_POLL_INTERVAL_MS);
        });
    };
    run();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.inFlight;
  }
}
