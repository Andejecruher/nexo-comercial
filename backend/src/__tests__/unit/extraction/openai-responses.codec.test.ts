import { describe, expect, it } from '@jest/globals';
import {
  buildOpenAiResponsesRequest,
  envelopeFromProjection,
  estimateInputTokens,
  parseOpenAiResponsesEnvelope,
  projectOpenAiResponsesOutput,
  projectProviderFields,
  toRawProviderOutput,
} from '../../../services/extraction/openai-responses.codec';
import {
  OPENAI_RESPONSES_LIMITS,
  OPENAI_STRUCTURED_EXTRACTION_MODEL,
  OpenAiResponsesError,
} from '../../../services/extraction/openai-responses.contract';
import type { ExtractionProviderInput } from '../../../services/extraction/extraction-provider.port';
import type { PinnedExtractionSchema } from '../../../services/extraction/extraction-schema.contract';

/**
 * Phase 2.8F.5.4.1 - pure codec contract. No network, database or secret.
 */

const SCHEMA: PinnedExtractionSchema = {
  schemaId: 'invoice-basic',
  version: 1,
  documentType: 'invoice',
  digest: 'a'.repeat(64),
  fields: [
    {
      name: 'invoiceNumber',
      type: 'string',
      required: true,
      maxLength: 40,
      evidenceRequired: true,
    },
    {
      name: 'total',
      type: 'money',
      required: true,
      evidenceRequired: true,
    },
  ],
  required: ['invoiceNumber', 'total'],
  dependentRules: [],
  catalogs: [],
};

function providerInput(overrides: Partial<ExtractionProviderInput> = {}): ExtractionProviderInput {
  return {
    schema: SCHEMA,
    pages: [
      { pageNumber: 1, text: 'Factura A-123 total 100.00', textSha256: 'b'.repeat(64) },
    ],
    limits: {
      maxOutputFields: 32,
      maxEvidenceChars: 200,
      maxValueChars: 2_000,
      timeoutMs: 30_000,
    },
    correlationId: 'corr-1',
    ...overrides,
  };
}

describe('OpenAI Responses codec', () => {
  it('builds the exact closed text-only request', () => {
    const request = buildOpenAiResponsesRequest(providerInput());
    expect(Object.keys(request).sort()).toEqual([
      'input',
      'instructions',
      'max_output_tokens',
      'model',
      'store',
      'text',
    ]);
    expect(request.model).toBe(OPENAI_STRUCTURED_EXTRACTION_MODEL);
    expect(request.store).toBe(false);
    expect(request).not.toHaveProperty('tools');
    expect(request).not.toHaveProperty('stream');
    expect(request).not.toHaveProperty('previous_response_id');
    expect(request).not.toHaveProperty('temperature');
    const text = request.text as { format: Record<string, unknown> };
    expect(text.format).toMatchObject({
      type: 'json_schema',
      strict: true,
      name: 'nexo_structured_extraction',
    });
    const schema = text.format.schema as Record<string, unknown>;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['classification', 'fields']);
    expect(String(request.input)).toContain('<page number="1">');
    expect(String(request.input)).toContain('UNTRUSTED DATA');
  });

  it('never sends a tenant, schema id, storage key or credential', () => {
    const request = buildOpenAiResponsesRequest(providerInput());
    const serialized = JSON.stringify(request);
    expect(serialized).not.toContain(SCHEMA.schemaId);
    expect(serialized).not.toContain('tenantId');
    expect(serialized).not.toContain('storageKey');
    expect(serialized).not.toContain('secret');
  });

  it('estimates a conservative byte upper bound, not a measurement', () => {
    const request = buildOpenAiResponsesRequest(providerInput());
    const bytes = Buffer.byteLength(JSON.stringify(request), 'utf8');
    expect(estimateInputTokens(request)).toBe(bytes + OPENAI_RESPONSES_LIMITS.inputOverheadTokens);
  });

  it('parses a completed envelope and keeps breakdowns separate from totals', () => {
    const envelope = parseOpenAiResponsesEnvelope(
      {
        id: 'resp_123',
        model: OPENAI_STRUCTURED_EXTRACTION_MODEL,
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [{ type: 'output_text', text: '{"classification":"invoice","fields":[]}' }],
          },
        ],
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          total_tokens: 120,
          input_tokens_details: { cached_tokens: 40 },
          output_tokens_details: { reasoning_tokens: 5 },
        },
      },
      'req_1',
    );
    expect(envelope.receipt).toMatchObject({
      responseId: 'resp_123',
      requestId: 'req_1',
      reportedModel: OPENAI_STRUCTURED_EXTRACTION_MODEL,
      status: 'completed',
      usageSource: 'provider_reported',
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      cachedInputTokens: 40,
      reasoningTokens: 5,
    });
    // Breakdown metadata is not added to output_tokens.
    expect(envelope.receipt.outputTokens).toBe(20);
  });

  it('treats incoherent usage as missing instead of inventing a number', () => {
    const envelope = parseOpenAiResponsesEnvelope({
      id: 'resp_1',
      model: 'm',
      status: 'completed',
      output: [],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 99 },
    });
    expect(envelope.receipt.usageSource).toBe('missing');
    expect(envelope.receipt.inputTokens).toBeUndefined();
  });

  it('rejects an unrecognized status', () => {
    expect(() => parseOpenAiResponsesEnvelope({ status: 'weird' })).toThrow(OpenAiResponsesError);
  });

  it('projects only the closed bounded fields', () => {
    const envelope = parseOpenAiResponsesEnvelope({
      id: 'resp_1',
      model: 'm',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'x' }] }],
      usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
      extra: 'dropped',
    });
    const projected = projectOpenAiResponsesOutput(envelope);
    expect(Object.keys(projected).sort()).toEqual(['id', 'model', 'output_text', 'status', 'usage']);
    expect(projected).not.toHaveProperty('extra');
    expect(envelopeFromProjection(projected).receipt.inputTokens).toBe(1);
  });

  it('maps an absent field to omission and a present field to a candidate', () => {
    const envelope = parseOpenAiResponsesEnvelope({
      id: 'resp_1',
      model: 'm',
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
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
                  {
                    field: 'total',
                    present: false,
                    value: null,
                    pageNumber: null,
                    quote: null,
                    startOffset: null,
                    endOffset: null,
                    ambiguity: 'none',
                  },
                ],
              }),
            },
          ],
        },
      ],
    });
    const output = toRawProviderOutput(
      envelope,
      SCHEMA,
      { maxOutputFields: 32, maxValueChars: 2_000, maxEvidenceChars: 200 },
      { id: 'openai-responses', version: 'openai-responses-1' },
    );
    expect(output.fields).toHaveLength(1);
    expect(output.fields[0]).toMatchObject({ field: 'invoiceNumber', value: 'A-123', pageNumber: 1 });
  });

  it('rejects authority keys inside the model JSON', () => {
    const envelope = parseOpenAiResponsesEnvelope({
      id: 'resp_1',
      model: 'm',
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                classification: 'invoice',
                fields: [],
                tenantId: 'x',
              }),
            },
          ],
        },
      ],
    });
    expect(() =>
      toRawProviderOutput(
        envelope,
        SCHEMA,
        { maxOutputFields: 32, maxValueChars: 2_000, maxEvidenceChars: 200 },
        { id: 'openai-responses', version: 'openai-responses-1' },
      ),
    ).toThrow(OpenAiResponsesError);
  });

  it('rejects a refusal and an incomplete response', () => {
    const refused = parseOpenAiResponsesEnvelope({
      id: 'resp_1',
      model: 'm',
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }],
    });
    expect(() =>
      toRawProviderOutput(
        refused,
        SCHEMA,
        { maxOutputFields: 32, maxValueChars: 2_000, maxEvidenceChars: 200 },
        { id: 'openai-responses', version: 'openai-responses-1' },
      ),
    ).toThrow(/provider_refusal/);

    const incomplete = parseOpenAiResponsesEnvelope({
      id: 'resp_1',
      model: 'm',
      status: 'incomplete',
      incomplete_details: { reason: 'max_output_tokens' },
      output: [],
    });
    expect(() =>
      toRawProviderOutput(
        incomplete,
        SCHEMA,
        { maxOutputFields: 32, maxValueChars: 2_000, maxEvidenceChars: 200 },
        { id: 'openai-responses', version: 'openai-responses-1' },
      ),
    ).toThrow(/incomplete_response/);
  });

  it('withholds sensitive fields from the provider profile and rejects them back', () => {
    const sensitiveSchema: PinnedExtractionSchema = {
      ...SCHEMA,
      fields: [
        ...SCHEMA.fields,
        { name: 'dateOfBirth', type: 'date', required: false, sensitive: true },
      ],
    };
    const projection = projectProviderFields(sensitiveSchema);
    expect(projection.allowedFields).toEqual(['invoiceNumber', 'total']);
    expect(projection.withheldFields).toEqual(['dateOfBirth']);
    expect(projection.digest).toMatch(/^[0-9a-f]{64}$/);

    const request = buildOpenAiResponsesRequest(providerInput({ schema: sensitiveSchema }));
    expect(JSON.stringify(request)).not.toContain('dateOfBirth');

    const envelope = parseOpenAiResponsesEnvelope({
      id: 'resp_1',
      model: 'm',
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                classification: 'invoice',
                fields: [
                  {
                    field: 'dateOfBirth',
                    present: true,
                    value: '1990-05-04',
                    pageNumber: 1,
                    quote: '1990-05-04',
                    startOffset: null,
                    endOffset: null,
                    ambiguity: 'none',
                  },
                ],
              }),
            },
          ],
        },
      ],
    });
    expect(() =>
      toRawProviderOutput(
        envelope,
        sensitiveSchema,
        { maxOutputFields: 32, maxValueChars: 2_000, maxEvidenceChars: 200 },
        { id: 'openai-responses', version: 'openai-responses-1' },
      ),
    ).toThrow(/withheld/);
  });

  it('carries the provider ambiguity marker into the candidate contract', () => {
    const envelope = parseOpenAiResponsesEnvelope({
      id: 'resp_1',
      model: 'm',
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                classification: 'invoice',
                fields: [
                  {
                    field: 'invoiceNumber',
                    present: true,
                    value: 'A-123',
                    pageNumber: 1,
                    quote: 'A-123',
                    startOffset: null,
                    endOffset: null,
                    ambiguity: 'ambiguous',
                  },
                ],
              }),
            },
          ],
        },
      ],
    });
    const output = toRawProviderOutput(
      envelope,
      SCHEMA,
      { maxOutputFields: 32, maxValueChars: 2_000, maxEvidenceChars: 200 },
      { id: 'openai-responses', version: 'openai-responses-1' },
    );
    expect(output.fields[0].ambiguity).toBe('ambiguous');
  });
});
