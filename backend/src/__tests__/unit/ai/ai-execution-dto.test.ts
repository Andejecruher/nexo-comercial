import { describe, expect, it } from '@jest/globals';
import type { AiRun } from '@prisma/client';
import {
  redactText,
  toExecutionAdmissionDto,
  toExecutionCancellationDto,
  toExecutionResultDto,
  toExecutionStatusDto,
} from '../../../ai/security/ai-execution-dto';

/**
 * Phase 2.8D.1 (PRE-5) — DTO sentinel projection.
 *
 * Every private field of an `AiRun` is filled with a unique sentinel. The
 * assertions are allowlist-based: the exact expected DTO is compared, so a new
 * column can never leak by accident, and every sentinel is checked absent from
 * the serialized response.
 */

const SENTINELS = {
  inputMessage: 'SENTINEL_INPUT_MESSAGE',
  promptSnapshot: 'SENTINEL_PROMPT_SNAPSHOT',
  errorMessage: 'SENTINEL_ERROR_MESSAGE',
  attemptToken: '11111111-1111-4111-8111-111111111111',
  configurationDigest: 'd'.repeat(64),
  policyIdentity: 'SENTINEL_POLICY_IDENTITY',
  leaseUntil: new Date('2099-01-01T00:00:00.000Z'),
  deadline: new Date('2099-01-02T00:00:00.000Z'),
  agentId: '22222222-2222-4222-8222-222222222222',
  promptId: '33333333-3333-4333-8333-333333333333',
  topicId: '44444444-4444-4444-8444-444444444444',
  citizenId: '55555555-5555-4555-8555-555555555555',
  lineId: '66666666-6666-4666-8666-666666666666',
  conversationId: '77777777-7777-4777-8777-777777777777',
  model: 'SENTINEL_MODEL',
};

function run(overrides: Partial<AiRun> = {}): AiRun {
  return {
    id: '88888888-8888-4888-8888-888888888888',
    principalKind: 'human_initiated',
    actorUserId: '99999999-9999-4999-8999-999999999999',
    sourceMessageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    configurationDigest: SENTINELS.configurationDigest,
    policyIdentity: SENTINELS.policyIdentity,
    deadline: SENTINELS.deadline,
    leaseUntil: SENTINELS.leaseUntil,
    attemptToken: SENTINELS.attemptToken,
    stopReason: null,
    maxToolCalls: 8,
    conversationId: SENTINELS.conversationId,
    citizenId: SENTINELS.citizenId,
    communicationLineId: SENTINELS.lineId,
    agentId: SENTINELS.agentId,
    topicId: SENTINELS.topicId,
    promptId: SENTINELS.promptId,
    provider: 'openai',
    model: SENTINELS.model,
    status: 'running',
    inputMessage: SENTINELS.inputMessage,
    promptSnapshot: SENTINELS.promptSnapshot,
    modelResponse: null,
    errorMessage: SENTINELS.errorMessage,
    steps: 0,
    maxSteps: 12,
    toolCallsCount: 0,
    correlationId: 'corr-1',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    finishedAt: null,
    ...overrides,
  } as AiRun;
}

function expectNoSentinels(dto: unknown): void {
  const serialized = JSON.stringify(dto);
  for (const sentinel of Object.values(SENTINELS)) {
    const text = sentinel instanceof Date ? sentinel.toISOString() : String(sentinel);
    expect(serialized).not.toContain(text);
  }
  expect(serialized).not.toContain('SENTINEL_');
}

describe('AI execution DTO projections', () => {
  it('status projects exactly the allowlisted fields', () => {
    const dto = toExecutionStatusDto(run());
    expect(dto).toEqual({
      executionId: '88888888-8888-4888-8888-888888888888',
      status: 'running',
      stopReason: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      finishedAt: null,
      correlationId: 'corr-1',
      sourceMessageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      statusUrl: '/api/v1/tenant/ai/executions/88888888-8888-4888-8888-888888888888',
    });
    expectNoSentinels(dto);
  });

  it('admission projects exactly the allowlisted fields', () => {
    const dto = toExecutionAdmissionDto(run(), false);
    expect(dto).toEqual({
      executionId: '88888888-8888-4888-8888-888888888888',
      status: 'running',
      correlationId: 'corr-1',
      replay: false,
      statusUrl: '/api/v1/tenant/ai/executions/88888888-8888-4888-8888-888888888888',
    });
    expectNoSentinels(dto);
  });

  it('result hides the model response while the run is live', () => {
    const dto = toExecutionResultDto(
      run({ modelResponse: 'SENTINEL_MODEL_RESPONSE live', status: 'running' }),
    );
    expect(dto).toEqual({
      executionId: '88888888-8888-4888-8888-888888888888',
      status: 'running',
      stopReason: null,
      finishedAt: null,
      summary: null,
      truncated: false,
    });
    expect(JSON.stringify(dto)).not.toContain('SENTINEL_MODEL_RESPONSE');
  });

  it('result redacts credentials and bounds the terminal summary', () => {
    const long = `Respuesta útil. Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789 ${'palabra '.repeat(100)}`;
    const dto = toExecutionResultDto(
      run({
        status: 'completed',
        finishedAt: new Date('2026-01-01T00:01:00.000Z'),
        modelResponse: long,
      }),
    );
    expect(dto.status).toBe('completed');
    expect(dto.summary?.length).toBeLessThanOrEqual(500);
    expect(dto.summary).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(dto.summary?.startsWith('Respuesta útil.')).toBe(true);
    expect(dto.truncated).toBe(true);
  });

  it('normalises an unknown status and an unknown stop reason', () => {
    const dto = toExecutionResultDto(
      run({ status: 'quarantined' as AiRun['status'], stopReason: 'SENTINEL_STOP_REASON' }),
    );
    expect(dto.status).toBe('running');
    expect(dto.stopReason).toBeNull();
  });

  it('cancellation projects exactly the allowlisted fields', () => {
    const dto = toExecutionCancellationDto(
      run({ status: 'skipped', stopReason: 'cancelled', finishedAt: new Date() }),
    );
    expect(dto).toEqual({
      executionId: '88888888-8888-4888-8888-888888888888',
      status: 'skipped',
      stopReason: 'cancelled',
      accepted: true,
    });
    expectNoSentinels(dto);
  });

  it('refuses to describe a row that is not an authenticated execution', () => {
    expect(() => toExecutionStatusDto(run({ sourceMessageId: null }))).toThrow(
      /not a projectable authenticated run/,
    );
  });

  it('redactText strips control characters, bearer tokens and long opaque values', () => {
    expect(redactText('ok\u0000\u0007done')).toBe('ok done');
    expect(redactText('Bearer abcdefghijklmnop')).toBe('Bearer [redacted]');
    expect(redactText(`sk-${'a'.repeat(40)}`)).toBe('[redacted]');
    expect(redactText('a'.repeat(40))).toBe('[redacted]');
    expect(redactText('   ')).toBeNull();
    expect(redactText(null)).toBeNull();
  });

  it.each([
    { nested: { config: { apiKey: 'SENTINEL_NESTED_CONFIG' } } },
    { headers: { authorization: 'SENTINEL_HEADER' } },
    { results: [{ raw: 'SENTINEL_RESULT' }] },
    { toolArgs: { secret: 'SENTINEL_TOOL_ARGS' } },
    { internal: 'SENTINEL_INTERNAL_ERROR' },
  ])('a payload shaped %# cannot reach a DTO', (attack) => {
    const row = run({ modelResponse: JSON.stringify(attack), status: 'failed' });
    const dtos = [
      toExecutionStatusDto(row),
      toExecutionAdmissionDto(row, true),
      toExecutionResultDto(row),
      toExecutionCancellationDto(row),
    ];
    const serialized = JSON.stringify(dtos);
    expect(serialized).not.toMatch(/SENTINEL_(NESTED_CONFIG|HEADER|RESULT|TOOL_ARGS|INTERNAL_ERROR)/);
  });
});
