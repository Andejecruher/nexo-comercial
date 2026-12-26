import { describe, expect, it, jest } from '@jest/globals';
import { AiTraceRecorder } from '../../../ai/tracing/ai-trace.recorder';
import type { AiTraceRepository } from '../../../repositories/ai-trace.repository';

function setup() {
  const repo = {
    createStep: jest.fn<AiTraceRepository['createStep']>().mockResolvedValue(undefined),
    updateRunSummary: jest.fn<AiTraceRepository['updateRunSummary']>().mockResolvedValue(undefined),
    linkOutboundToRun: jest
      .fn<AiTraceRepository['linkOutboundToRun']>()
      .mockResolvedValue(undefined),
    readRunLineSecrets: jest.fn<() => Promise<readonly string[]>>().mockResolvedValue([]),
  };
  return { repo, recorder: new AiTraceRecorder(repo, 'run', 'correlation', new Date(0)) };
}

describe('AiTraceRecorder', () => {
  it('redacts known credential values even when no field label or token pattern is present', async () => {
    const { repo, recorder } = setup();
    const secret = 'fixture-opaque-current-line-value';
    const capture = () => ({
      reasoning: `provider reflected ${secret}`,
      assistantText: `reply ${secret}`,
      messages: [{ role: 'user' as const, content: secret, toolCallId: secret, name: secret }],
      tools: [{ name: secret }],
      toolCalls: [{ id: secret, name: secret }],
    });
    repo.readRunLineSecrets.mockResolvedValue([secret]);

    await recorder.recordLlmCall({ metadata: {} }, capture);

    const metadata = repo.createStep.mock.calls[0]?.[1].metadata;
    expect(metadata).toMatchObject({
      reasoning: 'provider reflected [Redactado]',
      assistantText: 'reply [Redactado]',
    });
    expect(JSON.stringify(metadata)).not.toContain(secret);
  });

  it('keeps legacy telemetry but drops new capture if the cached credential lookup fails', async () => {
    const { repo, recorder } = setup();
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    repo.readRunLineSecrets.mockRejectedValue(new Error('opaque-lookup-error'));
    try {
      const capture = () => ({
        reasoning: 'potentially-sensitive-line-value',
        assistantText: 'reply',
        messages: [{ role: 'user' as const, content: 'potentially-sensitive-line-value' }],
        tools: [{ name: 'potentially-sensitive-line-value' }],
        toolCalls: [{ id: 'tool', name: 'potentially-sensitive-line-value' }],
      });
      await Promise.all([
        recorder.recordLlmCall({ iteration: 1, metadata: { inputTokens: 2 } }, capture),
        recorder.recordLlmCall({ iteration: 2, metadata: { outputTokens: 3 } }, capture),
      ]);

      expect(repo.readRunLineSecrets).toHaveBeenCalledTimes(1);
      expect(repo.readRunLineSecrets).toHaveBeenCalledWith('run');
      expect(repo.createStep.mock.calls.map(([, step]) => step.metadata)).toEqual([
        { inputTokens: 2 },
        { outputTokens: 3 },
      ]);
      expect(JSON.stringify(warning.mock.calls)).not.toContain('opaque-lookup-error');
    } finally {
      warning.mockRestore();
    }
  });

  it('reserves sequence numbers before writes settle and totals usage even if a step write fails', async () => {
    const { repo, recorder } = setup();
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      repo.createStep.mockRejectedValueOnce(new Error('secret db connection details'));
      await Promise.all([
        recorder.recordRouting({ metadata: { routingReason: 'default_topic' } }),
        recorder.recordLlmCall({ iteration: 1, metadata: { inputTokens: 10, outputTokens: 5 } }),
        recorder.recordLlmCall({
          iteration: 2,
          metadata: { inputTokens: 2, outputTokens: 6, totalTokens: 9 },
        }),
      ]);
      await recorder.finalizeRun('completed', new Date(50));
      expect(repo.createStep.mock.calls.map(([, step]) => step.sequenceOrder)).toEqual([1, 2, 3]);
      expect(repo.updateRunSummary).toHaveBeenCalledWith('run', {
        terminationCode: 'completed',
        totalInputTokens: 12,
        totalOutputTokens: 11,
        totalTokens: 24,
        totalDurationMs: 50,
      });
      expect(warning).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warning.mock.calls)).not.toContain('secret db connection details');
    } finally {
      warning.mockRestore();
    }
  });

  it('redacts recursive secrets, snapshots, HTTP bodies and URLs without changing the source', async () => {
    const { repo, recorder } = setup();
    const metadata = {
      Authorization: 'Bearer value',
      apiKey: 'key',
      headers: { customAuth: 'private' },
      promptSnapshot: 'prompt',
      nested: [
        {
          'Set-Cookie': 'session',
          rawBody: 'raw',
          httpResponseBody: 'upstream',
          clientSecret: 'private',
          label: 'a'.repeat(700),
        },
      ],
      url: 'https://service.test/route?token=private',
      description: 'Called https://service.test/route?token=private',
    };
    await recorder.recordRouting({ metadata });
    expect(repo.createStep.mock.calls[0]?.[1].metadata).toEqual({
      nested: [{ label: 'a'.repeat(500) }],
    });
    expect(metadata.nested[0]?.rawBody).toBe('raw');
  });

  it('swallows failures in the summary and durable outbound link', async () => {
    const { repo, recorder } = setup();
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      repo.updateRunSummary.mockRejectedValueOnce(new Error('summary failure'));
      repo.linkOutboundToRun.mockRejectedValueOnce(new Error('outbound failure'));
      await expect(recorder.finalizeRun('completed')).resolves.toBeUndefined();
      await expect(
        recorder.recordOutbound('conversation', 'idempotency-key'),
      ).resolves.toBeUndefined();
      expect(warning).toHaveBeenCalledTimes(2);
      expect(repo.createStep).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it('applies the serialized byte cap even to legacy metadata', async () => {
    const { repo, recorder } = setup();
    await recorder.recordRouting({
      metadata: {
        routingReason: 'default_topic',
        ...Object.fromEntries(
          Array.from({ length: 60 }, (_, index) => [`field_${index}`, 'é🙂"\\'.repeat(100)]),
        ),
      },
    });

    const metadata = repo.createStep.mock.calls[0]?.[1].metadata;
    expect(metadata).toMatchObject({ routingReason: 'default_topic' });
    expect(Buffer.byteLength(JSON.stringify(metadata), 'utf8')).toBeLessThanOrEqual(16_384);
  });
});
