import { Prisma, type DocumentExtractionMethod } from '@prisma/client';
import type { PrismaService } from '../prisma.service';
import { TenantWorkScheduler } from '../concurrency/tenant-work-scheduler.service';
import { WORK_CLASS } from '../concurrency/work-class';
import { STRUCTURED_EXTRACTION_LIMITS } from './structured-extraction.contract';
import type { JsonScalar, ValidatedExtractionField } from './extraction-field.contract';

export interface StructuredClaim {
  jobId: string;
  tenantId: string;
  sourceResultId: string;
  attachmentId: string;
  actorUserId: string;
  correlationId: string;
  sourceContentSha256: string;
  schemaId: string;
  schemaVersion: number;
  schemaDigest: string;
  requestHash: string;
  extractorId: string;
  extractorVersion: string;
  attemptToken: string;
  leaseExpiresAt: Date;
  deadlineAt: Date;
  attempts: number;
  maxAttempts: number;
}

export interface StructuredResultInput {
  classification: string;
  status: 'succeeded' | 'partial' | 'rejected' | 'uncertain';
  warnings: string[];
  resultHash: string;
  fields: ValidatedExtractionField[];
}

export type StructuredSettlement =
  | { status: 'succeeded'; result: StructuredResultInput }
  | { status: 'blocked' | 'failed' | 'revoked'; stopReason: string; errorCode: string };

export interface SourceResultView {
  id: string;
  tenantId: string;
  jobId: string;
  attachmentId: string;
  sourceContentSha256: string;
  extractorVersion: string;
  normalizedTextSha256: string;
  pageCount: number;
  jobStatus: string;
}

export interface SourcePageView {
  id: string;
  pageNumber: number;
  text: string;
  textSha256: string;
  extractionMethod: DocumentExtractionMethod;
}

export const STRUCTURED_JOB_SELECT = {
  id: true,
  tenantId: true,
  sourceResultId: true,
  attachmentId: true,
  schemaId: true,
  schemaVersion: true,
  schemaDigest: true,
  extractorId: true,
  extractorVersion: true,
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
      classification: true,
      status: true,
      schemaId: true,
      schemaVersion: true,
      schemaDigest: true,
      fieldCount: true,
      reviewRequiredCount: true,
      warnings: true,
      resultHash: true,
      createdAt: true,
    },
  },
} as const;

export type StructuredJobView = Prisma.StructuredExtractionJobGetPayload<{
  select: typeof STRUCTURED_JOB_SELECT;
}>;

export const STRUCTURED_RESULT_DETAIL_SELECT = {
  id: true,
  tenantId: true,
  jobId: true,
  sourceResultId: true,
  sourceContentSha256: true,
  schemaId: true,
  schemaVersion: true,
  schemaDigest: true,
  extractorId: true,
  extractorVersion: true,
  classification: true,
  status: true,
  fieldCount: true,
  reviewRequiredCount: true,
  warnings: true,
  resultHash: true,
  createdAt: true,
  fields: {
    orderBy: { fieldName: 'asc' },
    select: {
      id: true,
      fieldName: true,
      fieldType: true,
      state: true,
      value: true,
      normalizedValue: true,
      provenance: true,
      sensitive: true,
      reviewRequired: true,
      reviewReason: true,
      warnings: true,
      decidedAt: true,
      decisionReason: true,
      decisionValue: true,
      decisionNormalizedValue: true,
      evidence: {
        orderBy: { pageNumber: 'asc' },
        select: {
          pageId: true,
          pageNumber: true,
          startOffset: true,
          endOffset: true,
          quoteSha256: true,
          normalizationVersion: true,
        },
      },
    },
  },
} as const;

export type StructuredResultDetailView = Prisma.StructuredExtractionResultGetPayload<{
  select: typeof STRUCTURED_RESULT_DETAIL_SELECT;
}>;

const toJson = (value: JsonScalar | undefined): Prisma.InputJsonValue | typeof Prisma.DbNull => {
  if (value === undefined || value === null) return Prisma.DbNull;
  return value as Prisma.InputJsonValue;
};

export class StructuredExtractionRepository {
  private readonly scheduler: TenantWorkScheduler;

  constructor(private readonly prisma: PrismaService) {
    this.scheduler = new TenantWorkScheduler(prisma);
  }

  findByIdentity(tenantId: string, idempotencyKey: string): Promise<StructuredJobView | null> {
    return this.prisma.structuredExtractionJob.findFirst({
      where: { tenantId, idempotencyKey },
      select: STRUCTURED_JOB_SELECT,
    });
  }

  findActiveConflict(
    tenantId: string,
    sourceResultId: string,
  ): Promise<{ id: string; idempotencyKey: string } | null> {
    return this.prisma.structuredExtractionJob.findFirst({
      where: {
        tenantId,
        sourceResultId,
        status: { in: ['pending', 'running'] },
      },
      select: { id: true, idempotencyKey: true },
    });
  }

  countActive(tenantId: string): Promise<number> {
    return this.prisma.structuredExtractionJob.count({
      where: { tenantId, status: { in: ['pending', 'running'] } },
    });
  }

  create(input: {
    tenantId: string;
    sourceResultId: string;
    attachmentId: string;
    actorUserId: string;
    correlationId: string;
    sourceContentSha256: string;
    schemaId: string;
    schemaVersion: number;
    schemaDigest: string;
    extractorId: string;
    extractorVersion: string;
    configurationHash: string;
    requestHash: string;
    idempotencyKey: string;
    deadlineAt: Date;
    maxAttempts?: number;
  }): Promise<StructuredJobView> {
    return this.prisma.structuredExtractionJob.create({
      data: {
        ...input,
        maxAttempts: input.maxAttempts ?? STRUCTURED_EXTRACTION_LIMITS.maxAttempts,
      },
      select: STRUCTURED_JOB_SELECT,
    });
  }

  findForTenant(tenantId: string, jobId: string): Promise<StructuredJobView | null> {
    return this.prisma.structuredExtractionJob.findFirst({
      where: { id: jobId, tenantId },
      select: STRUCTURED_JOB_SELECT,
    });
  }

  findResultForTenant(tenantId: string, resultId: string): Promise<StructuredResultDetailView | null> {
    return this.prisma.structuredExtractionResult.findFirst({
      where: { id: resultId, tenantId },
      select: STRUCTURED_RESULT_DETAIL_SELECT,
    });
  }

  /** Rebuilds the source chain from rows; a fixture or foreign result is absent. */
  async readSourceResult(tenantId: string, sourceResultId: string): Promise<SourceResultView | null> {
    const result = await this.prisma.documentProcessingResult.findFirst({
      where: { id: sourceResultId, tenantId },
      select: {
        id: true,
        tenantId: true,
        jobId: true,
        attachmentId: true,
        sourceContentSha256: true,
        extractorVersion: true,
        normalizedTextSha256: true,
        pageCount: true,
        job: { select: { status: true, tenantId: true } },
      },
    });
    if (!result || result.job.tenantId !== tenantId) return null;
    return {
      id: result.id,
      tenantId: result.tenantId,
      jobId: result.jobId,
      attachmentId: result.attachmentId,
      sourceContentSha256: result.sourceContentSha256,
      extractorVersion: result.extractorVersion,
      normalizedTextSha256: result.normalizedTextSha256,
      pageCount: result.pageCount,
      jobStatus: result.job.status,
    };
  }

  readSourcePages(tenantId: string, sourceResultId: string): Promise<SourcePageView[]> {
    return this.prisma.documentProcessingPage.findMany({
      where: { tenantId, resultId: sourceResultId },
      orderBy: { pageNumber: 'asc' },
      select: { id: true, pageNumber: true, text: true, textSha256: true, extractionMethod: true },
    });
  }

  /** Exclusive claim with the same advisory serialization and fairness class. */
  async claimNext(input: {
    workerId: string;
    leaseSeconds?: number;
    concurrency?: number;
  }): Promise<StructuredClaim | null> {
    const leaseSeconds = input.leaseSeconds ?? STRUCTURED_EXTRACTION_LIMITS.leaseSeconds;
    const concurrency = input.concurrency ?? STRUCTURED_EXTRACTION_LIMITS.tenantConcurrency;
    return this.prisma.$transaction(
      async (tx) => {
        const candidates = await tx.$queryRaw<Array<{ id: string; tenant_id: string }>>`
          SELECT j.id, j.tenant_id
          FROM structured_extraction_jobs j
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
            SELECT count(*) AS count FROM structured_extraction_jobs
            WHERE tenant_id = ${candidate.tenant_id}::uuid AND status = 'running'`;
          if (Number(running?.count ?? 0) >= concurrency) continue;

          const rows = await tx.$queryRaw<
            Array<{
              id: string;
              tenant_id: string;
              source_result_id: string;
              attachment_id: string;
              actor_user_id: string;
              correlation_id: string;
              source_content_sha256: string;
              schema_id: string;
              schema_version: number;
              schema_digest: string;
              request_hash: string;
              extractor_id: string;
              extractor_version: string;
              attempt_token: string;
              lease_expires_at: Date;
              deadline_at: Date;
              attempts: number;
              max_attempts: number;
            }>
          >`
            UPDATE structured_extraction_jobs j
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
            RETURNING j.id, j.tenant_id, j.source_result_id, j.attachment_id, j.actor_user_id,
                      j.correlation_id, j.source_content_sha256, j.schema_id, j.schema_version, j.schema_digest,
                      j.request_hash, j.extractor_id, j.extractor_version, j.attempt_token, j.lease_expires_at,
                      j.deadline_at, j.attempts, j.max_attempts`;
          const claimed = rows[0];
          if (!claimed) continue;
          await this.scheduler.markServed([claimed.tenant_id], WORK_CLASS.document, tx);
          return {
            jobId: claimed.id,
            tenantId: claimed.tenant_id,
            sourceResultId: claimed.source_result_id,
            attachmentId: claimed.attachment_id,
            actorUserId: claimed.actor_user_id,
            correlationId: claimed.correlation_id,
            sourceContentSha256: claimed.source_content_sha256,
            schemaId: claimed.schema_id,
            schemaVersion: claimed.schema_version,
            schemaDigest: claimed.schema_digest,
            requestHash: claimed.request_hash,
            extractorId: claimed.extractor_id,
            extractorVersion: claimed.extractor_version,
            attemptToken: claimed.attempt_token,
            leaseExpiresAt: claimed.lease_expires_at,
            deadlineAt: claimed.deadline_at,
            attempts: claimed.attempts,
            maxAttempts: claimed.max_attempts,
          } satisfies StructuredClaim;
        }
        return null;
      },
      { timeout: 15_000 },
    );
  }

  async renewLease(input: {
    jobId: string;
    attemptToken: string;
    leaseSeconds?: number;
  }): Promise<boolean> {
    const leaseSeconds = input.leaseSeconds ?? STRUCTURED_EXTRACTION_LIMITS.leaseSeconds;
    const updated = await this.prisma.$executeRaw`
      UPDATE structured_extraction_jobs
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
   * Recovers expired leases without ever re-invoking a possibly executed
   * attempt.
   *
   * Decision sources (all durable, same transaction):
   *  - a persisted StructuredExtractionResult that matches the job pins is
   *    adopted (no provider call);
   *  - any dispatched attempt or non-authorized/denied binding is contained as
   *    uncertain/unrecoverable (holds preserved);
   *  - only a crash before the fence (no binding, or binding authorized/denied
   *    without an attempt row) is safe to retry.
   */
  async recoverExpired(options: { maxAttempts: number; limit?: number }): Promise<{
    recovered: number;
    failed: number;
    confirmed: number;
    contained: number;
  }> {
    return this.prisma.$transaction(
      async (tx) => {
        const expired = await tx.$queryRaw<
          Array<{
            id: string;
            attempts: number;
            max_attempts: number;
            has_result: boolean;
            binding_status: string | null;
            attempt_outcome: string | null;
          }>
        >`
          SELECT j.id, j.attempts, j.max_attempts,
                 EXISTS (SELECT 1 FROM structured_extraction_results r WHERE r.job_id = j.id)
                   AS has_result,
                 b.status::text AS binding_status,
                 a.outcome AS attempt_outcome
          FROM structured_extraction_jobs j
          LEFT JOIN LATERAL (
            SELECT status FROM external_effect_bindings
            WHERE tenant_id = j.tenant_id
              AND effect_kind::text = 'structured_extraction_job'
              AND effect_id = j.id
            ORDER BY attempt_ordinal DESC, created_at DESC
            LIMIT 1
          ) b ON TRUE
          LEFT JOIN LATERAL (
            SELECT outcome FROM structured_extraction_dispatch_attempts
            WHERE tenant_id = j.tenant_id AND job_id = j.id
            ORDER BY attempt_ordinal DESC
            LIMIT 1
          ) a ON TRUE
          WHERE j.status = 'running' AND j.lease_expires_at <= clock_timestamp()
          ORDER BY j.lease_expires_at ASC
          FOR UPDATE OF j SKIP LOCKED
          LIMIT ${options.limit ?? 20}`;
        let recovered = 0;
        let failed = 0;
        let confirmed = 0;
        let contained = 0;
        for (const job of expired) {
          if (job.has_result) {
            // Adoption requires the result to be pinned to the same tenant,
            // source, schema and extractor as the job. A stray result under the
            // same job id is an integrity incident, not adoptable evidence.
            const [integrity] = await tx.$queryRaw<Array<{ matches: boolean }>>`
              SELECT EXISTS (
                SELECT 1
                FROM structured_extraction_results r
                JOIN structured_extraction_jobs j ON j.id = r.job_id AND j.tenant_id = r.tenant_id
                WHERE j.id = ${job.id}::uuid
                  AND r.tenant_id = j.tenant_id
                  AND r.source_result_id = j.source_result_id
                  AND r.attachment_id = j.attachment_id
                  AND r.source_content_sha256 = j.source_content_sha256
                  AND r.schema_id = j.schema_id
                  AND r.schema_version = j.schema_version
                  AND r.schema_digest = j.schema_digest
                  AND r.extractor_id = j.extractor_id
                  AND r.extractor_version = j.extractor_version
              ) AS matches`;
            if (integrity?.matches) {
              await tx.$executeRaw`
                UPDATE structured_extraction_jobs
                SET status = 'succeeded', stop_reason = 'completed',
                    lease_owner = NULL, lease_expires_at = NULL,
                    finished_at = COALESCE(finished_at, clock_timestamp()),
                    updated_at = clock_timestamp()
                WHERE id = ${job.id}::uuid AND status = 'running'`;
              confirmed += 1;
            } else {
              await tx.$executeRaw`
                UPDATE structured_extraction_jobs
                SET status = 'failed', stop_reason = 'result_integrity_mismatch',
                    last_error_code = 'extraction_result_integrity_mismatch',
                    lease_owner = NULL, lease_expires_at = NULL,
                    finished_at = clock_timestamp(), updated_at = clock_timestamp()
                WHERE id = ${job.id}::uuid AND status = 'running'`;
              failed += 1;
            }
            continue;
          }

          const possiblyInvoked =
            job.attempt_outcome !== null ||
            (job.binding_status !== null &&
              job.binding_status !== 'authorized' &&
              job.binding_status !== 'denied');
          if (possiblyInvoked) {
            const consumed =
              job.binding_status === 'confirmed' ||
              job.attempt_outcome === 'confirmed' ||
              job.attempt_outcome === 'semantic_rejected';
            await tx.$executeRaw`
              UPDATE structured_extraction_jobs
              SET status = 'failed',
                  stop_reason = ${consumed ? 'result_unrecoverable' : 'invocation_uncertain'},
                  last_error_code = ${consumed
                    ? 'extraction_result_unrecoverable'
                    : 'extraction_provider_uncertain'},
                  lease_owner = NULL, lease_expires_at = NULL,
                  finished_at = clock_timestamp(), updated_at = clock_timestamp()
              WHERE id = ${job.id}::uuid AND status = 'running'`;
            contained += 1;
            continue;
          }

          if (job.attempts >= job.max_attempts || job.attempts >= options.maxAttempts) {
            await tx.$executeRaw`
              UPDATE structured_extraction_jobs
              SET status = 'failed', stop_reason = 'lease_expired',
                  last_error_code = 'extraction_lease_expired',
                  lease_owner = NULL, lease_expires_at = NULL,
                  finished_at = clock_timestamp(), updated_at = clock_timestamp()
              WHERE id = ${job.id}::uuid AND status = 'running'`;
            failed += 1;
            continue;
          }
          await tx.$executeRaw`
            UPDATE structured_extraction_jobs
            SET status = 'pending', attempt_token = NULL,
                lease_owner = NULL, lease_expires_at = NULL,
                next_attempt_at = clock_timestamp()
                  + make_interval(secs => LEAST(300, 5 * power(2, attempts))),
                last_error_code = 'extraction_lease_expired',
                updated_at = clock_timestamp()
            WHERE id = ${job.id}::uuid AND status = 'running'`;
          recovered += 1;
        }
        return { recovered, failed, confirmed, contained };
      },
      { timeout: 15_000 },
    );
  }

  async expireDeadlines(limit = 20): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE structured_extraction_jobs
      SET status = 'failed', stop_reason = 'deadline_exceeded',
          last_error_code = 'extraction_deadline_exceeded',
          lease_owner = NULL, lease_expires_at = NULL,
          finished_at = clock_timestamp(), updated_at = clock_timestamp()
      WHERE id IN (
        SELECT id FROM structured_extraction_jobs
        WHERE status IN ('pending', 'running') AND deadline_at <= clock_timestamp()
        ORDER BY deadline_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      AND status IN ('pending', 'running')
      RETURNING id`;
    return rows.length;
  }

  /** Fenced settlement. A stale attempt updates zero rows and writes nothing. */
  async settle(input: {
    jobId: string;
    attemptToken: string;
    settlement: StructuredSettlement;
  }): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        const job = await tx.structuredExtractionJob.findFirst({
          where: { id: input.jobId, status: 'running', attemptToken: input.attemptToken },
          select: {
            id: true,
            tenantId: true,
            sourceResultId: true,
            attachmentId: true,
            sourceContentSha256: true,
            schemaId: true,
            schemaVersion: true,
            schemaDigest: true,
            extractorId: true,
            extractorVersion: true,
          },
        });
        if (!job) return false;

        const terminal = input.settlement.status;
        const updated = await tx.structuredExtractionJob.updateMany({
          where: { id: job.id, status: 'running', attemptToken: input.attemptToken },
          data: {
            status: terminal,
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
        const created = await tx.structuredExtractionResult.create({
          data: {
            tenantId: job.tenantId,
            jobId: job.id,
            sourceResultId: job.sourceResultId,
            attachmentId: job.attachmentId,
            sourceContentSha256: job.sourceContentSha256,
            schemaId: job.schemaId,
            schemaVersion: job.schemaVersion,
            schemaDigest: job.schemaDigest,
            extractorId: job.extractorId,
            extractorVersion: job.extractorVersion,
            classification: result.classification,
            status: result.status,
            fieldCount: result.fields.length,
            reviewRequiredCount: result.fields.filter((field) => field.reviewRequired).length,
            warnings: result.warnings as Prisma.InputJsonValue,
            resultHash: result.resultHash,
          },
          select: { id: true },
        });

        for (const field of result.fields) {
          const fieldRow = await tx.structuredExtractionField.create({
            data: {
              tenantId: job.tenantId,
              resultId: created.id,
              fieldName: field.field,
              fieldType: field.type,
              state: field.state,
              value: toJson(field.value),
              normalizedValue: toJson(field.normalizedValue),
              provenance: field.provenance as unknown as Prisma.InputJsonValue,
              sensitive: field.sensitive,
              reviewRequired: field.reviewRequired,
              reviewReason: field.reviewReason,
              warnings: field.warnings as Prisma.InputJsonValue,
            },
            select: { id: true },
          });
          if (field.evidence.length > 0) {
            await tx.structuredExtractionFieldEvidence.createMany({
              data: field.evidence.map((evidence) => ({
                tenantId: job.tenantId,
                resultId: created.id,
                fieldId: fieldRow.id,
                pageId: evidence.pageId,
                pageNumber: evidence.pageNumber,
                sourceContentSha256: job.sourceContentSha256,
                normalizedTextSha256: evidence.normalizedTextSha256,
                startOffset: evidence.startOffset,
                endOffset: evidence.endOffset,
                quoteSha256: evidence.quoteSha256,
                normalizationVersion: evidence.normalizationVersion,
              })),
            });
          }
        }
        return true;
      },
      { timeout: 15_000 },
    );
  }

  async releaseForRetry(input: {
    jobId: string;
    attemptToken: string;
    errorCode: string;
    delayMs: number;
  }): Promise<boolean> {
    const updated = await this.prisma.structuredExtractionJob.updateMany({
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

  async cancel(input: { tenantId: string; jobId: string }): Promise<
    | { kind: 'cancelled'; job: StructuredJobView }
    | { kind: 'already_cancelled'; job: StructuredJobView }
    | { kind: 'terminal'; job: StructuredJobView }
    | { kind: 'not_found' }
  > {
    return this.prisma.$transaction(async (tx) => {
      const job = await tx.structuredExtractionJob.findFirst({
        where: { id: input.jobId, tenantId: input.tenantId },
        select: { id: true, status: true, result: { select: { id: true } } },
      });
      if (!job) return { kind: 'not_found' } as const;
      if (job.status === 'cancelled') {
        const view = await tx.structuredExtractionJob.findFirstOrThrow({
          where: { id: job.id, tenantId: input.tenantId },
          select: STRUCTURED_JOB_SELECT,
        });
        return { kind: 'already_cancelled', job: view } as const;
      }
      if (job.status !== 'pending' && job.status !== 'running') {
        const view = await tx.structuredExtractionJob.findFirstOrThrow({
          where: { id: job.id, tenantId: input.tenantId },
          select: STRUCTURED_JOB_SELECT,
        });
        return { kind: 'terminal', job: view } as const;
      }
      if (job.result) {
        const view = await tx.structuredExtractionJob.findFirstOrThrow({
          where: { id: job.id, tenantId: input.tenantId },
          select: STRUCTURED_JOB_SELECT,
        });
        return { kind: 'terminal', job: view } as const;
      }
      await tx.structuredExtractionJob.update({
        where: { id: job.id },
        data: {
          status: 'cancelled',
          stopReason: 'cancelled_by_actor',
          lastErrorCode: 'extraction_cancelled',
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const view = await tx.structuredExtractionJob.findFirstOrThrow({
        where: { id: job.id, tenantId: input.tenantId },
        select: STRUCTURED_JOB_SELECT,
      });
      return { kind: 'cancelled', job: view } as const;
    });
  }

  /** Human confirmation of one field; it never grants commercial authority. */
  async confirmField(input: {
    tenantId: string;
    resultId: string;
    fieldName: string;
    actorUserId: string;
    reason: string;
    decisionValue?: JsonScalar;
    decisionNormalizedValue?: JsonScalar;
  }): Promise<
    | { kind: 'confirmed' }
    | { kind: 'already_confirmed' }
    | { kind: 'not_confirmable'; state: string }
    | { kind: 'not_found' }
  > {
    return this.prisma.$transaction(async (tx) => {
      const field = await tx.structuredExtractionField.findFirst({
        where: {
          tenantId: input.tenantId,
          resultId: input.resultId,
          fieldName: input.fieldName,
        },
        select: { id: true, state: true, value: true, normalizedValue: true },
      });
      if (!field) return { kind: 'not_found' } as const;
      if (field.state === 'confirmed') return { kind: 'already_confirmed' } as const;
      if (!['candidate', 'validated', 'ambiguous', 'contradictory'].includes(field.state)) {
        return { kind: 'not_confirmable', state: field.state } as const;
      }
      // Conditional update: two concurrent confirmations cannot both win.
      // PostgreSQL re-evaluates the predicate after the row lock is released,
      // so the loser observes `decided_at` and changes nothing.
      const updated = await tx.structuredExtractionField.updateMany({
        where: {
          id: field.id,
          decidedAt: null,
          state: { in: ['candidate', 'validated', 'ambiguous', 'contradictory'] },
        },
        data: {
          state: 'confirmed',
          decidedByUserId: input.actorUserId,
          decidedAt: new Date(),
          decisionReason: input.reason,
          decisionValue: toJson(input.decisionValue),
          decisionNormalizedValue: toJson(input.decisionNormalizedValue),
        },
      });
      if (updated.count === 1) return { kind: 'confirmed' } as const;
      const current = await tx.structuredExtractionField.findUnique({
        where: { id: field.id },
        select: { state: true },
      });
      return current?.state === 'confirmed'
        ? ({ kind: 'already_confirmed' } as const)
        : ({ kind: 'not_confirmable', state: current?.state ?? 'missing' } as const);
    });
  }
}
