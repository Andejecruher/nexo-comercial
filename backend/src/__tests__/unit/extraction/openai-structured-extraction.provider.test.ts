import { describe, expect, it, jest } from '@jest/globals';
import type { ExternalEffectGateway } from '../../../services/external/external-effect.gateway';
import type { ExternalEffectExecuteResult } from '../../../services/external/external-effect.contracts';
import { OpenAiResponsesStructuredExtractionProvider } from '../../../services/extraction/openai-structured-extraction.provider';
import type {
  AuthorizedExtractionContext,
  AuthorizedExtractionReceipt,
} from '../../../services/extraction/authorized-extraction-provider.port';
import type { ExtractionProviderInput } from '../../../services/extraction/extraction-provider.port';
import type { PinnedExtractionSchema } from '../../../services/extraction/extraction-schema.contract';

/**
 * Phase 2.8F.5.4.1 - adapter classification without a real provider.
 */

const SCHEMA: PinnedExtractionSchema = {
  schemaId: 'invoice-basic',
  version: 1,
  documentType: 'invoice',
  digest: 'a'.repeat(64),
  fields: [{ name: 'invoiceNumber', type: 'string', required: true, maxLength: 40 }],
  required: ['invoiceNumber'],
  dependentRules: [],
  catalogs: [],
};

const INPUT: ExtractionProviderInput = {
  schema: SCHEMA,
  pages: [{ pageNumber: 1, text: 'Factura A-123', textSha256: 'b'.repeat(64) }],
  limits: { maxOutputFields: 32, maxEvidenceChars: 200, maxValueChars: 2_000, timeoutMs: 30_000 },
  correlationId: 'corr-1',
};

const CONTEXT: AuthorizedExtractionContext = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  principal: { kind: 'user', id: 'user-1' },
  credentialOwner: { scope: 'tenant', tenantId: '11111111-1111-4111-8111-111111111111' },
  jobId: '22222222-2222-4222-8222-222222222222',
  attemptOrdinal: 1,
  attemptToken: '33333333-3333-4333-8333-333333333333',
  correlationId: 'corr-1',
  deadlineAt: new Date('2027-01-01T00:00:00.000Z'),
  schemaDigest: SCHEMA.digest,
  requestHash: 'c'.repeat(64),
  adapterVersion: 'openai-responses-1',
};

function confirmed(output: Record<string, unknown>): ExternalEffectExecuteResult {
  return {
    status: 'confirmed',
    bindingId: '44444444-4444-4444-8444-444444444444',
    replayed: false,
    output,
    strippedAuthorityFields: false,
    usage: { inputTokens: 10, outputTokens: 5, requests: 1 },
  };
}

function setup(result: ExternalEffectExecuteResult | Error) {
  const execute = jest.fn(
    async (input: { onDispatched?: (bindingId: string) => Promise<void> }) => {
      if (result instanceof Error) throw result;
      await input.onDispatched?.('44444444-4444-4444-8444-444444444444');
      return result;
    },
  );
  const dispatched: AuthorizedExtractionReceipt[] = [];
  const outcomes: AuthorizedExtractionReceipt[] = [];
  const provider = new OpenAiResponsesStructuredExtractionProvider({
    gateway: { execute } as unknown as ExternalEffectGateway,
    attempts: {
      recordDispatched: async (receipt) => {
        dispatched.push(receipt);
      },
      recordOutcome: async (receipt) => {
        outcomes.push(receipt);
      },
    },
  });
  return { provider, execute, dispatched, outcomes };
}

const validEnvelope = {
  status: 'completed',
  id: 'resp_1',
  model: 'gpt-5.4-mini-2026-03-17',
  output_text: JSON.stringify({
    classification: 'invoice',
    fields: [
      {
        field: 'invoiceNumber',
        present: true,
        value: 'A-123',
        pageNumber: 1,
        quote: 'A-123',
        startOffset: 8,
        endOffset: 13,
        ambiguity: 'none',
      },
    ],
  }),
  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
};

describe('OpenAiResponsesStructuredExtractionProvider', () => {
  it('returns candidate output and records dispatched + confirmed receipts', async () => {
    const { provider, dispatched, outcomes } = setup(confirmed(validEnvelope));
    const result = await provider.extractAuthorized(INPUT, CONTEXT);
    expect(result.outcome).toMatchObject({ kind: 'extracted' });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({ outcome: 'dispatched', jobId: CONTEXT.jobId });
    expect(outcomes[0]).toMatchObject({
      outcome: 'confirmed',
      inputTokens: 10,
      outputTokens: 5,
      usageSource: 'provider_reported',
    });
  });

  it('classifies a refusal as a non-retryable semantic rejection', async () => {
    const { provider, outcomes } = setup(
      confirmed({ status: 'completed', refusal: 'cannot', id: 'resp_1' }),
    );
    const result = await provider.extractAuthorized(INPUT, CONTEXT);
    expect(result.outcome).toMatchObject({
      kind: 'failed',
      retryable: false,
      reason: 'provider_refusal',
    });
    expect(outcomes[0]).toMatchObject({ outcome: 'semantic_rejected' });
  });

  it('never retries an uncertain outcome', async () => {
    const { provider, execute, outcomes } = setup({
      status: 'uncertain',
      bindingId: '44444444-4444-4444-8444-444444444444',
      replayed: false,
      errorCode: 'timeout',
    });
    const result = await provider.extractAuthorized(INPUT, CONTEXT);
    expect(result.outcome).toMatchObject({ kind: 'failed', retryable: false });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(outcomes[0]).toMatchObject({ outcome: 'uncertain' });
  });

  it('does not call the gateway when already cancelled', async () => {
    const { provider, execute } = setup(confirmed(validEnvelope));
    const controller = new AbortController();
    controller.abort();
    const result = await provider.extractAuthorized(INPUT, {
      ...CONTEXT,
      signal: controller.signal,
    });
    expect(result.outcome).toMatchObject({ kind: 'failed', reason: 'extraction_cancelled' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses admission before reserving when the conservative bound is too large', async () => {
    const { provider, execute } = setup(confirmed(validEnvelope));
    const result = await provider.extractAuthorized(
      { ...INPUT, pages: [{ pageNumber: 1, text: 'x'.repeat(20_000), textSha256: 'b'.repeat(64) }] },
      CONTEXT,
    );
    expect(result.outcome).toMatchObject({
      kind: 'failed',
      reason: 'extraction_input_limit_exceeded',
      retryable: false,
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
