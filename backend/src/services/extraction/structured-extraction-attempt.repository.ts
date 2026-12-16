import type { PrismaClient } from '@prisma/client';
import type {
  AuthorizedExtractionReceipt,
  StructuredExtractionAttemptPort,
} from './authorized-extraction-provider.port';

/**
 * Phase 2.8F.5.4.1 - durable attempt/receipt repository.
 *
 * The row is created after the effect binding is in_flight and before the
 * transport call, then completed with the bounded provider receipt. Identity
 * columns are write-once (database trigger); this repository never rewrites a
 * terminal outcome.
 */
export class StructuredExtractionAttemptRepository implements StructuredExtractionAttemptPort {
  constructor(private readonly prisma: PrismaClient) {}

  async recordDispatched(receipt: AuthorizedExtractionReceipt): Promise<void> {
    await this.prisma.structuredExtractionDispatchAttempt.create({
      data: {
        tenantId: receipt.tenantId,
        jobId: receipt.jobId,
        bindingId: receipt.bindingId,
        attemptOrdinal: receipt.attemptOrdinal,
        attemptToken: receipt.attemptToken,
        adapterVersion: receipt.adapterVersion,
        providerId: receipt.providerId,
        model: receipt.model,
        requestHash: receipt.requestHash,
        requestDigest: receipt.requestDigest,
        schemaDigest: receipt.schemaDigest,
        outcome: 'dispatched',
      },
    });
  }

  async recordOutcome(receipt: AuthorizedExtractionReceipt): Promise<void> {
    const updated = await this.prisma.structuredExtractionDispatchAttempt.updateMany({
      where: {
        tenantId: receipt.tenantId,
        jobId: receipt.jobId,
        attemptOrdinal: receipt.attemptOrdinal,
        attemptToken: receipt.attemptToken,
        outcome: 'dispatched',
      },
      data: {
        providerResponseId: receipt.providerResponseId ?? null,
        providerRequestId: receipt.providerRequestId ?? null,
        reportedModel: receipt.reportedModel ?? null,
        providerStatus: receipt.providerStatus ?? null,
        inputTokens: receipt.inputTokens === undefined ? null : BigInt(receipt.inputTokens),
        outputTokens: receipt.outputTokens === undefined ? null : BigInt(receipt.outputTokens),
        cachedInputTokens:
          receipt.cachedInputTokens === undefined ? null : BigInt(receipt.cachedInputTokens),
        reasoningTokens:
          receipt.reasoningTokens === undefined ? null : BigInt(receipt.reasoningTokens),
        usageSource: receipt.usageSource ?? null,
        outcome: receipt.outcome,
        finishedAt: new Date(),
      },
    });
    if (updated.count === 1) return;

    // Idempotent replay of the same terminal outcome is accepted; anything
    // else is a stale or conflicting worker and must not overwrite evidence.
    const existing = await this.prisma.structuredExtractionDispatchAttempt.findUnique({
      where: {
        tenantId_jobId_attemptOrdinal: {
          tenantId: receipt.tenantId,
          jobId: receipt.jobId,
          attemptOrdinal: receipt.attemptOrdinal,
        },
      },
      select: { attemptToken: true, outcome: true },
    });
    if (existing?.attemptToken === receipt.attemptToken && existing.outcome === receipt.outcome) {
      return;
    }
    throw new Error('structured extraction receipt is stale or already terminal');
  }
}
