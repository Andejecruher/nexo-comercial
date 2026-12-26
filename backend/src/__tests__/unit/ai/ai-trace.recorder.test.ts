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
  };
  return { repo, recorder: new AiTraceRecorder(repo, 'run', 'correlation', new Date(0)) };
}

describe('AiTraceRecorder', () => {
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
});
