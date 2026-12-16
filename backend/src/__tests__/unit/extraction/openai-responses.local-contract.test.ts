import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { createServer, type Server } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ControlledHttpsTransport,
  ExternalTransportError,
} from '../../../services/external/controlled-https.transport';
import type { ExternalTransportRequest } from '../../../services/external/external-effect.contracts';
import {
  buildOpenAiResponsesRequest,
  parseOpenAiResponsesEnvelope,
  toRawProviderOutput,
} from '../../../services/extraction/openai-responses.codec';
import {
  OPENAI_RESPONSES_LIMITS,
  OPENAI_STRUCTURED_EXTRACTION_MODEL,
} from '../../../services/extraction/openai-responses.contract';
import type { ExtractionProviderInput } from '../../../services/extraction/extraction-provider.port';
import type { PinnedExtractionSchema } from '../../../services/extraction/extraction-schema.contract';

/**
 * Phase 2.8F.5.4.1 - local HTTP contract for the OpenAI Responses request.
 *
 * The real controlled HTTPS transport talks to a local TLS server over the
 * pinned loopback address. This proves the exact request/headers and the
 * bounded parsing of synthetic responses. It does NOT prove OpenAI
 * availability, model quality or operational compatibility.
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

let dir: string;
let server: Server;
let port: number;
let ca: Buffer;
let transport: ControlledHttpsTransport;
const received: Array<{ url?: string; headers: Record<string, unknown>; body: string }> = [];

const envelope = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: 'resp_local_1',
    model: OPENAI_STRUCTURED_EXTRACTION_MODEL,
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
              ],
            }),
          },
        ],
      },
    ],
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      total_tokens: 120,
      input_tokens_details: { cached_tokens: 30 },
      output_tokens_details: { reasoning_tokens: 5 },
    },
    ...overrides,
  });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'f541-tls-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(dir, 'key.pem'),
      '-out',
      join(dir, 'cert.pem'),
      '-days',
      '1',
      '-subj',
      '/CN=effect.invalid',
      '-addext',
      'subjectAltName=DNS:effect.invalid,IP:127.0.0.1',
    ],
    { stdio: 'pipe' },
  );
  const cert = readFileSync(join(dir, 'cert.pem'));
  const key = readFileSync(join(dir, 'key.pem'));
  ca = cert;

  server = createServer({ cert, key }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      received.push({ url: req.url, headers: req.headers, body });
      if (req.url === '/slow') {
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(envelope());
        }, 300);
        return;
      }
      if (req.url === '/error') {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'invalid_request' } }));
        return;
      }
      if (req.url === '/refusal') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'resp_2',
            model: OPENAI_STRUCTURED_EXTRACTION_MODEL,
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }],
          }),
        );
        return;
      }
      if (req.url === '/incomplete') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'resp_3',
            model: OPENAI_STRUCTURED_EXTRACTION_MODEL,
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            output: [],
          }),
        );
        return;
      }
      if (req.url === '/hostile') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          envelope({
            output: [
              {
                type: 'message',
                content: [
                  {
                    type: 'output_text',
                    text: JSON.stringify({
                      classification: 'invoice',
                      fields: [],
                      tenantId: 'attacker',
                      permissions: ['admin'],
                    }),
                  },
                ],
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'req_local_1' });
      res.end(envelope());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind');
  port = address.port;
  transport = new ControlledHttpsTransport({ ca });
}, 60_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

function request(
  path: string,
  body: string,
  overrides: Partial<ExternalTransportRequest> = {},
): ExternalTransportRequest {
  return {
    method: 'POST',
    url: `https://effect.invalid${path}`,
    hostname: 'effect.invalid',
    port,
    pinnedAddress: '127.0.0.1',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: 'Bearer SYNTHETIC_F541_SECRET',
    },
    body,
    timeoutMs: 1_000,
    maxResponseBytes: OPENAI_RESPONSES_LIMITS.maxResponseBytes,
    ...overrides,
  };
}

describe('OpenAI Responses local HTTP contract', () => {
  it('sends the exact closed request with only allowlisted headers', async () => {
    received.length = 0;
    const payload = buildOpenAiResponsesRequest(INPUT);
    const response = await transport.send(request('/v1/responses', JSON.stringify(payload)));
    expect(received).toHaveLength(1);
    expect(JSON.parse(received[0]!.body)).toEqual(payload);
    expect(Object.keys(received[0]!.headers).sort()).toEqual([
      'accept',
      'authorization',
      'connection',
      'content-length',
      'content-type',
      'host',
    ]);
    expect(received[0]!.headers.authorization).toBe('Bearer SYNTHETIC_F541_SECRET');
    expect(response.status).toBe(200);
    expect(response.requestId).toBe('req_local_1');
  });

  it('parses the synthetic envelope and measured usage', async () => {
    const payload = buildOpenAiResponsesRequest(INPUT);
    const response = await transport.send(request('/v1/responses', JSON.stringify(payload)));
    const parsed = parseOpenAiResponsesEnvelope(JSON.parse(response.body), response.requestId);
    expect(parsed.receipt).toMatchObject({
      responseId: 'resp_local_1',
      requestId: 'req_local_1',
      reportedModel: OPENAI_STRUCTURED_EXTRACTION_MODEL,
      status: 'completed',
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 30,
      reasoningTokens: 5,
    });
    const output = toRawProviderOutput(
      parsed,
      SCHEMA,
      { maxOutputFields: 32, maxValueChars: 2_000, maxEvidenceChars: 200 },
      { id: 'openai-responses', version: 'openai-responses-1' },
    );
    expect(output.fields[0]).toMatchObject({ field: 'invoiceNumber', value: 'A-123' });
  });

  it('times out locally and aborts the socket', async () => {
    await expect(
      transport.send(request('/slow', '{}', { timeoutMs: 50 })),
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  it('cancels an in-flight local request through the signal', async () => {
    const controller = new AbortController();
    const pending = transport.send(
      request('/slow', '{}', { timeoutMs: 5_000, signal: controller.signal }),
    );
    setTimeout(() => controller.abort(), 25);
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('returns a provider error status without pretending it is a valid envelope', async () => {
    const response = await transport.send(request('/error', '{}'));
    expect(response.status).toBe(400);
    expect(() => parseOpenAiResponsesEnvelope(JSON.parse(response.body))).toThrow();
  });

  it('classifies a refusal and an incomplete response', async () => {
    const refusal = await transport.send(request('/refusal', '{}'));
    const refusalEnvelope = parseOpenAiResponsesEnvelope(JSON.parse(refusal.body));
    expect(refusalEnvelope.refusal).toBe('no');

    const incomplete = await transport.send(request('/incomplete', '{}'));
    const incompleteEnvelope = parseOpenAiResponsesEnvelope(JSON.parse(incomplete.body));
    expect(incompleteEnvelope.receipt.status).toBe('incomplete');
    expect(incompleteEnvelope.incompleteReason).toBe('max_output_tokens');
  });

  it('rejects authority keys in a hostile model answer', async () => {
    const response = await transport.send(request('/hostile', '{}'));
    const parsed = parseOpenAiResponsesEnvelope(JSON.parse(response.body));
    expect(() =>
      toRawProviderOutput(
        parsed,
        SCHEMA,
        { maxOutputFields: 32, maxValueChars: 2_000, maxEvidenceChars: 200 },
        { id: 'openai-responses', version: 'openai-responses-1' },
      ),
    ).toThrow();
  });

  it('uses the synthetic secret only for this local request', async () => {
    expect(received.every((entry) => entry.headers.authorization === 'Bearer SYNTHETIC_F541_SECRET')).toBe(
      true,
    );
    expect(JSON.stringify(received.map((entry) => entry.body))).not.toContain(
      'SYNTHETIC_F541_SECRET',
    );
  });

  it('reports a network failure as a bounded transport error', async () => {
    await expect(
      transport.send(request('/v1/responses', '{}', { port: 1, timeoutMs: 100 })),
    ).rejects.toBeInstanceOf(ExternalTransportError);
  });
});
