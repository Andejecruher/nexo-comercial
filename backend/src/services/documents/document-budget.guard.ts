/**
 * Phase 2.8F.5.1 · mandatory budget enforcement for native PDF extraction.
 *
 * Every real parser invocation reserves `document_pages` before the sandbox
 * starts and settles afterwards. The reservation identity is derived from the
 * durable job (tenant, job id, attempt ordinal, request hash), so a retry
 * replays the same hold instead of double-reserving, and no reservation UUID is
 * ever accepted as an authorization to parse.
 */
import {
  ResourceBudgetError,
  ResourceBudgetService,
  type BudgetSettlementOutcome,
} from '../budgets/resource-budget.service';
import {
  documentBlocked,
  documentRetryable,
  type DocumentProcessingError,
  type DocumentProcessingErrorDetails,
} from './document-processing.contract';

export const DOCUMENT_BUDGET_UNIT = 'document_pages' as const;
export const DOCUMENT_BUDGET_OPERATION = 'document.process' as const;
/**
 * OCR is a distinct operation on the same unit: it has its own policy,
 * period and reservation identity, so a native hold can never authorize OCR
 * and each stage settles independently. No new unit or enum is needed.
 */
export const DOCUMENT_OCR_BUDGET_OPERATION = 'document.ocr' as const;

export type DocumentBudgetOperation =
  | typeof DOCUMENT_BUDGET_OPERATION
  | typeof DOCUMENT_OCR_BUDGET_OPERATION;

export interface DocumentBudgetHold {
  tenantId: string;
  reservationId: string;
  reservedPages: number;
  logicalRequestId: string;
  attemptOrdinal: number;
  requestHash: string;
  operation: DocumentBudgetOperation;
}

export interface ReserveDocumentBudgetInput {
  tenantId: string;
  jobId: string;
  attemptOrdinal: number;
  requestHash: string;
  deadlineAt: Date;
  maxPages: number;
  processingProfile: string;
  extractorId: string;
  /** Native text extraction (default) or the OCR stage. */
  stage?: 'native' | 'ocr';
}

export class DocumentBudgetGuard {
  constructor(
    private readonly budget: ResourceBudgetService,
    private readonly actor = 'document-worker',
  ) {}

  /**
   * Reserves the maximum authorized pages. The exact page count is already
   * known from the bounded structural inspection, so no parser runs to compute
   * the hold.
   */
  async reserve(input: ReserveDocumentBudgetInput): Promise<DocumentBudgetHold> {
    if (!Number.isInteger(input.maxPages) || input.maxPages < 1) {
      throw documentBlocked('document_budget_page_count_invalid');
    }
    const operation =
      input.stage === 'ocr' ? DOCUMENT_OCR_BUDGET_OPERATION : DOCUMENT_BUDGET_OPERATION;
    try {
      const result = await this.budget.reserve({
        tenantId: input.tenantId,
        operation,
        logicalRequestId: input.jobId,
        attemptOrdinal: input.attemptOrdinal,
        requestHash: input.requestHash,
        deadlineAt: input.deadlineAt,
        units: [{ unit: DOCUMENT_BUDGET_UNIT, quantity: input.maxPages }],
        actor: this.actor,
        evidence: {
          documentJobId: input.jobId,
          processingProfile: input.processingProfile,
          extractorId: input.extractorId,
          stage: input.stage ?? 'native',
        },
      });
      const reservationId = result.reservationIds[0];
      if (!reservationId) throw documentBlocked('document_budget_reservation_missing');
      return {
        tenantId: input.tenantId,
        reservationId,
        reservedPages: input.maxPages,
        logicalRequestId: input.jobId,
        attemptOrdinal: input.attemptOrdinal,
        requestHash: input.requestHash,
        operation,
      };
    } catch (error) {
      throw toBudgetError(error);
    }
  }

  /** Settles the pages that actually produced validated evidence. */
  async settleCompleted(hold: DocumentBudgetHold, pagesProcessed: number): Promise<void> {
    const confirmed = Math.min(Math.max(0, pagesProcessed), hold.reservedPages);
    await this.settle(hold, 'settled', {
      confirmedQuantity: confirmed,
      evidence: { source: 'local_verified', pagesProcessed: confirmed },
      reason:
        hold.operation === DOCUMENT_OCR_BUDGET_OPERATION
          ? 'local_ocr_completed'
          : 'native_extraction_completed',
    });
  }

  /**
   * A hold is never released just because the process died. Release happens
   * only when non-invocation is proven; otherwise the conservative policy
   * settles the full authorized amount with explicit estimated evidence.
   */
  async settleInterrupted(
    hold: DocumentBudgetHold,
    details: DocumentProcessingErrorDetails,
  ): Promise<void> {
    if (details.parserStarted === false) {
      await this.settle(hold, 'released', {
        evidence: { kind: 'not_invoked', reference: hold.logicalRequestId },
        reason:
          hold.operation === DOCUMENT_OCR_BUDGET_OPERATION
            ? 'ocr_engine_not_invoked'
            : 'parser_not_invoked',
      });
      return;
    }
    await this.settle(hold, 'settled', {
      confirmedQuantity: hold.reservedPages,
      evidence: { source: 'estimated', reason: 'interrupted_after_start' },
      reason: 'conservative_settlement_after_interruption',
    });
  }

  private async settle(
    hold: DocumentBudgetHold,
    outcome: BudgetSettlementOutcome,
    options: {
      confirmedQuantity?: number;
      evidence: Record<string, unknown>;
      reason: string;
    },
  ): Promise<void> {
    try {
      await this.budget.settle({
        tenantId: hold.tenantId,
        reservationId: hold.reservationId,
        outcome,
        ...(options.confirmedQuantity === undefined
          ? {}
          : { confirmedQuantity: options.confirmedQuantity }),
        actor: this.actor,
        reason: options.reason,
        evidence: options.evidence,
      });
    } catch (error) {
      // A settlement that cannot be proven must not let the job claim success.
      throw toSettlementError(error);
    }
  }
}

function toBudgetError(error: unknown): DocumentProcessingError {
  if (error instanceof ResourceBudgetError) {
    if (error.code === 'policy_missing' || error.code === 'policy_disabled') {
      return documentBlocked('document_budget_not_configured');
    }
    if (error.code === 'insufficient_budget') {
      return documentBlocked('document_budget_insufficient');
    }
    if (error.code === 'incompatible_replay' || error.code === 'reservation_conflict') {
      return documentBlocked('document_budget_reservation_conflict');
    }
  }
  return documentBlocked('document_budget_unavailable');
}

function toSettlementError(error: unknown): DocumentProcessingError {
  if (error instanceof ResourceBudgetError) {
    return documentRetryable(`document_budget_settlement_${error.code}`);
  }
  return documentRetryable('document_budget_settlement_failed');
}
