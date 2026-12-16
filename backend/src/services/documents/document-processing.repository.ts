import type { DocumentExtractionMethod, DocumentProcessingStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { TenantWorkScheduler } from '../concurrency/tenant-work-scheduler.service';
import { WORK_CLASS } from '../concurrency/work-class';
import {
  DOCUMENT_LIMITS,
  type DocumentClass,
} from './document-processing.contract';

export interface DocumentJobClaim {
  jobId: string;
  tenantId: string;
  attachmentId: string;
  actorUserId: string;
  sourceContentSha256: string;
  extractorVersion: string;
  processingProfile: string;
  requestHash: string;
  attemptToken: string;
  leaseExpiresAt: Date;
  deadlineAt: Date;
  attempts: number;
  maxAttempts: number;
}

export interface DocumentResultInput {
  extractionMethod: DocumentExtractionMethod;
  documentClass: DocumentClass;
  pageCount: number;
  normalizedTextSha256: string;
  normalizedTextBytes: number;
  warnings: string[];
  quality: Record<string, unknown>;
  resultHash: string;
  pages: Array<{
    pageNumber: number;
    extractionMethod: DocumentExtractionMethod;
    text: string;
    textSha256: string;
    charCount: number;
    warnings: string[];
    quality: Record<string, unknown>;
  }>;
}

export type DocumentSettlement =
  | { status: 'succeeded'; result: DocumentResultInput }
  | { status: 'blocked' | 'failed' | 'revoked'; stopReason: string; errorCode: string };

export const DOCUMENT_JOB_SELECT = {
  id: true,
  tenantId: true,
  attachmentId: true,
  actorUserId: true,
  correlationId: true,
  sourceContentSha256: true,
  processingProfile: true,
  extractorVersion: true,
  requestHash: true,
  idempotencyKey: true,
  status: true,
  deadlineAt: true,
  attempts: true,
  maxAttempts: true,
  stopReason: true,
  lastErrorCode: true,
  startedAt: true,
  finishedAt: true,
  createdAt: true,
  updatedAt: true,
  result: {
    select: {
      id: true,
      extractionMethod: true,
      documentClass: true,
      pageCount: true,
      normalizedTextSha256: true,
      normalizedTextBytes: true,
      warnings: true,
      quality: true,
      resultHash: true,
      createdAt: true,
    },
  },
} as const;

export type DocumentJobView = Prisma.DocumentProcessingJobGetPayload<{
  select: typeof DOCUMENT_JOB_SELECT;
}>;

export class DocumentProcessingRepository {
  private readonly scheduler: TenantWorkScheduler;

  constructor(private readonly prisma: PrismaService) {
    this.scheduler = new TenantWorkScheduler(prisma);
  }

  findByIdentity(tenantId: string, idempotencyKey: string): Promise<DocumentJobView | null> {
    return this.prisma.documentProcessingJob.findFirst({
      where: { tenantId, idempotencyKey },
      select: DOCUMENT_JOB_SELECT,
    });
  }

  findActiveConflict(
    tenantId: string,
    attachmentId: string,
    processingProfile: string,
  ): Promise<{ id: string; idempotencyKey: string } | null> {
    return this.prisma.documentProcessingJob.findFirst({
      where: {
        tenantId,
        attachmentId,
        processingProfile,
        status: { in: ['pending', 'running'] },
      },
      select: { id: true, idempotencyKey: true },
    });
  }

  countActive(tenantId: string): Promise<number> {
    return this.prisma.documentProcessingJob.count({
      where: { tenantId, status: { in: ['pending', 'running'] } },
    });
  }

  create(input: {
    tenantId: string;
    attachmentId: string;
    actorUserId: string;
    correlationId: string;
    sourceContentSha256: string;
    processingProfile: string;
    extractorVersion: string;
    requestHash: string;
    idempotencyKey: string;
    deadlineAt: Date;
    maxAttempts?: number;
  }): Promise<DocumentJobView> {
    return this.prisma.documentProcessingJob.create({
      data: {
        ...input,
        maxAttempts: input.maxAttempts ?? DOCUMENT_LIMITS.maxAttempts,
      },
      select: DOCUMENT_JOB_SELECT,
    });
  }

  findForTenant(tenantId: string, jobId: string): Promise<DocumentJobView | null> {
    return this.prisma.documentProcessingJob.findFirst({
      where: { id: jobId, tenantId },
      select: DOCUMENT_JOB_SELECT,
    });
  }

  /**
   * Claims one job with a lease and a fresh fencing token.
   *
   * A per-tenant advisory transaction lock serializes the claim decision, so the
   * concurrency cap is not a stale read under READ COMMITTED. PostgreSQL remains
   * the only authority; the in-process runtime only polls.
   */
  async claimNext(input: {
    workerId: string;
    leaseSeconds?: number;
    concurrency?: number;
  }): Promise<DocumentJobClaim | null> {
    const leaseSeconds = input.leaseSeconds ?? DOCUMENT_LIMITS.leaseSeconds;
    const concurrency = input.concurrency ?? DOCUMENT_LIMITS.tenantConcurrency;
    return this.prisma.$transaction(
      async (tx) => {
        const candidates = await tx.$queryRaw<Array<{ id: string; tenant_id: string }>>`
          SELECT j.id, j.tenant_id
          FROM document_processing_jobs j
          JOIN tenants t ON t.id = j.tenant_id AND t.status = 'active'
          LEFT JOIN tenant_work_scheduler w
            ON w.tenant_id = j.tenant_id AND w.work_class = ${WORK_CLASS.document}
          WHERE j.status = 'pending'
            AND j.next_attempt_at <= clock_timestamp()
            AND j.deadline_at > clock_timestamp()
            AND (w.deferred_until IS NULL OR w.deferred_until <= clock_timestamp())
          ORDER BY COALESCE(w.last_served_at, to_timestamp(0)) ASC,
                   j.created_at ASC, j.id ASC
          LIMIT 10`;

        for (const candidate of candidates) {
          const [lock] = await tx.$queryRaw<Array<{ locked: boolean }>>`
            SELECT pg_try_advisory_xact_lock(
              hashtextextended(${candidate.tenant_id}::text, 0)
            ) AS locked`;
          if (!lock?.locked) continue;
          const [running] = await tx.$queryRaw<Array<{ count: bigint }>>`
            SELECT count(*) AS count FROM document_processing_jobs
            WHERE tenant_id = ${candidate.tenant_id}::uuid AND status = 'running'`;
          if (Number(running?.count ?? 0) >= concurrency) continue;

          const rows = await tx.$queryRaw<
            Array<{
              id: string;
              tenant_id: string;
              attachment_id: string;
              actor_user_id: string;
              source_content_sha256: string;
              extractor_version: string;
              processing_profile: string;
              request_hash: string;
              attempt_token: string;
              lease_expires_at: Date;
              deadline_at: Date;
              attempts: number;
              max_attempts: number;
            }>
          >`
            UPDATE document_processing_jobs j
            SET status = 'running',
                attempt_token = gen_random_uuid(),
                lease_owner = ${input.workerId},
                lease_expires_at = LEAST(
                  j.deadline_at,
                  clock_timestamp() + make_interval(secs => ${leaseSeconds})
                ),
                attempts = j.attempts + 1,
                started_at = COALESCE(j.started_at, clock_timestamp()),
                updated_at = clock_timestamp()
            WHERE j.id = ${candidate.id}::uuid
              AND j.status = 'pending'
              AND j.deadline_at > clock_timestamp()
            RETURNING j.id, j.tenant_id, j.attachment_id, j.actor_user_id,
                      j.source_content_sha256, j.extractor_version, j.processing_profile,
                      j.request_hash, j.attempt_token, j.lease_expires_at, j.deadline_at,
                      j.attempts, j.max_attempts`;
          const claimed = rows[0];
          if (!claimed) continue;
          await this.scheduler.markServed([claimed.tenant_id], WORK_CLASS.document, tx);
          return {
            jobId: claimed.id,
            tenantId: claimed.tenant_id,
            attachmentId: claimed.attachment_id,
            actorUserId: claimed.actor_user_id,
            sourceContentSha256: claimed.source_content_sha256,
            extractorVersion: claimed.extractor_version,
            processingProfile: claimed.processing_profile,
            requestHash: claimed.request_hash,
            attemptToken: claimed.attempt_token,
            leaseExpiresAt: claimed.lease_expires_at,
            deadlineAt: claimed.deadline_at,
            attempts: claimed.attempts,
            maxAttempts: claimed.max_attempts,
          } satisfies DocumentJobClaim;
        }
        return null;
      },
      { timeout: 15_000 },
    );
  }

  /** Extends only a live lease of the same attempt; never the absolute deadline. */
  async renewLease(input: {
    jobId: string;
    attemptToken: string;
    leaseSeconds?: number;
  }): Promise<boolean> {
    const leaseSeconds = input.leaseSeconds ?? DOCUMENT_LIMITS.leaseSeconds;
    const updated = await this.prisma.$executeRaw`
      UPDATE document_processing_jobs
      SET lease_expires_at = LEAST(
            deadline_at,
            clock_timestamp() + make_interval(secs => ${leaseSeconds})
          ),
          updated_at = clock_timestamp()
      WHERE id = ${input.jobId}::uuid
        AND status = 'running'
        AND attempt_token = ${input.attemptToken}::uuid
        AND lease_expires_at > clock_timestamp()`;
    return updated === 1;
  }

  /**
   * Expires abandoned leases. A job with a confirmed result is settled as
   * succeeded instead of being re-run; otherwise it becomes pending again
   * until max attempts, then fails. No generic `uncertain` state is used for a
   * parser failure.
   */
  async recoverExpired(options: { maxAttempts: number; limit?: number }): Promise<{
    recovered: number;
    failed: number;
    confirmed: number;
  }> {
    return this.prisma.$transaction(
      async (tx) => {
        const expired = await tx.$queryRaw<
          Array<{ id: string; attempts: number; max_attempts: number; has_result: boolean }>
        >`
          SELECT j.id, j.attempts, j.max_attempts,
                 EXISTS (SELECT 1 FROM document_processing_results r WHERE r.job_id = j.id)
                   AS has_result
          FROM document_processing_jobs j
          WHERE j.status = 'running' AND j.lease_expires_at <= clock_timestamp()
          ORDER BY j.lease_expires_at ASC
          FOR UPDATE OF j SKIP LOCKED
          LIMIT ${options.limit ?? 20}`;
        let recovered = 0;
        let failed = 0;
        let confirmed = 0;
        for (const job of expired) {
          if (job.has_result) {
            await tx.$executeRaw`
              UPDATE document_processing_jobs
              SET status = 'succeeded', stop_reason = 'completed',
                  lease_owner = NULL, lease_expires_at = NULL,
                  finished_at = COALESCE(finished_at, clock_timestamp()),
                  updated_at = clock_timestamp()
              WHERE id = ${job.id}::uuid AND status = 'running'`;
            confirmed += 1;
            continue;
          }
          if (job.attempts >= job.max_attempts || job.attempts >= options.maxAttempts) {
            await tx.$executeRaw`
              UPDATE document_processing_jobs
              SET status = 'failed', stop_reason = 'lease_expired',
                  last_error_code = 'document_lease_expired',
                  lease_owner = NULL, lease_expires_at = NULL,
                  finished_at = clock_timestamp(), updated_at = clock_timestamp()
              WHERE id = ${job.id}::uuid AND status = 'running'`;
            failed += 1;
            continue;
          }
          await tx.$executeRaw`
            UPDATE document_processing_jobs
            SET status = 'pending', attempt_token = NULL,
                lease_owner = NULL, lease_expires_at = NULL,
                next_attempt_at = clock_timestamp()
                  + make_interval(secs => LEAST(300, 5 * power(2, attempts))),
                last_error_code = 'document_lease_expired',
                updated_at = clock_timestamp()
            WHERE id = ${job.id}::uuid AND status = 'running'`;
          recovered += 1;
        }
        return { recovered, failed, confirmed };
      },
      { timeout: 15_000 },
    );
  }

  /** Terminal failure for work whose absolute deadline passed. */
  async expireDeadlines(limit = 20): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE document_processing_jobs
      SET status = 'failed', stop_reason = 'deadline_exceeded',
          last_error_code = 'document_deadline_exceeded',
          lease_owner = NULL, lease_expires_at = NULL,
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id IN (
        SELECT id FROM document_processing_jobs
        WHERE status IN ('pending', 'running') AND deadline_at <= clock_timestamp()
        ORDER BY deadline_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      AND status IN ('pending', 'running')
      RETURNING id`;
    return rows.length;
  }

  /**
   * Fenced settlement. A stale worker (old token) updates zero rows and can
   * never overwrite a confirmed result.
   */
  async settle(input: {
    jobId: string;
    attemptToken: string;
    settlement: DocumentSettlement;
  }): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        const job = await tx.documentProcessingJob.findFirst({
          where: { id: input.jobId, status: 'running', attemptToken: input.attemptToken },
          select: { id: true, tenantId: true, attachmentId: true, sourceContentSha256: true, extractorVersion: true },
        });
        if (!job) return false;

        const terminal =
          input.settlement.status === 'succeeded'
            ? 'succeeded'
            : input.settlement.status;
        const updated = await tx.documentProcessingJob.updateMany({
          where: { id: job.id, status: 'running', attemptToken: input.attemptToken },
          data: {
            status: terminal as DocumentProcessingStatus,
            stopReason:
              input.settlement.status === 'succeeded'
                ? 'completed'
                : input.settlement.stopReason,
            lastErrorCode:
              input.settlement.status === 'succeeded' ? null : input.settlement.errorCode,
            leaseOwner: null,
            leaseExpiresAt: null,
            finishedAt: new Date(),
            updatedAt: new Date(),
          },
        });
        if (updated.count !== 1) return false;

        if (input.settlement.status !== 'succeeded') return true;
        const result = input.settlement.result;
        const created = await tx.documentProcessingResult.create({
          data: {
            tenantId: job.tenantId,
            jobId: job.id,
            attachmentId: job.attachmentId,
            sourceContentSha256: job.sourceContentSha256,
            extractorVersion: job.extractorVersion,
            extractionMethod: result.extractionMethod,
            documentClass: result.documentClass,
            pageCount: result.pageCount,
            normalizedTextSha256: result.normalizedTextSha256,
            normalizedTextBytes: result.normalizedTextBytes,
            warnings: result.warnings as Prisma.InputJsonValue,
            quality: result.quality as Prisma.InputJsonValue,
            resultHash: result.resultHash,
          },
          select: { id: true },
        });
        await tx.documentProcessingPage.createMany({
          data: result.pages.map((page) => ({
            tenantId: job.tenantId,
            resultId: created.id,
            pageNumber: page.pageNumber,
            extractionMethod: page.extractionMethod,
            text: page.text,
            textSha256: page.textSha256,
            charCount: page.charCount,
            warnings: page.warnings as Prisma.InputJsonValue,
            quality: page.quality as Prisma.InputJsonValue,
          })),
        });
        return true;
      },
      { timeout: 15_000 },
    );
  }

  /** Releases a claimed job for a bounded retry; the attempt is kept as evidence. */
  async releaseForRetry(input: {
    jobId: string;
    attemptToken: string;
    errorCode: string;
    delayMs: number;
  }): Promise<boolean> {
    const updated = await this.prisma.documentProcessingJob.updateMany({
      where: { id: input.jobId, status: 'running', attemptToken: input.attemptToken },
      data: {
        status: 'pending',
        attemptToken: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        nextAttemptAt: new Date(Date.now() + Math.max(0, input.delayMs)),
        lastErrorCode: input.errorCode,
        updatedAt: new Date(),
      },
    });
    return updated.count === 1;
  }

  /** Cancels pending/running work; a confirmed result is never reversed. */
  async cancel(input: { tenantId: string; jobId: string }): Promise<
    | { kind: 'cancelled'; job: DocumentJobView }
    | { kind: 'already_cancelled'; job: DocumentJobView }
    | { kind: 'terminal'; job: DocumentJobView }
    | { kind: 'not_found' }
  > {
    return this.prisma.$transaction(async (tx) => {
      const job = await tx.documentProcessingJob.findFirst({
        where: { id: input.jobId, tenantId: input.tenantId },
        select: { id: true, status: true, result: { select: { id: true } } },
      });
      if (!job) return { kind: 'not_found' } as const;
      if (job.status === 'cancelled') {
        const view = await tx.documentProcessingJob.findFirstOrThrow({
          where: { id: job.id, tenantId: input.tenantId },
          select: DOCUMENT_JOB_SELECT,
        });
        return { kind: 'already_cancelled', job: view } as const;
      }
      if (job.status !== 'pending' && job.status !== 'running') {
        const view = await tx.documentProcessingJob.findFirstOrThrow({
          where: { id: job.id, tenantId: input.tenantId },
          select: DOCUMENT_JOB_SELECT,
        });
        return { kind: 'terminal', job: view } as const;
      }
      if (job.result) {
        const view = await tx.documentProcessingJob.findFirstOrThrow({
          where: { id: job.id, tenantId: input.tenantId },
          select: DOCUMENT_JOB_SELECT,
        });
        return { kind: 'terminal', job: view } as const;
      }
      await tx.documentProcessingJob.update({
        where: { id: job.id },
        data: {
          status: 'cancelled',
          stopReason: 'cancelled_by_actor',
          lastErrorCode: 'document_cancelled',
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const view = await tx.documentProcessingJob.findFirstOrThrow({
        where: { id: job.id, tenantId: input.tenantId },
        select: DOCUMENT_JOB_SELECT,
      });
      return { kind: 'cancelled', job: view } as const;
    });
  }

  /** Authorized read for a future workflow consumer; no HTTP surface exposes it. */
  async readResultPages(
    tenantId: string,
    resultId: string,
  ): Promise<
    Array<{
      pageNumber: number;
      extractionMethod: DocumentExtractionMethod;
      text: string;
      textSha256: string;
      charCount: number;
      warnings: Prisma.JsonValue;
      quality: Prisma.JsonValue;
    }>
  > {
    return this.prisma.documentProcessingPage.findMany({
      where: { tenantId, resultId },
      orderBy: { pageNumber: 'asc' },
      select: {
        pageNumber: true,
        extractionMethod: true,
        text: true,
        textSha256: true,
        charCount: true,
        warnings: true,
        quality: true,
      },
    });
  }
}
