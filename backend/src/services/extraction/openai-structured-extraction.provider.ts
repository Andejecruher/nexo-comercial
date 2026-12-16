import type { ExternalEffectGateway } from '../external/external-effect.gateway';
import type {
  ExternalEffectUsage,
  ExternalEffectUsageMeter,
  ExternalEffectUsageResult,
} from '../external/external-effect.contracts';
import type { ExternalOperationDefinition } from '../external/external-operation.catalog';
import { canonicalJson, sha256Hex } from './extraction-schema.contract';
import {
  buildOpenAiResponsesRequest,
  envelopeFromProjection,
  estimateInputTokens,
  parseOpenAiResponsesEnvelope,
  projectOpenAiResponsesOutput,
  toRawProviderOutput,
} from './openai-responses.codec';
import {
  OPENAI_RESPONSES_ADAPTER_VERSION,
  OPENAI_RESPONSES_LIMITS,
  OPENAI_RESPONSES_OPERATION,
  OPENAI_STRUCTURED_EXTRACTION_MODEL,
  OpenAiResponsesError,
} from './openai-responses.contract';
import type { ExtractionProviderInput } from './extraction-provider.port';
import type {
  AuthorizedExtractionContext,
  AuthorizedExtractionOutcome,
  AuthorizedExtractionReceipt,
  AuthorizedStructuredExtractionProvider,
  StructuredExtractionAttemptPort,
} from './authorized-extraction-provider.port';

/**
 * Phase 2.8F.5.4.1 - OpenAI Responses structured-extraction adapter.
 *
 * It owns only the provider codec. Credentials, budgets, the durable effect
 * binding, transport and settlement stay in the existing external-effect
 * gateway. The adapter never sees a secret, a URL, a header or a budget row.
 *
 * A timeout, cancellation after dispatch or any lost response is `uncertain`:
 * it is never reported as retryable, because the provider may have executed.
 */
export class OpenAiResponsesStructuredExtractionProvider
  implements AuthorizedStructuredExtractionProvider
{
  readonly id = 'openai-responses';
  readonly version = OPENAI_RESPONSES_ADAPTER_VERSION;
  private readonly model: string;
  private readonly now: () => Date;

  constructor(
    private readonly deps: {
      gateway: ExternalEffectGateway;
      attempts: StructuredExtractionAttemptPort;
      model?: string;
      now?: () => Date;
    },
  ) {
    this.model = deps.model ?? OPENAI_STRUCTURED_EXTRACTION_MODEL;
    this.now = deps.now ?? (() => new Date());
  }

  async extractAuthorized(
    input: ExtractionProviderInput,
    context: AuthorizedExtractionContext,
  ): Promise<AuthorizedExtractionOutcome> {
    if (context.signal?.aborted) {
      return this.rejected('extraction_cancelled');
    }
    if (context.deadlineAt.getTime() <= this.now().getTime()) {
      return this.rejected('extraction_deadline_exceeded');
    }

    let request: Record<string, unknown>;
    try {
      request = buildOpenAiResponsesRequest(input);
    } catch (error) {
      return this.rejected(
        error instanceof OpenAiResponsesError ? error.code : 'extraction_request_rejected',
      );
    }
    // Admission is refused, before any reservation, when the conservative
    // upper bound exceeds the configured input ceiling. This is an estimate,
    // never a measured token count.
    if (estimateInputTokens(request) > OPENAI_RESPONSES_LIMITS.maxInputTokens) {
      return this.rejected('extraction_input_limit_exceeded');
    }

    const requestDigest = sha256Hex(canonicalJson(request));
    let bindingId: string | undefined;
    const base = {
      tenantId: context.tenantId,
      jobId: context.jobId,
      attemptOrdinal: context.attemptOrdinal,
      attemptToken: context.attemptToken,
      adapterVersion: this.version,
      providerId: 'openai',
      model: this.model,
      requestHash: context.requestHash,
      requestDigest,
      schemaDigest: context.schemaDigest,
    } as const;

    try {
      const result = await this.deps.gateway.execute({
        tenantId: context.tenantId,
        principal: context.principal,
        credentialOwner: context.credentialOwner,
        effect: { kind: 'structured_extraction_job', id: context.jobId },
        operation: OPENAI_RESPONSES_OPERATION,
        payload: request,
        attemptOrdinal: context.attemptOrdinal,
        correlationId: context.correlationId,
        deadlineAt: context.deadlineAt,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
        onDispatched: async (openedBindingId) => {
          bindingId = openedBindingId;
          await this.deps.attempts.recordDispatched({
            ...base,
            bindingId: openedBindingId,
            outcome: 'dispatched',
          });
        },
      });

      if (result.status === 'confirmed') {
        const envelope = envelopeFromProjection(result.output ?? {});
        const receipt: Omit<AuthorizedExtractionReceipt, 'bindingId'> = {
          ...base,
          providerResponseId: envelope.receipt.responseId,
          providerRequestId: envelope.receipt.requestId ?? result.providerRequestId,
          reportedModel: envelope.receipt.reportedModel,
          providerStatus: envelope.receipt.status,
          ...(envelope.receipt.inputTokens === undefined
            ? {}
            : { inputTokens: envelope.receipt.inputTokens }),
          ...(envelope.receipt.outputTokens === undefined
            ? {}
            : { outputTokens: envelope.receipt.outputTokens }),
          ...(envelope.receipt.cachedInputTokens === undefined
            ? {}
            : { cachedInputTokens: envelope.receipt.cachedInputTokens }),
          ...(envelope.receipt.reasoningTokens === undefined
            ? {}
            : { reasoningTokens: envelope.receipt.reasoningTokens }),
          usageSource: envelope.receipt.usageSource,
          outcome: 'confirmed',
        };
        if (
          envelope.receipt.reportedModel !== undefined &&
          envelope.receipt.reportedModel !== this.model
        ) {
          // The envelope claims another model: its text is not adopted.
          await this.recordOutcome(bindingId, { ...receipt, outcome: 'semantic_rejected' });
          return {
            outcome: { kind: 'failed', reason: 'extraction_model_mismatch', retryable: false },
            receipt,
          };
        }
        try {
          const output = toRawProviderOutput(envelope, input.schema, input.limits, {
            id: this.id,
            version: this.version,
          });
          await this.recordOutcome(bindingId, receipt);
          return { outcome: { kind: 'extracted', output }, receipt };
        } catch (error) {
          // Consumed but semantically rejected: usage stays accounted by the
          // gateway; this only classifies the result.
          const code =
            error instanceof OpenAiResponsesError ? error.code : 'extraction_output_rejected';
          await this.recordOutcome(bindingId, { ...receipt, outcome: 'semantic_rejected' });
          return { outcome: { kind: 'failed', reason: code, retryable: false }, receipt };
        }
      }

      if (result.status === 'uncertain') {
        const receipt: Omit<AuthorizedExtractionReceipt, 'bindingId'> = {
          ...base,
          usageSource: 'missing',
          outcome: 'uncertain',
        };
        await this.recordOutcome(bindingId, receipt);
        return {
          outcome: { kind: 'failed', reason: 'extraction_provider_uncertain', retryable: false },
          receipt,
        };
      }

      const receipt: Omit<AuthorizedExtractionReceipt, 'bindingId'> = {
        ...base,
        usageSource: 'missing',
        outcome: 'failed',
      };
      await this.recordOutcome(bindingId, receipt);
      return {
        outcome: { kind: 'failed', reason: result.errorCode, retryable: false },
        receipt,
      };
    } catch (error) {
      // A durable binding may already exist (for example a fencing or
      // settlement failure after dispatch). It stays uncertain: no retry.
      if (bindingId) {
        try {
          await this.deps.attempts.recordOutcome({
            ...base,
            bindingId,
            usageSource: 'missing',
            outcome: 'uncertain',
          });
        } catch {
          // Receipt persistence is best effort here; uncertainty is preserved.
        }
      }
      return this.rejected(errorCode(error));
    }
  }

  private async recordOutcome(
    bindingId: string | undefined,
    receipt: Omit<AuthorizedExtractionReceipt, 'bindingId'>,
  ): Promise<void> {
    if (!bindingId) return;
    await this.deps.attempts.recordOutcome({ ...receipt, bindingId });
  }

  private rejected(code: string): AuthorizedExtractionOutcome {
    return { outcome: { kind: 'failed', reason: code, retryable: false } };
  }
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[a-z0-9_]{1,64}$/.test(code)) return code;
  }
  return 'extraction_dispatch_failed';
}

/**
 * Measured-usage meter for the gateway. It applies only to the OpenAI
 * Responses extraction operation; every other operation keeps the historical
 * behavior. Breakdown subtotals are metadata, not additional consumption.
 */
export function createOpenAiResponsesUsageMeter(): ExternalEffectUsageMeter {
  return ({ definition, response, output }): ExternalEffectUsageResult => {
    if (definition.operation !== OPENAI_RESPONSES_OPERATION) return undefined;
    void output;
    let envelope;
    try {
      envelope = parseOpenAiResponsesEnvelope(
        JSON.parse(response.body) as unknown,
        response.requestId,
      );
    } catch {
      return 'unknown';
    }
    if (envelope.receipt.usageSource === 'missing') return 'unknown';
    const usage: ExternalEffectUsage = {
      inputTokens: envelope.receipt.inputTokens!,
      outputTokens: envelope.receipt.outputTokens!,
      // A response was received, so exactly one request was made.
      requests: 1,
      ...(envelope.receipt.cachedInputTokens === undefined
        ? {}
        : { cachedInputTokens: envelope.receipt.cachedInputTokens }),
      ...(envelope.receipt.reasoningTokens === undefined
        ? {}
        : { reasoningTokens: envelope.receipt.reasoningTokens }),
    };
    return usage;
  };
}

/** Bounded projection used by the gateway output guard. */
export function createOpenAiResponsesProjector(): (
  definition: ExternalOperationDefinition,
  raw: Readonly<Record<string, unknown>>,
) => Record<string, unknown> {
  return (definition, raw) => {
    if (definition.operation !== OPENAI_RESPONSES_OPERATION) return { ...raw };
    return projectOpenAiResponsesOutput(parseOpenAiResponsesEnvelope(raw));
  };
}
