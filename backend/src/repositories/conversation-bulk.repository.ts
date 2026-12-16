import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../services/prisma.service';
import { WORK_CLASS } from '../services/concurrency/work-class';
import {
  ConversationBulkRepositoryScope,
  assertBulkRepositoryScope,
  bulkScopeTenantId,
  requireBulkExecute,
  requireBulkInfrastructure,
  requireBulkRead,
  withBulkScope,
} from './bulk-scope';

const JOB_SUMMARY_SELECT = {
  id: true,
  actorId: true,
  tenantId: true,
  membershipId: true,
  requestKey: true,
  payloadHash: true,
  createdAt: true,
} as const;

const ITEM_RESULT_SELECT = {
  id: true,
  jobId: true,
  conversationId: true,
  status: true,
  error: true,
  attempts: true,
  result: true,
  claimedAt: true,
  finishedAt: true,
} as const;

export interface BulkJobSummary {
  id: string;
  actorId: string;
  tenantId: string | null;
  membershipId: string | null;
  requestKey: string;
  createdAt: Date;
  counts: Record<string, number>;
  total: number;
}

export interface BulkJobDetail extends BulkJobSummary {
  payloadHash: string;
  payload: Prisma.JsonValue;
}

export interface BulkJobPage {
  items: BulkJobSummary[];
  nextCursor: string | null;
}

export type BulkItemView = Prisma.ConversationBulkItemGetPayload<{
  select: typeof ITEM_RESULT_SELECT;
}>;

export interface BulkItemPage {
  items: BulkItemView[];
  nextCursor: string | null;
}

export interface BulkClaimedItem {
  id: string;
  jobId: string;
  conversationId: string;
  status: string;
  claimedAt: Date | null;
  attemptToken: string | null;
  attempts: number;
  result: Prisma.JsonValue;
  job: {
    id: string;
    actorId: string;
    tenantId: string | null;
    membershipId: string | null;
    payload: Prisma.JsonValue;
    createdAt: Date;
  };
}

/**
 * Scoped access to durable bulk jobs and items.
 *
 * Every query merges the scope-owned tenant id last; caller filters can never
 * widen it. Reads are additionally scoped to the actor: a member sees the jobs
 * they created, not every job of the company. Items are only reachable through
 * an owned parent job.
 */
export class ConversationBulkRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ConversationBulkRepositoryScope,
  ) {
    assertBulkRepositoryScope(scope);
  }

  async listJobs(
    actorId: string,
    options: { limit: number; cursor?: string } = { limit: 20 },
  ): Promise<BulkJobPage> {
    requireBulkRead(this.scope);
    const limit = Math.min(Math.max(Math.trunc(options.limit), 1), 100);
    // The cursor is a job id but the order is (createdAt desc, id desc): resolve
    // the cursor row to keep the keyset aligned with the ordering.
    const cursorJob = options.cursor
      ? await this.prisma.conversationBulkJob.findFirst({
          where: withBulkScope(this.scope, { id: options.cursor, actorId }),
          select: { id: true, createdAt: true },
        })
      : null;
    if (options.cursor && !cursorJob) return { items: [], nextCursor: null };
    const jobs = await this.prisma.conversationBulkJob.findMany({
      where: withBulkScope(this.scope, {
        actorId,
        ...(cursorJob
          ? {
              OR: [
                { createdAt: { lt: cursorJob.createdAt } },
                { createdAt: cursorJob.createdAt, id: { lt: cursorJob.id } },
              ],
            }
          : {}),
      }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        ...JOB_SUMMARY_SELECT,
        items: { select: { status: true } },
      },
    });
    const page = jobs.slice(0, limit);
    return {
      items: page.map((job) => {
        const counts: Record<string, number> = {};
        for (const item of job.items) counts[item.status] = (counts[item.status] ?? 0) + 1;
        return {
          id: job.id,
          actorId: job.actorId,
          tenantId: job.tenantId,
          membershipId: job.membershipId,
          requestKey: job.requestKey,
          createdAt: job.createdAt,
          counts,
          total: job.items.length,
        };
      }),
      nextCursor: jobs.length > limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async getJob(actorId: string, jobId: string): Promise<BulkJobDetail | null> {
    requireBulkRead(this.scope);
    const job = await this.prisma.conversationBulkJob.findFirst({
      where: withBulkScope(this.scope, { id: jobId, actorId }),
      select: {
        ...JOB_SUMMARY_SELECT,
        payload: true,
        items: { select: { status: true } },
      },
    });
    if (!job) return null;
    const counts: Record<string, number> = {};
    for (const item of job.items) counts[item.status] = (counts[item.status] ?? 0) + 1;
    const { items: _items, ...rest } = job;
    void _items;
    return { ...rest, counts, total: job.items.length };
  }

  async listItems(
    actorId: string,
    jobId: string,
    options: { limit: number; cursor?: string } = { limit: 50 },
  ): Promise<BulkItemPage | null> {
    requireBulkRead(this.scope);
    const limit = Math.min(Math.max(Math.trunc(options.limit), 1), 100);
    const job = await this.prisma.conversationBulkJob.findFirst({
      where: withBulkScope(this.scope, { id: jobId, actorId }),
      select: { id: true },
    });
    if (!job) return null;
    const items = await this.prisma.conversationBulkItem.findMany({
      where: { jobId: job.id, ...(options.cursor ? { id: { lt: options.cursor } } : {}) },
      orderBy: { id: 'desc' },
      take: limit + 1,
      select: ITEM_RESULT_SELECT,
    });
    return {
      items: items.slice(0, limit),
      nextCursor: items.length > limit ? (items[limit - 1]?.id ?? null) : null,
    };
  }

  /**
   * Technical claim. It returns only item ids and the attempt identity: payload,
   * owner and resources are re-read afterwards through a verified tenant scope.
   * Two replicas can select the same candidates, but the conditional UPDATE
   * makes exactly one the owner of the lease, and `attemptToken` is a random
   * identity that a previous attempt can never reuse.
   */
  async claimTenantItems(limit: number): Promise<Array<{ id: string; attemptToken: string }>> {
    requireBulkInfrastructure(this.scope);
    // Fair claim (Phase 2.7H): the candidate order reuses the durable tenant
    // cursor from the distributed selector (`tenant_work_scheduler`) instead of
    // draining the oldest job first. A tenant served in a previous round moves
    // behind the others, so a large backlog cannot monopolize the window. The
    // cursor is updated in the same statement, atomically with the claim; it is
    // scheduling state, never an authorization source.
    const claimed = await this.prisma.$queryRaw<Array<{ id: string; attemptToken: string }>>`
      WITH claimed AS (
        UPDATE "conversation_bulk_items" AS i
        SET "status" = 'running',
            "claimedAt" = date_trunc('milliseconds', clock_timestamp()),
            "attempt_token" = gen_random_uuid()::text,
            "attempts" = i."attempts" + 1
        FROM "conversation_bulk_jobs" AS j
        WHERE i."jobId" = j."id"
          AND j."tenant_id" IS NOT NULL
          AND i."status" = 'pending'
          AND i."id" IN (
            SELECT candidate."id"
            FROM "conversation_bulk_items" AS candidate
            JOIN "conversation_bulk_jobs" AS owner ON owner."id" = candidate."jobId"
            JOIN "tenants" AS tenant ON tenant."id" = owner."tenant_id" AND tenant."status" = 'active'
            LEFT JOIN "tenant_work_scheduler" AS scheduler
              ON scheduler."tenant_id" = owner."tenant_id"
             AND scheduler."work_class" = ${WORK_CLASS.bulk}
            WHERE owner."tenant_id" IS NOT NULL AND candidate."status" = 'pending'
            ORDER BY COALESCE(scheduler."last_served_at", '-infinity'::timestamptz),
                     owner."createdAt" ASC, candidate."id" ASC
            LIMIT ${Math.min(Math.max(Math.trunc(limit), 1), 100)}
            FOR UPDATE OF candidate SKIP LOCKED
          )
        RETURNING i."id" AS id, i."attempt_token" AS "attemptToken", j."tenant_id" AS "tenantId"
      ),
      served AS (
        INSERT INTO "tenant_work_scheduler"
          ("tenant_id", "work_class", "last_served_at", "created_at", "updated_at")
        SELECT tenants."tenantId", ${WORK_CLASS.bulk}, clock_timestamp(), clock_timestamp(), clock_timestamp()
        FROM (SELECT DISTINCT "tenantId" FROM claimed) AS tenants
        ON CONFLICT ("tenant_id", "work_class") DO UPDATE
        SET "last_served_at" = EXCLUDED."last_served_at",
            "updated_at" = EXCLUDED."updated_at"
        RETURNING "tenant_id"
      )
      SELECT id, "attemptToken" FROM claimed
    `;
    return claimed;
  }

  /** Marks abandoned leases uncertain without replaying side effects. */
  async expireLeases(leaseMs: number): Promise<number> {
    requireBulkInfrastructure(this.scope);
    // The database clock is the authority: the claim and the expiry must not
    // disagree because of host clock skew.
    return this.prisma.$executeRaw`
      UPDATE "conversation_bulk_items" AS i
      SET "status" = 'uncertain',
          "error" = 'Ejecución interrumpida: verificar el resultado antes de repetir',
          "finishedAt" = clock_timestamp()
      FROM "conversation_bulk_jobs" AS j
      WHERE i."jobId" = j."id"
        AND j."tenant_id" IS NOT NULL
        AND i."status" = 'running'
        AND i."claimedAt" < clock_timestamp() - (${leaseMs}::int * interval '1 millisecond')
    `;
  }

  /** Reloads one claimed item and its owner through a verified tenant scope. */
  async loadOwnedItem(itemId: string): Promise<BulkClaimedItem | null> {
    requireBulkExecute(this.scope);
    return this.prisma.conversationBulkItem.findFirst({
      where: {
        id: itemId,
        job: withBulkScope(this.scope, {}),
      },
      select: {
        id: true,
        jobId: true,
        conversationId: true,
        status: true,
        claimedAt: true,
        attemptToken: true,
        attempts: true,
        result: true,
        job: {
          select: {
            id: true,
            actorId: true,
            tenantId: true,
            membershipId: true,
            payload: true,
            createdAt: true,
          },
        },
      },
    });
  }

  /**
   * Fenced final write: only the holder of the current attempt can persist a
   * terminal state. A late writer whose lease was reassigned gets count 0 and
   * must not treat the item as executed.
   */
  async finishItem(input: {
    itemId: string;
    attemptToken: string;
    status: 'succeeded' | 'failed' | 'uncertain' | 'blocked' | 'deferred';
    error?: string | null;
    result?: Prisma.InputJsonValue;
  }): Promise<boolean> {
    requireBulkExecute(this.scope);
    const updated = await this.prisma.conversationBulkItem.updateMany({
      where: {
        id: input.itemId,
        status: 'running',
        attemptToken: input.attemptToken,
        job: withBulkScope(this.scope, {}),
      },
      data: {
        status: input.status,
        error: input.error ?? null,
        result: input.result ?? undefined,
        finishedAt: new Date(),
      },
    });
    return updated.count === 1;
  }

  /**
   * Persists the identity of the effect this attempt is about to produce,
   * before producing it. A later recovery reads this intent instead of
   * resolving a dynamic target again (for example, a new active ticket).
   * The write is fenced by the attempt token, so only the current attempt can
   * record it.
   */
  async recordItemIntent(input: {
    itemId: string;
    attemptToken: string;
    intent: Prisma.InputJsonValue;
  }): Promise<boolean> {
    requireBulkExecute(this.scope);
    const tenantId = bulkScopeTenantId(this.scope);
    if (!tenantId) return false;
    const updated = await this.prisma.$executeRaw`
      UPDATE "conversation_bulk_items"
      SET "result" = jsonb_set(
        COALESCE("result", '{}'::jsonb),
        '{intent}',
        ${JSON.stringify(input.intent)}::jsonb,
        true
      )
      WHERE "id" = ${input.itemId}::uuid
        AND "status" = 'running'
        AND "attempt_token" = ${input.attemptToken}
        AND "jobId" IN (
          SELECT "id" FROM "conversation_bulk_jobs" WHERE "tenant_id" = ${tenantId}::uuid
        )
    `;
    return updated === 1;
  }

  /**
   * Returns an item to the pending queue without losing it. Used for admission,
   * rate-limit and concurrency deferrals: those are not provider failures and
   * must not consume the uncertain/failed budget. The attempt fence still applies.
   */
  async deferItem(input: {
    itemId: string;
    attemptToken: string;
    error: string;
    result?: Prisma.InputJsonValue;
  }): Promise<boolean> {
    requireBulkExecute(this.scope);
    const updated = await this.prisma.conversationBulkItem.updateMany({
      where: {
        id: input.itemId,
        status: 'running',
        attemptToken: input.attemptToken,
        job: withBulkScope(this.scope, {}),
      },
      data: {
        status: 'pending',
        claimedAt: null,
        attemptToken: null,
        error: input.error,
        result: input.result ?? undefined,
      },
    });
    return updated.count === 1;
  }
}
