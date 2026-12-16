import { TenantMembershipStatus, type DocumentExtractionMethod } from '@prisma/client';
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
import { validateDocumentContent } from './document-content.validator';
import {
  DOCUMENT_LIMITS,
  DocumentProcessingError,
  documentRetryable,
  type DocumentClass,
  type DocumentExtraction,
} from './document-processing.contract';
import {
  DocumentProcessingRepository,
  type DocumentJobClaim,
} from './document-processing.repository';
import { AttachmentDocumentSourceReader } from './document-source.reader';
import {
  runDocumentExtraction,
  type DocumentExtractionPipelineDeps,
  type OcrBudgetPort,
} from './document-extraction.pipeline';
import { normalizeDocumentText } from './document-text.normalizer';
import type { DocumentBudgetGuard, DocumentBudgetHold } from './document-budget.guard';
import { createHash } from 'node:crypto';

export type DocumentWorkerOutcome =
  | { kind: 'idle' }
  | { kind: 'succeeded'; jobId: string; tenantId: string }
  | { kind: 'blocked'; jobId: string; tenantId: string; code: string }
  | { kind: 'failed'; jobId: string; tenantId: string; code: string }
  | { kind: 'revoked'; jobId: string; tenantId: string }
  | { kind: 'retry'; jobId: string; tenantId: string; code: string }
  | { kind: 'stale'; jobId: string; tenantId: string };

export interface DocumentProcessingWorkerDeps {
  prisma: PrismaService;
  reader: AttachmentDocumentSourceReader;
  nativeExtractor: DocumentExtractionPipelineDeps['nativeExtractor'];
  ocrAdapter: DocumentExtractionPipelineDeps['ocrAdapter'];
  capabilities?: Pick<TenantCapabilityService, 'isEnabledForTenant'>;
  gate?: () => boolean;
  workerId: string;
  leaseSeconds?: number;
  concurrency?: number;
  maxAttempts?: number;
  repository?: DocumentProcessingRepository;
  logger?: StructuredLogger;
  heartbeatIntervalMs?: number;
  heartbeatEnabled?: boolean;
  nativeTimeoutMs?: number;
  ocrTimeoutMs?: number;
  /** Mandatory whenever a real (non-unavailable) native parser is wired. */
  budget?: DocumentBudgetGuard;
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const methodToDb = (method: 'native_pdf' | 'ocr' | 'hybrid'): DocumentExtractionMethod =>
  method === 'hybrid' ? 'hybrid' : method;

/**
 * Durable document worker.
 *
 * It owns no admission authority: it claims one persisted job, rebuilds the
 * original authority from rows, reads only the owned private object and settles
 * with a fenced token. It does not hold a transaction while reading or parsing.
 */
export class DocumentProcessingWorker {
  private readonly repository: DocumentProcessingRepository;
  private readonly log: StructuredLogger;
  private readonly gate: () => boolean;
  private readonly leaseSeconds: number;
  private readonly maxAttempts: number;

  constructor(private readonly deps: DocumentProcessingWorkerDeps) {
    this.repository = deps.repository ?? new DocumentProcessingRepository(deps.prisma);
    this.log = deps.logger ?? createStructuredLogger('DocumentProcessingWorker');
    this.gate = deps.gate ?? (() => env.TENANT_DOCUMENT_PROCESSING_ENABLED);
    this.leaseSeconds = deps.leaseSeconds ?? DOCUMENT_LIMITS.leaseSeconds;
    this.maxAttempts = deps.maxAttempts ?? DOCUMENT_LIMITS.maxAttempts;
  }

  async runOnce(): Promise<DocumentWorkerOutcome> {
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
        errorCode: 'document_gate_disabled',
      });
      return { kind: 'revoked', jobId: claim.jobId, tenantId: claim.tenantId };
    }

    const authority = await this.revalidateAuthority(claim);
    if (!authority.ok) {
      await this.settle(claim, {
        status: 'revoked',
        stopReason: 'authority_revoked',
        errorCode: authority.code,
      });
      return { kind: 'revoked', jobId: claim.jobId, tenantId: claim.tenantId };
    }

    return this.process(claim);
  }

  private async process(claim: DocumentJobClaim): Promise<DocumentWorkerOutcome> {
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
          errorCode: 'document_deadline_exceeded',
        });
        return { kind: 'failed', jobId: claim.jobId, tenantId: claim.tenantId, code: 'deadline' };
      }

      const source = await this.deps.reader.read({
        tenantId: claim.tenantId,
        attachmentId: claim.attachmentId,
      });
      if (source.sha256 !== claim.sourceContentSha256) {
        await this.settle(claim, {
          status: 'blocked',
          stopReason: 'document_rejected',
          errorCode: 'document_source_changed',
        });
        return {
          kind: 'blocked',
          jobId: claim.jobId,
          tenantId: claim.tenantId,
          code: 'document_source_changed',
        };
      }

      const content = await validateDocumentContent({
        bytes: source.bytes,
        declaredMimeType: source.declaredMimeType,
        expectedSha256: claim.sourceContentSha256,
      });

      const realParser = this.deps.nativeExtractor.requiresBudget === true;
      const realOcr = this.deps.ocrAdapter.requiresBudget === true;
      if ((realParser || realOcr) && !this.deps.budget) {
        // No real parser or OCR engine may run without a durable budget hold.
        throw new DocumentProcessingError('document_budget_not_configured', 'blocked');
      }
      const pageCount = content.kind === 'pdf' ? (content.pdf?.pageCount ?? 0) : 1;
      if (pageCount < 1) throw new DocumentProcessingError('pdf_no_pages', 'blocked');
      const hold = this.deps.budget
        ? await this.deps.budget.reserve({
            tenantId: claim.tenantId,
            jobId: claim.jobId,
            attemptOrdinal: claim.attempts,
            requestHash: claim.requestHash,
            deadlineAt: claim.deadlineAt,
            maxPages: pageCount,
            processingProfile: claim.processingProfile,
            extractorId: this.deps.nativeExtractor.id,
          })
        : undefined;

      let extraction: DocumentExtraction;
      try {
        extraction = await runDocumentExtraction(
          { content, bytes: source.bytes },
          {
            nativeExtractor: this.deps.nativeExtractor,
            ocrAdapter: this.deps.ocrAdapter,
            nativeTimeoutMs: this.deps.nativeTimeoutMs ?? DOCUMENT_LIMITS.nativeTimeoutMs,
            ocrTimeoutMs: this.deps.ocrTimeoutMs ?? DOCUMENT_LIMITS.ocrTimeoutMs,
            ...(this.deps.budget ? { ocrBudget: this.ocrBudgetPort(claim) } : {}),
          },
        );
      } catch (error) {
        if (hold && this.deps.budget) {
          const details =
            error instanceof DocumentProcessingError ? error.details : {};
          await this.deps.budget.settleInterrupted(hold, details);
        }
        throw error;
      }
      if (hold && this.deps.budget) {
        // Each document page is counted once across holds: the native hold
        // settles pages whose final evidence is native, the OCR hold settles
        // the pages recognized by the OCR stage. A page that needed both
        // stages is not charged twice.
        const nativePages = extraction.pages.filter((page) => page.method === 'native_pdf').length;
        await this.deps.budget.settleCompleted(hold, nativePages);
      }

      const normalized = normalizeDocumentText(extraction.pages);
      const warnings = [...new Set([...extraction.warnings, ...normalized.warnings])];
      const resultHash = sha256(
        JSON.stringify({
          pageCount: normalized.pages.length,
          method: extraction.method,
          documentClass: extraction.documentClass,
          textSha256: normalized.textSha256,
          textBytes: normalized.textBytes,
          pageHashes: normalized.pages.map((page) => [page.pageNumber, page.textSha256]),
        }),
      );

      stopHeartbeat();
      if (leaseLost) {
        return { kind: 'stale', jobId: claim.jobId, tenantId: claim.tenantId };
      }

      const settled = await this.settle(claim, {
        status: 'succeeded',
        result: {
          extractionMethod: methodToDb(extraction.method),
          documentClass: extraction.documentClass,
          pageCount: normalized.pages.length,
          normalizedTextSha256: normalized.textSha256,
          normalizedTextBytes: normalized.textBytes,
          warnings,
          quality: { ...extraction.quality, ...normalized.quality },
          resultHash,
          pages: normalized.pages.map((page) => ({
            pageNumber: page.pageNumber,
            extractionMethod: methodToDb(page.method),
            text: page.text,
            textSha256: page.textSha256,
            charCount: page.charCount,
            warnings: page.warnings,
            quality: page.quality,
          })),
        },
      });
      if (!settled) return { kind: 'stale', jobId: claim.jobId, tenantId: claim.tenantId };
      this.log('info', 'document.processing.succeeded', claim.jobId, {
        tenantId: claim.tenantId,
        pageCount: normalized.pages.length,
        method: extraction.method,
      });
      return { kind: 'succeeded', jobId: claim.jobId, tenantId: claim.tenantId };
    } catch (error) {
      stopHeartbeat();
      return this.handleFailure(claim, error);
    }
  }

  private async handleFailure(
    claim: DocumentJobClaim,
    error: unknown,
  ): Promise<DocumentWorkerOutcome> {
    const classified =
      error instanceof DocumentProcessingError
        ? error
        : documentRetryable('document_processing_failed');

    if (classified.kind === 'blocked') {
      await this.settle(claim, {
        status: 'blocked',
        stopReason: 'document_rejected',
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

    // A worker configuration may be stricter than the admitted row, never looser.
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

  private async settle(
    claim: DocumentJobClaim,
    settlement: Parameters<DocumentProcessingRepository['settle']>[0]['settlement'],
  ): Promise<boolean> {
    return this.repository.settle({
      jobId: claim.jobId,
      attemptToken: claim.attemptToken,
      settlement,
    });
  }

  /**
   * OCR capacity is reserved under its own operation and identity, after the
   * native hold and only when OCR is actually required. The port owns that
   * hold for exactly one pipeline run; the native hold is never reused.
   */
  private ocrBudgetPort(claim: DocumentJobClaim): OcrBudgetPort {
    const budget = this.deps.budget!;
    let hold: DocumentBudgetHold | undefined;
    return {
      reserve: async (pageNumbers) => {
        hold = await budget.reserve({
          tenantId: claim.tenantId,
          jobId: claim.jobId,
          attemptOrdinal: claim.attempts,
          requestHash: claim.requestHash,
          deadlineAt: claim.deadlineAt,
          maxPages: pageNumbers.length,
          processingProfile: claim.processingProfile,
          extractorId: this.deps.ocrAdapter.id,
          stage: 'ocr',
        });
      },
      settleCompleted: async (pagesProcessed) => {
        if (hold) await budget.settleCompleted(hold, pagesProcessed);
      },
      settleInterrupted: async ({ engineStarted }) => {
        if (hold) await budget.settleInterrupted(hold, { parserStarted: engineStarted });
      },
    };
  }

  private async revalidateAuthority(
    claim: DocumentJobClaim,
  ): Promise<{ ok: true } | { ok: false; code: string }> {
    const tenant = await this.deps.prisma.tenant.findFirst({
      where: { id: claim.tenantId, status: 'active' },
      select: { id: true },
    });
    if (!tenant) return { ok: false, code: 'document_tenant_inactive' };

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
      return { ok: false, code: 'document_membership_revoked' };
    }

    if (
      this.deps.capabilities &&
      !(await this.deps.capabilities.isEnabledForTenant(
        claim.tenantId,
        TENANT_CAPABILITY.messagingMedia,
      ))
    ) {
      return { ok: false, code: 'document_capability_disabled' };
    }
    if (!this.gate()) return { ok: false, code: 'document_gate_disabled' };
    return { ok: true };
  }

  /**
   * Lease heartbeat. It never extends the deadline and never restores authority.
   * A lost lease cannot overwrite a result because settlement is token-fenced.
   */
  private startHeartbeat(claim: DocumentJobClaim): {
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

export type { DocumentClass };
