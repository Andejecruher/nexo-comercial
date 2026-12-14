/**
 * InboxProcessorService — consumidor de eventos inbound (mensajes WhatsApp).
 *
 * Request-driven: `enqueue` persiste el inbox_event (hecho en webhook.routes) y
 * despacha vía Cloud Tasks si el backend es `cloud_tasks`. La clase reclama el
 * evento por id (`processEventById`, usado por las rutas HTTP del worker) y en
 * modo `polling` local reclama lotes directo de `inbox_events` (sin colas
 * Redis). No hay dedupe ni re-enqueue en Redis: la deduplicación de webhook por
 * wamid ya vive en la tabla y el retry lo orquesta el reconciler.
 */
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { env } from '../../config/env.config';
import { QUEUE_CONFIG } from '../../config/messaging.constants';
import { AppError } from '../../utils/app-error';
import { startExclusiveInterval } from '../../utils/exclusive-interval';
import { prismaLogFields } from '../../utils/prisma-errors';
import { isNonRetryableError, persistenceErrorReason } from '../../utils/retry-policy';
import { createStructuredLogger } from '../../utils/structured-logger';
import { ParsedWebhookMessage } from '../../utils/wa-message-parser';
import { ConversationLeaseLock } from '../fsm-lock.service';
import { AiRuntimeFactory } from '../orchestrator/ai-runtime.factory';
import { MessageOrchestratorService } from '../orchestrator/message-orchestrator.service';
import { PrismaService } from '../prisma.service';
import { AIStreamPubSubPublisher } from '../realtime/ai-stream-pubsub.service';
import { RealtimeNotifier } from '../realtime/realtime-notifier.service';
import {
  BackgroundTaskDispatcher,
  BackgroundTaskResult,
} from '../tasks/cloud-tasks-dispatcher.service';
import { WhatsAppProvider } from '../whatsapp/whatsapp.provider';
import { OutboxProcessorService } from './outbox-processor.service';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';
import {
  parkReasonCode,
  resolveInboundExecution,
  INBOUND_PARK_REASONS,
  type InboundParkReason,
} from '../ingress/inbound-execution-boundary';
import { inboxBatchKey, parseInboxBatchKey } from './inbox-batch-key';

const BATCH_WINDOW_LEASE_MS = 5 * 60_000;

const log = createStructuredLogger('InboxProcessor');
const QUEUE_LEASE_MS = 5 * 60_000;

interface InboxWorkItem {
  inboxEventId: string;
  parsedMessage: ParsedWebhookMessage;
  retryCount: number;
  correlationId: string;
  lockToken?: string;
}

type InboxClaimRow = {
  id: string;
  payload: Prisma.JsonValue;
  retryCount: number;
  idempotencyKey: string | null;
  lockedBy: string | null;
};

export class InboxProcessorService {
  private readonly aiStreamPublisher: AIStreamPubSubPublisher;
  private readonly aiRuntimeFactory: AiRuntimeFactory;
  private readonly pollIntervalMs: number;
  private readonly tenantCapabilities?: TenantCapabilityService;
  private readonly resumeIngestion?: (
    message: ParsedWebhookMessage,
    correlationId: string,
  ) => Promise<unknown>;
  private isRunning = false;
  private processIntervalHandle: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly prisma: PrismaService,
    whatsappProvider: WhatsAppProvider,
    outboxProcessor: OutboxProcessorService,
    realtimeNotifier?: RealtimeNotifier,
    private readonly taskDispatcher?: BackgroundTaskDispatcher,
    aiStreamPublisher?: AIStreamPubSubPublisher,
    fsmLock?: ConversationLeaseLock,
    options: {
      pollIntervalMs?: number;
      tenantCapabilities?: TenantCapabilityService;
      resumeIngestion?: (message: ParsedWebhookMessage, correlationId: string) => Promise<unknown>;
    } = {},
  ) {
    this.pollIntervalMs = options.pollIntervalMs ?? env.INBOX_POLL_INTERVAL_MS;
    this.tenantCapabilities = options.tenantCapabilities;
    this.resumeIngestion = options.resumeIngestion;
    this.aiStreamPublisher =
      aiStreamPublisher ??
      new AIStreamPubSubPublisher(undefined, { enabled: env.REALTIME_DURABLE_ENABLED });
    this.aiRuntimeFactory = new AiRuntimeFactory({
      prisma,
      fsmLock: fsmLock ?? new ConversationLeaseLock(prisma),
      whatsappProvider,
      outboxProcessor,
      aiStreamPublisher: this.aiStreamPublisher,
      realtimeNotifier,
    });
  }

  async enqueue(_parsedMessage: ParsedWebhookMessage, inboxEventId: string): Promise<void> {
    if (env.BATCHING_WINDOW_MS > 0 && (await this.enqueueBatchEvent(inboxEventId))) return;
    await this.taskDispatcher?.dispatchInboxEvent(inboxEventId);
  }

  private async enqueueBatchEvent(inboxEventId: string): Promise<boolean> {
    const window = await this.upsertBatchWindow(inboxEventId);
    if (window) {
      await this.taskDispatcher?.dispatchBatchEvent(
        window.key,
        window.batch_generation,
        window.batch_ready_at ? this.batchScheduleTime(window.batch_ready_at) : undefined,
      );
    }
    return window !== undefined;
  }

  async processEventById(inboxEventId: string): Promise<BackgroundTaskResult> {
    const event = await this.prisma.inboxEvent.findUnique({ where: { id: inboxEventId } });
    if (!event) return 'not_found';
    if (['processed', 'dead_lettered'].includes(event.status)) return 'noop';
    if (event.batchKey && event.batchGeneration) {
      await this.taskDispatcher?.dispatchBatchEvent(event.batchKey, event.batchGeneration);
      return 'noop';
    }
    if (
      event.status === 'processing' &&
      event.lockedAt &&
      event.lockedAt.getTime() > Date.now() - QUEUE_LEASE_MS
    ) {
      throw new Error('Inbox event is still being processed');
    }

    // Bounded parking backoff: a task redelivery for an event that was parked
    // moments ago must not re-run the whole authorization attempt. The poller
    // applies the same rule with the database clock; this is a cheap damper.
    if (
      event.status === 'pending' &&
      event.parkedUntil &&
      event.parkedUntil.getTime() > Date.now()
    ) {
      return 'noop';
    }

    const parsedMessage = event.payload as unknown as ParsedWebhookMessage;
    if (!isParsedWebhookMessage(parsedMessage)) {
      await this.prisma.inboxEvent.updateMany({
        where: { id: inboxEventId, status: { in: ['pending', 'failed', 'processing'] } },
        data: {
          status: 'dead_lettered',
          lastError: 'Invalid persisted inbox payload',
          lockedAt: null,
          lockedBy: null,
        },
      });
      return 'processed';
    }

    // One execution boundary for every transport: Cloud Tasks, polling,
    // batching and lease recovery decide from the same persisted ownership.
    const decision = await resolveInboundExecution(this.prisma, this.tenantCapabilities, event);
    if (!decision.allowed) {
      await this.parkEvent(event.id, decision.reason);
      return 'noop';
    }

    // En modo batching positivo redirigimos al agregador por conversación en lugar de procesar un turno único.
    if (env.BATCHING_WINDOW_MS > 0 && (await this.enqueueBatchEvent(inboxEventId))) {
      return 'processed';
    }

    const claimed = await this.claimInboxEvent(inboxEventId, event.retryCount);
    if (!claimed) return 'noop';

    await this.processItem(
      {
        inboxEventId,
        parsedMessage,
        retryCount: event.retryCount,
        correlationId: event.correlationId ?? event.idempotencyKey ?? inboxEventId,
        lockToken: `worker-${process.pid}`,
      },
      true,
    );
    return 'processed';
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    this.processIntervalHandle = startExclusiveInterval(
      () => this.processNextBatch(),
      this.pollIntervalMs,
      (err: unknown) => {
        log('error', 'inbox.batch_failed', undefined, prismaLogFields(err));
      },
    );
    log('debug', 'inbox.worker_started');
  }

  stop(): void {
    if (this.processIntervalHandle) {
      clearInterval(this.processIntervalHandle);
      this.processIntervalHandle = undefined;
    }
    this.isRunning = false;
    log('debug', 'inbox.worker_stopped');
  }

  private async processNextBatch(): Promise<void> {
    await this.recoverBatchWindows();
    if (env.BATCHING_WINDOW_MS > 0) {
      const unbatched = await this.prisma.inboxEvent.findMany({
        where: {
          batchKey: null,
          OR: [
            {
              status: 'pending',
              OR: [{ parkedUntil: null }, { parkedUntil: { lte: new Date() } }],
            },
            { status: 'processing', lockedAt: { lte: new Date(Date.now() - QUEUE_LEASE_MS) } },
            {
              status: 'failed',
              retryCount: { lte: QUEUE_CONFIG.MAX_RETRIES },
              lastErrorAt: { lte: new Date(Date.now() - 60_000) },
            },
          ],
        },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: QUEUE_CONFIG.INBOX_BATCH_SIZE,
      });
      for (const event of unbatched) {
        try {
          await this.processEventById(event.id);
        } catch (error) {
          log('error', 'inbox.batch_admission_failed', event.id, prismaLogFields(error));
        }
      }
      return;
    }
    const items = await this.claimDbBatch();
    for (const item of items) {
      // Aislamiento por ítem: un fallo (incluso uno al persistir el estado de
      // error) nunca debe abortar el resto del lote ya reclamado.
      try {
        await this.processItem(item);
      } catch (err: unknown) {
        log('error', 'inbox.batch_item_failed', item.correlationId, {
          inboxEventId: item.inboxEventId,
          ...prismaLogFields(err),
        });
      }
    }
  }

  private async processItem(item: InboxWorkItem, propagateFailure = false): Promise<void> {
    const { parsedMessage, inboxEventId } = item;
    const correlationId = item.correlationId;

    try {
      // Re-read persisted ownership. The message payload is never an input to
      // the owner decision, and every transport runs this same boundary.
      const event = await this.prisma.inboxEvent.findUnique({ where: { id: inboxEventId } });
      if (!event) return;
      const decision = await resolveInboundExecution(this.prisma, this.tenantCapabilities, event);
      if (!decision.allowed) {
        await this.parkEvent(inboxEventId, decision.reason, item.lockToken);
        return;
      }

      // Controlled recovery: a parked event was persisted before its
      // commercial state existed. Re-running the idempotent ingestion (same
      // wamid) recreates it with the persisted owner, never a historical
      // fallback, and never duplicates the message.
      if (event.tenantId && !event.ingestedAt && this.resumeIngestion) {
        await this.resumeIngestion(
          parsedMessage,
          event.correlationId ?? event.idempotencyKey ?? inboxEventId,
        );
      }

      const orchestrator = await this.buildOrchestrator(correlationId);
      await orchestrator.handleInboundMessage(
        event.phone,
        parsedMessage.message,
        parsedMessage.profileName,
        decision.lineExternalIdentifier ?? parsedMessage.phoneNumberId,
      );

      await this.prisma.inboxEvent.updateMany({
        where: { id: inboxEventId, status: 'processing' },
        data: {
          status: 'processed',
          processedAt: new Date(),
          lockedAt: null,
          lockedBy: null,
        },
      });
    } catch (err: unknown) {
      if (err instanceof AppError && err.code === 'TENANT_AWARE_INBOUND_BLOCKED') {
        await this.parkEvent(inboxEventId, INBOUND_PARK_REASONS.aiRuntimeBlocked, item.lockToken);
        return;
      }
      const terminal = isNonRetryableError(err);
      const exhausted = item.retryCount >= QUEUE_CONFIG.MAX_RETRIES;
      const status = terminal || exhausted ? 'dead_lettered' : 'failed';

      log('error', terminal ? 'inbox.item_dead_lettered' : 'inbox.item_failed', correlationId, {
        inboxEventId,
        retryCount: item.retryCount,
        exhausted,
        ...prismaLogFields(err),
      });

      await this.prisma.inboxEvent.updateMany({
        where: { id: inboxEventId, status: 'processing' },
        data: {
          // En DLQ no se consume presupuesto de reintentos: el problema no es
          // transitorio, ya está descartado y es observable/reprocesable.
          ...(terminal ? {} : { retryCount: { increment: 1 } }),
          lastError: persistenceErrorReason(err),
          lastErrorAt: new Date(),
          status,
          lockedAt: null,
          lockedBy: null,
        },
      });

      // propagateFailure existe para que Cloud Tasks reintente fallos
      // transitorios. Un evento ya dead-lettered no debe volver a encolarse.
      if (propagateFailure && status !== 'dead_lettered') throw err;
    }
  }

  /**
   * Releases a claimed event back to `pending` without running any consumer.
   * Ownership, line, reason and the event itself are preserved; no retry budget
   * is consumed and no commercial effect is produced.
   */
  private async parkEvent(
    inboxEventId: string,
    reason: InboundParkReason,
    lockToken?: string,
  ): Promise<void> {
    const code = parkReasonCode(reason);
    // Bounded exponential backoff: a permanently ineligible event is retried
    // at most every `INBOX_PARKED_BACKOFF_MAX_SECONDS`, so it cannot monopolize
    // the polling batch. It never consumes the provider retry budget and the
    // event is never discarded.
    const baseSeconds = env.INBOX_PARKED_BACKOFF_SECONDS;
    const maxSeconds = env.INBOX_PARKED_BACKOFF_MAX_SECONDS;
    const ownership = lockToken
      ? Prisma.sql`status = 'processing' AND locked_by = ${lockToken}
          AND (batch_key IS NULL OR EXISTS (
            SELECT 1 FROM batch_window_claims claim
            WHERE claim.phone = inbox_events.batch_key
              AND claim.batch_generation = inbox_events.batch_generation
              AND claim.claim_token = ${lockToken}
              AND claim.claim_lease_until > clock_timestamp()
          ))`
      : Prisma.sql`status IN ('pending', 'failed')`;
    await this.prisma.$executeRaw`
      UPDATE inbox_events
      SET status = 'pending',
          batch_key = NULL,
          batch_generation = NULL,
          locked_at = NULL,
          locked_by = NULL,
          last_error = ${code},
          last_error_at = clock_timestamp(),
          park_count = park_count + 1,
          parked_until = clock_timestamp() + make_interval(
            secs => LEAST(
              ${maxSeconds}::double precision,
              ${baseSeconds}::double precision * power(2, LEAST(park_count, 10))
            ) + random() * ${baseSeconds}::double precision * 0.2
          )
      WHERE id = ${inboxEventId}::uuid
        AND ${ownership}
    `;
    log('debug', 'inbox.parked', inboxEventId, { inboxEventId, reason: code });
  }

  private async claimDbBatch(): Promise<InboxWorkItem[]> {
    const rows = await this.prisma.$queryRaw<InboxClaimRow[]>(Prisma.sql`
      WITH eligible AS (
        SELECT ie.id
        FROM inbox_events ie
        WHERE ie.batch_key IS NULL AND ((
            ie.status = 'pending'
            AND (ie.parked_until IS NULL OR ie.parked_until <= now())
          )
          OR (
            ie.status = 'failed'
            AND ie.retry_count <= ${QUEUE_CONFIG.MAX_RETRIES}
            AND ie.last_error_at IS NOT NULL
            AND now() >= ie.last_error_at + (
              (ARRAY[${Prisma.join(QUEUE_CONFIG.RETRY_DELAYS_SECONDS)}])[LEAST(ie.retry_count, ${QUEUE_CONFIG.RETRY_DELAYS_SECONDS.length - 1})] * INTERVAL '1 second'
            )
          )
          OR (
            ie.status = 'processing'
            AND (
              ie.locked_at IS NULL
              OR ie.locked_at <= now() - make_interval(secs => ${QUEUE_LEASE_MS / 1000})
            )
          ))
        ORDER BY ie.created_at
        FOR UPDATE SKIP LOCKED
        LIMIT ${QUEUE_CONFIG.INBOX_BATCH_SIZE}
      )
      UPDATE inbox_events ie
      SET status = 'processing', locked_at = now(), locked_by = 'inbox-poller'
      FROM eligible
      WHERE ie.id = eligible.id
      RETURNING
        ie.id,
        ie.payload,
        ie.retry_count AS "retryCount",
        ie.idempotency_key AS "idempotencyKey",
        ie.locked_by AS "lockedBy"
    `);

    return rows.map((row) => ({
      inboxEventId: row.id,
      parsedMessage: row.payload as unknown as ParsedWebhookMessage,
      retryCount: row.retryCount,
      correlationId: row.idempotencyKey ?? row.id,
      lockToken: row.lockedBy ?? 'inbox-poller',
    }));
  }

  private async claimInboxEvent(inboxEventId: string, retryCount: number): Promise<boolean> {
    const staleBefore = new Date(Date.now() - QUEUE_LEASE_MS);
    const claimResult = await this.prisma.inboxEvent.updateMany({
      where: {
        id: inboxEventId,
        retryCount,
        batchKey: null,
        OR: [
          { status: { in: ['pending', 'failed'] } },
          {
            status: 'processing',
            OR: [{ lockedAt: null }, { lockedAt: { lt: staleBefore } }],
          },
        ],
      },
      data: {
        status: 'processing',
        lockedAt: new Date(),
        lockedBy: `worker-${process.pid}`,
      },
    });

    return claimResult.count === 1;
  }

  async processBatch(key: string, generation: number): Promise<BackgroundTaskResult> {
    const scope = parseInboxBatchKey(key);
    if (!scope) return 'noop';
    const claimToken = randomUUID();
    const claimRows = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        const prior = await tx.batchWindowClaim.findUnique({
          where: { key_batchGeneration: { key, batchGeneration: generation } },
        });
        if (prior?.completedAt) return null;
        const unfinishedPredecessor = await tx.batchWindowClaim.findFirst({
          where: { key, batchGeneration: { lt: generation }, completedAt: null },
        });
        if (unfinishedPredecessor) throw new Error('An earlier batch has not finished');
        const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
        // A sealed window has no worker token. Clock rounding must not look like a live lease.
        if (prior?.claimToken && prior.claimLeaseUntil && prior.claimLeaseUntil > now)
          throw new Error('Batch claim is still active');
        const windows = await tx.$queryRaw<
          { batch_generation: number; batch_ready_at: Date | null }[]
        >`
        SELECT batch_generation, batch_ready_at FROM batch_windows WHERE phone = ${key} FOR UPDATE`;
        const window = windows[0];
        if (!prior && (!window || window.batch_generation !== generation)) return null;
        if (!prior && window!.batch_ready_at && window!.batch_ready_at > now)
          throw new Error('Batch window is not ready');
        if (!prior && !window!.batch_ready_at) return null;
        const boundary = prior?.drainBoundary ?? window!.batch_ready_at ?? now;
        await tx.batchWindowClaim.upsert({
          where: { key_batchGeneration: { key, batchGeneration: generation } },
          create: {
            key,
            batchGeneration: generation,
            claimToken,
            claimLeaseUntil: new Date(now.getTime() + BATCH_WINDOW_LEASE_MS),
            drainBoundary: boundary,
          },
          update: { claimToken, claimLeaseUntil: new Date(now.getTime() + BATCH_WINDOW_LEASE_MS) },
        });
        if (!prior || window?.batch_generation === generation)
          await tx.batchWindow.updateMany({
            where: { key, batchGeneration: generation },
            data: { batchReadyAt: null, windowOpenedAt: null },
          });
        return { previousToken: prior?.claimToken ?? null };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );
    if (!claimRows) return 'noop';

    try {
      const rows = await this.prisma.$queryRaw<
        Array<{
          id: string;
          payload: Prisma.JsonValue;
          retry_count: number;
          created_at: Date;
          tenant_id: string | null;
          communication_line_id: string | null;
          wamid: string;
          correlation_id: string | null;
          idempotency_key: string | null;
          conversation_id: string | null;
          external_identifier: string | null;
          recipient_phone: string | null;
        }>
      >(
        Prisma.sql`
          WITH eligible AS (
            SELECT ie.id
            FROM inbox_events ie
            WHERE ie.batch_key = ${key}
              AND ie.batch_generation = ${generation}
              AND EXISTS (
                SELECT 1 FROM batch_window_claims claim
                WHERE claim.phone = ${key} AND claim.batch_generation = ${generation}
                  AND claim.claim_token = ${claimToken}
                  AND claim.claim_lease_until > clock_timestamp()
              )
              AND (
                ie.status IN ('pending', 'failed')
                OR (
                  ie.status = 'processing'
                  AND (
                    ie.locked_by = ${claimRows.previousToken}
                    OR ie.locked_at IS NULL
                    OR ie.locked_at <= now() - make_interval(secs => ${QUEUE_LEASE_MS / 1000})
                  )
                )
              )
            ORDER BY ie.created_at ASC, ie.id ASC
            FOR UPDATE SKIP LOCKED
          ),
          updated AS (
            UPDATE inbox_events ie
            SET status = 'processing', locked_at = now(), locked_by = ${claimToken}
            FROM eligible
            WHERE ie.id = eligible.id
            RETURNING ie.id, ie.payload, ie.retry_count, ie.created_at,
              ie.tenant_id, ie.communication_line_id, ie.wamid, ie.correlation_id,
              ie.idempotency_key, ie.message_id
          )
          SELECT u.*, c.id AS conversation_id, cl.external_identifier, ct.phone AS recipient_phone
          FROM updated u
          LEFT JOIN messages m ON m.id = u.message_id AND m.direction = 'inbound'
            AND m.external_message_id = u.wamid AND m.tenant_id IS NOT DISTINCT FROM u.tenant_id
          LEFT JOIN conversations c ON c.id = m.conversation_id
            AND c.conversation_tenant_id IS NOT DISTINCT FROM u.tenant_id
            AND c.communication_line_id = u.communication_line_id
          LEFT JOIN communication_lines cl ON cl.id = u.communication_line_id
            AND cl.communication_line_tenant_id IS NOT DISTINCT FROM u.tenant_id AND cl.is_active
          LEFT JOIN citizens ct ON ct.id = c.citizen_id AND ct.citizen_tenant_id IS NOT DISTINCT FROM u.tenant_id
          ORDER BY u.created_at ASC, u.id ASC
        `,
      );

      if (rows.length === 0) {
        await this.completeBatchClaim(key, generation, claimToken);
        return 'processed';
      }

      // Batch processing is not exempt from the inbound execution boundary.
      // Unauthorized fragments are parked individually; authorized fragments
      // keep their original membership and order.
      const authorized: typeof rows = [];
      for (const row of rows) {
        const decision = await resolveInboundExecution(this.prisma, this.tenantCapabilities, {
          id: row.id,
          tenantId: row.tenant_id,
          communicationLineId: row.communication_line_id,
          wamid: row.wamid,
          correlationId: row.correlation_id,
          idempotencyKey: row.idempotency_key,
          createdAt: row.created_at,
        });
        if (!decision.allowed) {
          await this.parkEvent(row.id, decision.reason, claimToken);
          continue;
        }
        if (
          row.tenant_id !== scope.tenantId ||
          row.communication_line_id !== scope.lineId ||
          row.conversation_id !== scope.conversationId ||
          !row.external_identifier ||
          !row.recipient_phone ||
          !isParsedWebhookMessage(row.payload) ||
          row.payload.message.id !== row.wamid
        ) {
          await this.parkEvent(row.id, 'BATCH_SCOPE_MISMATCH', claimToken);
          continue;
        }
        authorized.push(row);
      }
      if (authorized.length === 0) {
        await this.completeBatchClaim(key, generation, claimToken);
        return 'noop';
      }

      const orchestrator = await this.buildOrchestrator(`batch:${key}:${generation}`);
      const [lease] = await this.prisma.$queryRaw<{ active: boolean }[]>`
        SELECT ${this.liveBatchClaim(key, generation, claimToken)} AS active
      `;
      if (!lease?.active) return 'noop';
      const phone = authorized[0].recipient_phone!;
      const lineExternalIdentifier = authorized[0].external_identifier!;
      const fragments = authorized.map((row) => ({
        ...(row.payload as unknown as ParsedWebhookMessage),
        phone,
        phoneNumberId: lineExternalIdentifier,
        inboxEventId: row.id,
        createdAt: row.created_at,
      }));

      await orchestrator.handleInboundBatch(
        phone,
        fragments,
        generation,
        lineExternalIdentifier,
        scope.conversationId,
      );

      await this.prisma.$executeRaw`
        UPDATE inbox_events SET status = 'processed', processed_at = clock_timestamp(),
          locked_at = NULL, locked_by = NULL
        WHERE id IN (${Prisma.join(fragments.map((fragment) => Prisma.sql`${fragment.inboxEventId}::uuid`))})
          AND locked_by = ${claimToken} AND ${this.liveBatchClaim(key, generation, claimToken)}
      `;

      await this.completeBatchClaim(key, generation, claimToken);
      return 'processed';
    } catch (err: unknown) {
      if (err instanceof AppError && err.code === 'TENANT_AWARE_INBOUND_BLOCKED') {
        const parked = await this.prisma.inboxEvent.findMany({
          where: { batchKey: key, batchGeneration: generation, lockedBy: claimToken },
          select: { id: true },
        });
        for (const event of parked) {
          await this.parkEvent(event.id, INBOUND_PARK_REASONS.aiRuntimeBlocked, claimToken);
        }
        await this.completeBatchClaim(key, generation, claimToken);
        return 'noop';
      }
      const terminal = isNonRetryableError(err);
      const reason = persistenceErrorReason(err);

      if (terminal) {
        // El lote agregado es un solo turno: si un fragmento viola una regla
        // determinista (p. ej. SQLSTATE 23514 al reasignar línea), reintentar
        // el mismo lote fallará siempre. Se descarta a DLQ y se libera la
        // ventana para que el worker siga con el siguiente lote.
        const deadLettered = await this.prisma.$executeRaw`
          UPDATE inbox_events
          SET status = 'dead_lettered'::inbox_event_status,
              last_error = ${reason}, last_error_at = clock_timestamp(),
              locked_at = NULL, locked_by = NULL
          WHERE batch_key = ${key} AND batch_generation = ${generation}
            AND status = 'processing' AND locked_by = ${claimToken}
            AND ${this.liveBatchClaim(key, generation, claimToken)}
        `;
        await this.completeBatchClaim(key, generation, claimToken);
        log('error', 'inbox.batch_dead_lettered', `batch:${key}:${generation}`, {
          generation,
          deadLettered,
          ...prismaLogFields(err),
        });
        return 'processed';
      }

      // Fallo transitorio: se reprograma el lote y Cloud Tasks/reconciler
      // deciden el siguiente intento.
      await this.prisma.$executeRaw`
        UPDATE inbox_events
        SET status = CASE WHEN retry_count >= ${QUEUE_CONFIG.MAX_RETRIES} THEN 'dead_lettered' ELSE 'failed' END::inbox_event_status,
            retry_count = retry_count + 1,
            last_error = ${reason}, last_error_at = clock_timestamp(),
            locked_at = NULL, locked_by = NULL
        WHERE batch_key = ${key} AND batch_generation = ${generation}
          AND status = 'processing' AND locked_by = ${claimToken}
          AND ${this.liveBatchClaim(key, generation, claimToken)}
      `;
      await this.prisma.batchWindowClaim.updateMany({
        where: { key, batchGeneration: generation, claimToken },
        data: { claimLeaseUntil: new Date() },
      });
      throw err;
    }
  }

  async recoverBatchWindows(): Promise<void> {
    const now = new Date();
    const rows = await this.prisma.$queryRaw<
      Array<{ phone: string; batch_generation: number; batch_ready_at: Date }>
    >(
      Prisma.sql`
        SELECT phone, batch_generation, batch_ready_at
        FROM batch_windows
        WHERE phone LIKE 'v1:%' AND batch_ready_at <= ${now}
        UNION ALL
        SELECT phone, batch_generation, claim_lease_until AS batch_ready_at
        FROM batch_window_claims
        WHERE phone LIKE 'v1:%' AND completed_at IS NULL
          AND claim_lease_until <= ${now}
      `,
    );

    for (const row of rows) {
      // Una ventana envenenada no debe impedir reconciliar las demás.
      try {
        await this.processBatch(row.phone, row.batch_generation);
      } catch (err: unknown) {
        log('error', 'inbox.batch_recovery_failed', `${row.phone}:${row.batch_generation}`, {
          phone: row.phone,
          generation: row.batch_generation,
          ...prismaLogFields(err),
        });
      }
    }
  }

  private async upsertBatchWindow(inboxEventId: string) {
    return this.prisma.$transaction(async (tx) => {
      const [binding] = await tx.$queryRaw<
        {
          tenant_id: string | null;
          line_id: string;
          conversation_id: string;
          batch_key: string | null;
          batch_generation: number | null;
        }[]
      >`
        SELECT ie.tenant_id, cl.id AS line_id, c.id AS conversation_id,
          ie.batch_key, ie.batch_generation
        FROM inbox_events ie
        JOIN messages m ON m.id = ie.message_id AND m.external_message_id = ie.wamid
          AND m.direction = 'inbound' AND m.tenant_id IS NOT DISTINCT FROM ie.tenant_id
        JOIN conversations c ON c.id = m.conversation_id AND c.communication_line_id = ie.communication_line_id
          AND c.conversation_tenant_id IS NOT DISTINCT FROM ie.tenant_id
        JOIN communication_lines cl ON cl.id = ie.communication_line_id
          AND cl.communication_line_tenant_id IS NOT DISTINCT FROM ie.tenant_id AND cl.is_active
        WHERE ie.id = ${inboxEventId}::uuid AND ie.status IN ('pending', 'failed')
        FOR UPDATE OF ie`;
      if (!binding) return undefined;
      const key = inboxBatchKey(binding.tenant_id, binding.line_id, binding.conversation_id);
      if (binding.batch_key === key && binding.batch_generation !== null) {
        return { key, batch_generation: binding.batch_generation, batch_ready_at: undefined };
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      const window = await tx.batchWindow.findUnique({ where: { key } });
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
      if (window?.batchReadyAt && window.batchReadyAt <= now) {
        // Seal an expired idle/capped window even if its worker has not started.
        await tx.batchWindowClaim.upsert({
          where: { key_batchGeneration: { key, batchGeneration: window.batchGeneration } },
          create: {
            key,
            batchGeneration: window.batchGeneration,
            drainBoundary: window.batchReadyAt,
            // Already expired, so the reconciler can adopt a window whose worker never started.
            claimLeaseUntil: new Date(now.getTime() - 1),
          },
          update: {},
        });
        await tx.batchWindow.update({
          where: { key },
          data: { windowOpenedAt: null, batchReadyAt: null },
        });
      }
      const [updated] = await tx.$queryRaw<
        { batch_generation: number; batch_ready_at: Date }[]
      >(Prisma.sql`
      INSERT INTO batch_windows AS bw (phone, batch_generation, batch_ready_at, window_opened_at, updated_at)
      VALUES (${key}, 1, clock_timestamp() + ${Math.min(env.BATCHING_WINDOW_MS, env.BATCHING_MAX_WAIT_MS)} * INTERVAL '1 millisecond', clock_timestamp(), clock_timestamp())
      ON CONFLICT (phone) DO UPDATE SET
        batch_generation = bw.batch_generation + CASE WHEN bw.window_opened_at IS NULL THEN 1 ELSE 0 END,
        window_opened_at = COALESCE(bw.window_opened_at, clock_timestamp()),
        batch_ready_at = LEAST(
          COALESCE(bw.window_opened_at, clock_timestamp()) + ${env.BATCHING_MAX_WAIT_MS} * INTERVAL '1 millisecond',
          clock_timestamp() + ${env.BATCHING_WINDOW_MS} * INTERVAL '1 millisecond'
        ),
        updated_at = clock_timestamp()
      RETURNING batch_generation, batch_ready_at
    `);
      await tx.inboxEvent.update({
        where: { id: inboxEventId },
        data: { batchKey: key, batchGeneration: updated.batch_generation },
      });
      return { key, ...updated };
    });
  }

  private batchScheduleTime(readyAt: Date): { seconds: number; nanos: number } {
    const target = readyAt.getTime();
    return { seconds: Math.floor(target / 1000), nanos: (target % 1000) * 1_000_000 };
  }

  private liveBatchClaim(key: string, generation: number, claimToken: string): Prisma.Sql {
    return Prisma.sql`EXISTS (
      SELECT 1 FROM batch_window_claims claim
      WHERE claim.phone = ${key} AND claim.batch_generation = ${generation}
        AND claim.claim_token = ${claimToken} AND claim.claim_lease_until > clock_timestamp()
        AND claim.completed_at IS NULL
    )`;
  }

  private async completeBatchClaim(
    key: string,
    generation: number,
    claimToken: string,
  ): Promise<void> {
    await this.prisma.$queryRaw(
      Prisma.sql`
        UPDATE batch_window_claims
        SET completed_at = now()
        WHERE phone = ${key}
          AND batch_generation = ${generation}
          AND claim_token = ${claimToken}
          AND claim_lease_until > clock_timestamp()
      `,
    );
  }

  private async buildOrchestrator(correlationId: string): Promise<MessageOrchestratorService> {
    return this.aiRuntimeFactory.buildOrchestrator(correlationId);
  }
}

function isParsedWebhookMessage(value: unknown): value is ParsedWebhookMessage {
  if (!value || typeof value !== 'object') return false;
  const message = value as Partial<ParsedWebhookMessage>;
  return (
    typeof message.wamid === 'string' &&
    typeof message.phone === 'string' &&
    typeof message.timestamp === 'string' &&
    typeof message.phoneNumberId === 'string' &&
    Boolean(message.message) &&
    typeof message.message === 'object'
  );
}
