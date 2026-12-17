/**
 * Phase 2.7E — idempotent invalidation consumers and per-instance catch-up.
 *
 * Consumers never apply the message as a snapshot. Every handler drops derived
 * state and/or re-reads PostgreSQL, so:
 *   - duplicates are harmless (bounded in-process dedupe only saves work),
 *   - delayed events cannot restore revoked authorization,
 *   - out-of-order events cannot resurrect a membership, permission,
 *     capability or credential,
 *   - no host clock is used as an ordering authority.
 *
 * Each API/worker instance runs its own poller over the durable table. Pub/Sub
 * push is a latency accelerator, not a fan-out guarantee: a single push
 * subscription may deliver to only one instance, while every instance still
 * catches up from PostgreSQL.
 */
import type { PrismaService } from '../prisma.service';
import {
  AuthorizationInvalidationMessage,
  parseAuthorizationInvalidation,
} from './authorization-invalidation.contracts';
import {
  InvalidationMetrics,
  noopInvalidationMetrics,
  toAuthorizationInvalidationMessage,
} from './authorization-invalidation.service';

export interface AuthorizationInvalidationHandler {
  readonly name: string;
  handle(message: AuthorizationInvalidationMessage): Promise<void>;
}

const DEDUPE_TTL_MS = 60_000;
const DEDUPE_MAX_ENTRIES = 2_048;

export class AuthorizationInvalidationConsumer {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly handlers: AuthorizationInvalidationHandler[],
    private readonly metrics: InvalidationMetrics = noopInvalidationMetrics,
  ) {}

  /** Returns `duplicate` only when the same event already completed. */
  async handle(input: unknown): Promise<'processed' | 'duplicate' | 'invalid'> {
    const message = parseAuthorizationInvalidation(input);
    if (!message) {
      this.metrics.incrementCounter('authorization_invalidation_received', {
        status: 'invalid',
      });
      return 'invalid';
    }

    if (this.isDuplicate(message.eventId)) {
      this.metrics.incrementCounter('authorization_invalidation_received', {
        subject: message.subject,
        status: 'duplicate',
      });
      return 'duplicate';
    }

    const startedAt = Date.now();
    for (const handler of this.handlers) {
      // A failing handler must not consume the event: Pub/Sub redelivers and
      // the poller retries the same sequence. Handlers are idempotent.
      await handler.handle(message);
    }
    this.remember(message.eventId);
    this.metrics.incrementCounter('authorization_invalidation_consumed', {
      subject: message.subject,
      status: 'processed',
    });
    this.metrics.observeHistogram(
      'authorization_invalidation_consume_latency_ms',
      Date.now() - startedAt,
      { subject: message.subject },
    );
    return 'processed';
  }

  private isDuplicate(eventId: string): boolean {
    const expiresAt = this.seen.get(eventId);
    const now = Date.now();
    if (expiresAt !== undefined && expiresAt > now) return true;
    if (expiresAt !== undefined) this.seen.delete(eventId);
    return false;
  }

  private remember(eventId: string): void {
    const now = Date.now();
    this.seen.set(eventId, now + DEDUPE_TTL_MS);
    if (this.seen.size > DEDUPE_MAX_ENTRIES) {
      for (const [key, expiresAt] of this.seen) {
        if (expiresAt <= now) this.seen.delete(key);
      }
    }
  }
}

/**
 * Reads the durable log after a per-instance cursor. The cursor is an
 * efficiency device, not an authorization version: on restart it starts at the
 * current head and periodic revalidation covers events missed while down.
 *
 * Phase 2.7F.0: sequence numbers are assigned at INSERT, but a row only becomes
 * visible at COMMIT. A row with a lower sequence can therefore commit after a
 * poller already saw a higher one. The cursor never advances past a row younger
 * than `holdbackMs`, so a late commit of a transaction that stayed open less
 * than the holdback is still below the cursor and gets consumed. Every
 * `recheckEvery` polls the tail is re-read regardless of the cursor, which
 * bounds the miss window for longer transactions to the recheck depth. Neither
 * mechanism is an infinite guarantee: a commit delayed beyond both bounds may
 * not be observed by this poller. Consumers are idempotent and re-read
 * authoritative state, so a missed invalidation degrades cache freshness, never
 * an authorization decision.
 */
export class AuthorizationInvalidationPoller {
  private cursor: bigint | null = null;
  private timer?: NodeJS.Timeout;
  private running = false;
  private polls = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly consumer: AuthorizationInvalidationConsumer,
    private readonly options: {
      intervalMs?: number;
      batchSize?: number;
      /** Rows younger than this never move the cursor (default 30s). */
      holdbackMs?: number;
      /** Bounded tail re-read depth (default 50 rows). */
      recheckBatchSize?: number;
      /** Tail re-read period in polls (default 10). */
      recheckEvery?: number;
      metrics?: InvalidationMetrics;
    } = {},
  ) {}

  /** Initializes the cursor at the current head, then optionally starts. */
  async start(options: { immediate?: boolean } = {}): Promise<void> {
    if (this.cursor === null) {
      this.cursor = await this.currentHead();
    }
    if (options.immediate) await this.pollOnce();
    const intervalMs = this.options.intervalMs ?? 2_000;
    // A transient database outage (restart, failover) must not become an
    // unhandled rejection that kills the API: log once per failed poll and
    // retry on the next tick. The cursor is only advanced after success, so
    // no invalidation is lost.
    this.timer = setInterval(() => {
      void this.pollOnce().catch((error: unknown) => {
        const message = error instanceof Error ? error.message.split('\n')[0] : 'unknown error';
        console.warn(`[AuthorizationInvalidation] poll failed; retrying: ${message}`);
      });
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Exposed for tests and for explicit catch-up after a reconnect. */
  async pollOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    const metrics = this.options.metrics ?? noopInvalidationMetrics;
    const holdbackMs = this.options.holdbackMs ?? 30_000;
    let processed = 0;
    try {
      const cursor = this.cursor ?? (await this.currentHead());
      this.cursor = cursor;
      const rows = await this.prisma.authorizationInvalidationEvent.findMany({
        where: { sequence: { gt: cursor } },
        orderBy: { sequence: 'asc' },
        take: this.options.batchSize ?? 100,
        select: {
          id: true,
          sequence: true,
          subject: true,
          subjectId: true,
          tenantId: true,
          reason: true,
          correlationId: true,
          occurredAt: true,
        },
      });
      const cutoff = Date.now() - holdbackMs;
      let safeCursor = cursor;
      for (const row of rows) {
        const result = await this.consumer.handle(toAuthorizationInvalidationMessage(row));
        // Advance only after the handler completed (or the event was already
        // seen). A thrown handler leaves the cursor so the event is retried.
        if (result === 'processed') processed += 1;
        // Rows are ordered by sequence, not by commit time. Stop at the first
        // row that is still inside the holdback: a lower sequence may commit
        // later and must remain above the cursor.
        if (row.occurredAt.getTime() > cutoff) break;
        safeCursor = row.sequence;
      }
      this.cursor = safeCursor;

      this.polls += 1;
      const recheckEvery = this.options.recheckEvery ?? 10;
      if (recheckEvery > 0 && this.polls % recheckEvery === 0) {
        // Bounded reconciliation of the tail: catches commits that outlived the
        // holdback as long as they are within the recheck depth. Handlers are
        // idempotent, so re-reading costs work but never corrupts state.
        const tail = await this.prisma.authorizationInvalidationEvent.findMany({
          orderBy: { sequence: 'desc' },
          take: this.options.recheckBatchSize ?? 50,
          select: {
            id: true,
            sequence: true,
            subject: true,
            subjectId: true,
            tenantId: true,
            reason: true,
            correlationId: true,
            occurredAt: true,
          },
        });
        for (const row of tail.reverse()) {
          const result = await this.consumer.handle(toAuthorizationInvalidationMessage(row));
          if (result === 'processed') processed += 1;
        }
      }

      if (rows.length > 0) {
        metrics.incrementCounter('authorization_invalidation_polled', {
          status: 'processed',
        });
      }
    } catch (error: unknown) {
      metrics.incrementCounter('authorization_invalidation_poll_failed', {
        status: 'error',
      });
      throw error;
    } finally {
      this.running = false;
    }
    return processed;
  }

  private async currentHead(): Promise<bigint> {
    const head = await this.prisma.authorizationInvalidationEvent.findFirst({
      orderBy: { sequence: 'desc' },
      select: { sequence: true },
    });
    return head?.sequence ?? 0n;
  }
}
