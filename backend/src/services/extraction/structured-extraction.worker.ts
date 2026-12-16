import { TenantMembershipStatus } from '@prisma/client';
import { env } from '../../config/env.config';
import { createStructuredLogger, type StructuredLogger } from '../../utils/structured-logger';
import {
  resolveTenantMemberAuthorization,
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { TENANT_CAPABILITY } from '../tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';
import type { PrismaService } from '../prisma.service';
import {
  STRUCTURED_EXTRACTION_LIMITS,
  StructuredExtractionError,
  extractionRetryable,
} from './structured-extraction.contract';
import {
  StructuredExtractionRepository,
  type StructuredClaim,
} from './structured-extraction.repository';
import {
  computeExtractionResultHash,
  ExtractionOutputRejected,
  parseProviderOutput,
  summarizeFields,
  validateExtractionFields,
  verifyPersistedPages,
} from './extraction-output.validator';
import type { ExtractionSchemaRegistry } from './extraction-schema.registry';
import { pinExtractionSchema } from './extraction-schema.contract';
import type {
  ExtractionProviderInput,
  ExtractionProviderOutcome,
  StructuredExtractionProvider,
} from './extraction-provider.port';
import type { FieldProvenance } from './extraction-field.contract';
import type { AuthorizedStructuredExtractionProvider } from './authorized-extraction-provider.port';

export type StructuredWorkerOutcome =
  | { kind: 'idle' }
  | { kind: 'succeeded'; jobId: string; tenantId: string; resultId?: string }
  | { kind: 'blocked'; jobId: string; tenantId: string; code: string }
  | { kind: 'failed'; jobId: string; tenantId: string; code: string }
  | { kind: 'revoked'; jobId: string; tenantId: string }
  | { kind: 'retry'; jobId: string; tenantId: string; code: string }
  | { kind: 'stale'; jobId: string; tenantId: string };

export interface StructuredExtractionWorkerDeps {
  prisma: PrismaService;
  provider: StructuredExtractionProvider;
  /**
   * Phase 2.8F.5.4.1 - authority-carrying adapter. When present it replaces the
   * narrow provider call; production still constructs neither it nor a real
   * provider by default.
   */
  authorizedProvider?: AuthorizedStructuredExtractionProvider;
  registry: ExtractionSchemaRegistry;
  capabilities?: Pick<TenantCapabilityService, 'isEnabledForTenant'>;
  gate?: () => boolean;
  workerId: string;
  leaseSeconds?: number;
  concurrency?: number;
  maxAttempts?: number;
  repository?: StructuredExtractionRepository;
  logger?: StructuredLogger;
  heartbeatIntervalMs?: number;
  heartbeatEnabled?: boolean;
  providerTimeoutMs?: number;
}

async function withProviderTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('structured_extraction_timeout'));
    }, timeoutMs);
    timer.unref?.();
  });
  const running = operation(controller.signal);
  running.catch(() => undefined);
  try {
    return await Promise.race([running, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Durable semantic extraction worker.
 *
 * It owns no admission authority: it claims one persisted job, rebuilds
 * authority from rows, reads only the job's own source pages, calls a
 * provider that has no tenant/principal/tool/network capability, validates the
 * untrusted output deterministically and settles with a fenced token. No
 * transaction is held while the provider runs.
 */
export class StructuredExtractionWorker {
  private readonly repository: StructuredExtractionRepository;
  private readonly log: StructuredLogger;
  private readonly gate: () => boolean;
  private readonly leaseSeconds: number;
  private readonly maxAttempts: number;

  constructor(private readonly deps: StructuredExtractionWorkerDeps) {
    this.repository = deps.repository ?? new StructuredExtractionRepository(deps.prisma);
    this.log = deps.logger ?? createStructuredLogger('StructuredExtractionWorker');
    this.gate = deps.gate ?? (() => env.TENANT_STRUCTURED_EXTRACTION_ENABLED);
    this.leaseSeconds = deps.leaseSeconds ?? STRUCTURED_EXTRACTION_LIMITS.leaseSeconds;
    this.maxAttempts = deps.maxAttempts ?? STRUCTURED_EXTRACTION_LIMITS.maxAttempts;
  }

  async runOnce(): Promise<StructuredWorkerOutcome> {
    await this.repository.expireDeadlines();
    await this.repository.recoverExpired({ maxAttempts: this.maxAttempts });

    const claim = await this.repository.claimNext({
      workerId: this.deps.workerId,
      leaseSeconds: this.leaseSeconds,
      concurrency: this.deps.concurrency,
    });
    if (!claim) return { kind: 'idle' };

    if (!this.gate()) {
      await this.settle(claim, {
        status: 'revoked',
        stopReason: 'authority_revoked',
        errorCode: 'extraction_gate_disabled',
      });
      return { kind: 'revoked', jobId: claim.jobId, tenantId: claim.tenantId };
    }

    const authority = await this.revalidateAuthority(claim);
    if (!authority.ok) {
      await this.settle(claim, {
        status: authority.kind,
        stopReason: authority.kind === 'revoked' ? 'authority_revoked' : 'extraction_rejected',
        errorCode: authority.code,
      });
      return authority.kind === 'revoked'
        ? { kind: 'revoked', jobId: claim.jobId, tenantId: claim.tenantId }
        : { kind: 'blocked', jobId: claim.jobId, tenantId: claim.tenantId, code: authority.code };
    }

    return this.process(claim);
  }

  private async process(claim: StructuredClaim): Promise<StructuredWorkerOutcome> {
    const heartbeat = this.startHeartbeat(claim);
    let leaseLost = false;
    const stopHeartbeat = (): void => {
      if (heartbeat.timer) clearInterval(heartbeat.timer);
      leaseLost = heartbeat.lost;
    };

    try {
      if (Date.now() >= claim.deadlineAt.getTime()) {
        await this.settle(claim, {
          status: 'failed',
          stopReason: 'deadline_exceeded',
          errorCode: 'extraction_deadline_exceeded',
        });
        return { kind: 'failed', jobId: claim.jobId, tenantId: claim.tenantId, code: 'deadline' };
      }

      const pages = await this.repository.readSourcePages(claim.tenantId, claim.sourceResultId);
      if (pages.length === 0 || pages.length > STRUCTURED_EXTRACTION_LIMITS.maxSourcePages) {
        throw new StructuredExtractionError('extraction_source_pages_invalid', 'blocked');
      }
      const totalBytes = pages.reduce((total, page) => total + Buffer.byteLength(page.text, 'utf8'), 0);
      if (totalBytes > STRUCTURED_EXTRACTION_LIMITS.maxSourceTextBytes) {
        throw new StructuredExtractionError('extraction_source_text_limit_exceeded', 'blocked');
      }
      verifyPersistedPages(pages);

      const schema = this.deps.registry.getPublished(claim.schemaId, claim.schemaVersion);
      if (!schema || schema.digest !== claim.schemaDigest) {
        throw new StructuredExtractionError('extraction_schema_not_available', 'blocked');
      }
      const pinned = pinExtractionSchema(schema);

      const providerInput: ExtractionProviderInput = {
        schema: pinned,
        pages: pages.map((page) => ({
          pageNumber: page.pageNumber,
          text: page.text,
          textSha256: page.textSha256,
        })),
        limits: {
          maxOutputFields: STRUCTURED_EXTRACTION_LIMITS.maxOutputFields,
          maxEvidenceChars: STRUCTURED_EXTRACTION_LIMITS.maxEvidenceChars,
          maxValueChars: STRUCTURED_EXTRACTION_LIMITS.maxValueChars,
          timeoutMs: this.deps.providerTimeoutMs ?? STRUCTURED_EXTRACTION_LIMITS.providerTimeoutMs,
        },
        // Opaque: no tenant, user, role or permission is given to the provider.
        correlationId: claim.correlationId,
      };

      let outcome: ExtractionProviderOutcome;
      try {
        const authorized = this.deps.authorizedProvider;
        outcome = await withProviderTimeout(
          (signal) =>
            authorized
              ? authorized
                  .extractAuthorized(providerInput, {
                    tenantId: claim.tenantId,
                    principal: { kind: 'user', id: claim.actorUserId },
                    credentialOwner: { scope: 'tenant', tenantId: claim.tenantId },
                    jobId: claim.jobId,
                    attemptOrdinal: claim.attempts,
                    attemptToken: claim.attemptToken,
                    correlationId: claim.correlationId,
                    deadlineAt: claim.deadlineAt,
                    schemaDigest: claim.schemaDigest,
                    requestHash: claim.requestHash,
                    adapterVersion: authorized.version,
                    signal,
                  })
                  .then((result) => result.outcome)
              : this.deps.provider.extract(providerInput),
          providerInput.limits.timeoutMs,
        );
      } catch (error) {
        throw extractionRetryable(
          error instanceof Error && error.message === 'structured_extraction_timeout'
            ? 'extraction_provider_timeout'
            : 'extraction_provider_failed',
        );
      }
      if (outcome.kind === 'unavailable') {
        throw new StructuredExtractionError('extraction_provider_unavailable', 'blocked');
      }
      if (outcome.kind === 'failed') {
        throw outcome.retryable
          ? extractionRetryable('extraction_provider_failed')
          : new StructuredExtractionError('extraction_provider_rejected', 'blocked');
      }

      const parsed = parseProviderOutput(
        outcome.output,
        {
          providerId: claim.extractorId,
          providerVersion: claim.extractorVersion,
          schema: pinned,
        },
        {
          maxFields: STRUCTURED_EXTRACTION_LIMITS.maxOutputFields,
          maxValueChars: STRUCTURED_EXTRACTION_LIMITS.maxValueChars,
          maxEvidenceChars: STRUCTURED_EXTRACTION_LIMITS.maxEvidenceChars,
        },
      );

      const provenance: FieldProvenance = {
        extractor: 'ai',
        extractorId: claim.extractorId,
        extractorVersion: claim.extractorVersion,
        confidence: null,
        confidenceSource: 'none',
        calibrated: false,
      };
      const validated = validateExtractionFields({
        schema: pinned,
        parsed,
        pages: pages.map((page) => ({
          id: page.id,
          pageNumber: page.pageNumber,
          text: page.text,
          textSha256: page.textSha256,
          extractionMethod: page.extractionMethod,
        })),
        provenance,
      });
      const summary = summarizeFields(validated.fields);
      const resultHash = computeExtractionResultHash({
        sourceResultId: claim.sourceResultId,
        sourceContentSha256: claim.sourceContentSha256,
        schemaId: claim.schemaId,
        schemaVersion: claim.schemaVersion,
        schemaDigest: claim.schemaDigest,
        extractorId: claim.extractorId,
        extractorVersion: claim.extractorVersion,
        classification: parsed.classification,
        fields: validated.fields,
      });

      stopHeartbeat();
      if (leaseLost) {
        return { kind: 'stale', jobId: claim.jobId, tenantId: claim.tenantId };
      }

      const settled = await this.settle(claim, {
        status: 'succeeded',
        result: {
          classification: parsed.classification,
          status: summary.reviewRequiredCount > 0 ? 'partial' : 'succeeded',
          warnings: [...parsed.warnings, ...validated.warnings],
          resultHash,
          fields: validated.fields,
        },
      });
      if (!settled) return { kind: 'stale', jobId: claim.jobId, tenantId: claim.tenantId };
      this.log('info', 'extraction.succeeded', claim.jobId, {
        tenantId: claim.tenantId,
        schemaId: claim.schemaId,
        schemaVersion: claim.schemaVersion,
        reviewRequired: summary.reviewRequiredCount,
      });
      return { kind: 'succeeded', jobId: claim.jobId, tenantId: claim.tenantId };
    } catch (error) {
      stopHeartbeat();
      return this.handleFailure(claim, error);
    }
  }

  private async handleFailure(
    claim: StructuredClaim,
    error: unknown,
  ): Promise<StructuredWorkerOutcome> {
    const classified =
      error instanceof StructuredExtractionError
        ? error
        : error instanceof ExtractionOutputRejected
          ? new StructuredExtractionError(error.code, 'blocked')
          : extractionRetryable('extraction_failed');

    // Phase 2.8F.5.4.1.1: on the authorized provider path a retryable-looking
    // failure (timeout, transport, lost response) may have reached the
    // provider. It is contained, never re-dispatched.
    if (this.deps.authorizedProvider && classified.kind === 'retryable') {
      await this.settle(claim, {
        status: 'failed',
        stopReason: 'invocation_uncertain',
        errorCode: classified.code,
      });
      return {
        kind: 'failed',
        jobId: claim.jobId,
        tenantId: claim.tenantId,
        code: classified.code,
      };
    }

    if (classified.kind === 'blocked') {
      await this.settle(claim, {
        status: 'blocked',
        stopReason: 'extraction_rejected',
        errorCode: classified.code,
      });
      return { kind: 'blocked', jobId: claim.jobId, tenantId: claim.tenantId, code: classified.code };
    }
    if (classified.kind === 'revoked') {
      await this.settle(claim, {
        status: 'revoked',
        stopReason: 'authority_revoked',
        errorCode: classified.code,
      });
      return { kind: 'revoked', jobId: claim.jobId, tenantId: claim.tenantId };
    }

    if (claim.attempts >= Math.min(claim.maxAttempts, this.maxAttempts)) {
      await this.settle(claim, {
        status: 'failed',
        stopReason: 'attempts_exhausted',
        errorCode: classified.code,
      });
      return {
        kind: 'failed',
        jobId: claim.jobId,
        tenantId: claim.tenantId,
        code: classified.code,
      };
    }
    const released = await this.repository.releaseForRetry({
      jobId: claim.jobId,
      attemptToken: claim.attemptToken,
      errorCode: classified.code,
      delayMs: Math.min(300_000, 1000 * 2 ** claim.attempts),
    });
    if (!released) return { kind: 'stale', jobId: claim.jobId, tenantId: claim.tenantId };
    return { kind: 'retry', jobId: claim.jobId, tenantId: claim.tenantId, code: classified.code };
  }

  private settle(
    claim: StructuredClaim,
    settlement: Parameters<StructuredExtractionRepository['settle']>[0]['settlement'],
  ): Promise<boolean> {
    return this.repository.settle({
      jobId: claim.jobId,
      attemptToken: claim.attemptToken,
      settlement,
    });
  }

  private async revalidateAuthority(
    claim: StructuredClaim,
  ): Promise<
    | { ok: true }
    | { ok: false; kind: 'blocked' | 'revoked'; code: string }
  > {
    const tenant = await this.deps.prisma.tenant.findFirst({
      where: { id: claim.tenantId, status: 'active' },
      select: { id: true },
    });
    if (!tenant) return { ok: false, kind: 'revoked', code: 'extraction_tenant_inactive' };

    const member = await resolveTenantMemberAuthorization(
      this.deps.prisma,
      claim.tenantId,
      claim.actorUserId,
    );
    if (
      !member ||
      member.status !== TenantMembershipStatus.active ||
      !member.userActive ||
      !member.permissions.includes(TENANT_MESSAGING_READ_PERMISSION_SLUG) ||
      !member.permissions.includes(TENANT_AI_EXECUTION_PERMISSION_SLUG)
    ) {
      return { ok: false, kind: 'revoked', code: 'extraction_membership_revoked' };
    }

    if (
      this.deps.capabilities &&
      !(await this.deps.capabilities.isEnabledForTenant(
        claim.tenantId,
        TENANT_CAPABILITY.messagingMedia,
      ))
    ) {
      return { ok: false, kind: 'revoked', code: 'extraction_capability_disabled' };
    }
    if (!this.gate()) return { ok: false, kind: 'revoked', code: 'extraction_gate_disabled' };

    const source = await this.repository.readSourceResult(claim.tenantId, claim.sourceResultId);
    if (
      !source ||
      source.jobStatus !== 'succeeded' ||
      source.tenantId !== claim.tenantId ||
      source.attachmentId !== claim.attachmentId ||
      source.sourceContentSha256 !== claim.sourceContentSha256
    ) {
      return { ok: false, kind: 'blocked', code: 'extraction_source_invalid' };
    }

    const schema = this.deps.registry.getPublished(claim.schemaId, claim.schemaVersion);
    if (!schema || schema.digest !== claim.schemaDigest) {
      return { ok: false, kind: 'blocked', code: 'extraction_schema_not_available' };
    }
    return { ok: true };
  }

  private startHeartbeat(claim: StructuredClaim): {
    timer?: NodeJS.Timeout;
    readonly lost: boolean;
  } {
    if (this.deps.heartbeatEnabled === false) return { lost: false };
    const state = { lost: false };
    const intervalMs =
      this.deps.heartbeatIntervalMs ?? Math.max(250, Math.floor((this.leaseSeconds * 1000) / 3));
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight || state.lost) return;
      inFlight = true;
      void this.repository
        .renewLease({
          jobId: claim.jobId,
          attemptToken: claim.attemptToken,
          leaseSeconds: this.leaseSeconds,
        })
        .then((renewed) => {
          if (!renewed) state.lost = true;
        })
        .catch(() => {
          state.lost = true;
        })
        .finally(() => {
          inFlight = false;
        });
    }, intervalMs);
    timer.unref?.();
    return {
      timer,
      get lost() {
        return state.lost;
      },
    };
  }
}
