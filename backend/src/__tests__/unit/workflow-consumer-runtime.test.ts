import {
  WorkflowConsumerConfigurationError,
  WorkflowConsumerRuntime,
  type WorkflowConsumer,
} from '../../services/workflows/workflow-consumer-runtime';

function fakeConsumer(): WorkflowConsumer & { calls: number } {
  const consumer = {
    calls: 0,
    async runOnce() {
      consumer.calls += 1;
      return { kind: 'idle' };
    },
  };
  return consumer;
}

describe('WorkflowConsumerRuntime', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not poll anything when the master switch is off', async () => {
    const runner = fakeConsumer();
    const runtime = new WorkflowConsumerRuntime({
      enabled: false,
      pollIntervalMs: 100,
      runner: { gate: true, consumer: runner },
    });
    runtime.start();
    await jest.advanceTimersByTimeAsync(500);
    expect(runner.calls).toBe(0);
    expect(runtime.snapshot().consumers).toEqual([]);
    await runtime.stop();
  });

  it('never starts a consumer whose gate is off', async () => {
    const ai = fakeConsumer();
    const runtime = new WorkflowConsumerRuntime({
      enabled: true,
      pollIntervalMs: 100,
      aiWorker: { gate: false, consumer: ai },
    });
    runtime.start();
    await jest.advanceTimersByTimeAsync(500);
    expect(ai.calls).toBe(0);
    await runtime.stop();
  });

  it('fails closed when a gate is on without a constructed consumer', () => {
    expect(
      () =>
        new WorkflowConsumerRuntime({
          enabled: true,
          pollIntervalMs: 100,
          runner: { gate: true },
        }),
    ).toThrow(WorkflowConsumerConfigurationError);
  });

  it('fails closed when a quotation worker is declared without a constructed consumer', () => {
    expect(
      () =>
        new WorkflowConsumerRuntime({
          enabled: true,
          pollIntervalMs: 100,
          quotationWorker: { gate: true },
        }),
    ).toThrow(WorkflowConsumerConfigurationError);
  });

  it('polls the quotation worker when its gate and consumer are present', async () => {
    const quotation = fakeConsumer();
    const runtime = new WorkflowConsumerRuntime({
      enabled: true,
      pollIntervalMs: 100,
      quotationWorker: { gate: true, consumer: quotation },
    });
    runtime.start();
    await jest.advanceTimersByTimeAsync(250);
    expect(quotation.calls).toBe(3);
    await runtime.stop();
  });

  it('rejects an invalid poll interval', () => {
    expect(
      () => new WorkflowConsumerRuntime({ enabled: true, pollIntervalMs: 0 }),
    ).toThrow(WorkflowConsumerConfigurationError);
    expect(
      () => new WorkflowConsumerRuntime({ enabled: true, pollIntervalMs: 300_001 }),
    ).toThrow(WorkflowConsumerConfigurationError);
  });

  it('registers one interval per consumer and never duplicates it', async () => {
    const runner = fakeConsumer();
    const ai = fakeConsumer();
    const runtime = new WorkflowConsumerRuntime({
      enabled: true,
      pollIntervalMs: 100,
      runner: { gate: true, consumer: runner },
      aiWorker: { gate: true, consumer: ai },
    });
    runtime.start();
    runtime.start();
    await jest.advanceTimersByTimeAsync(350);
    // Immediate cycle + three ticks, not doubled by the second start().
    expect(runner.calls).toBe(4);
    expect(ai.calls).toBe(4);

    await runtime.stop();
    await jest.advanceTimersByTimeAsync(500);
    expect(runner.calls).toBe(4);
    expect(ai.calls).toBe(4);
  });

  it('does not overlap a slow cycle with the next tick', async () => {
    let release: (() => void) | undefined;
    let calls = 0;
    const slow: WorkflowConsumer = {
      runOnce: () => {
        calls += 1;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    };
    const runtime = new WorkflowConsumerRuntime({
      enabled: true,
      pollIntervalMs: 100,
      runner: { gate: true, consumer: slow },
    });
    runtime.start();
    await jest.advanceTimersByTimeAsync(500);
    expect(calls).toBe(1);
    release?.();
    await jest.advanceTimersByTimeAsync(100);
    expect(calls).toBe(2);
    release?.();
    await runtime.stop();
  });

  it('keeps polling after a failed cycle', async () => {
    let calls = 0;
    const flaky: WorkflowConsumer = {
      async runOnce() {
        calls += 1;
        if (calls === 1) throw new Error('transient');
        return { kind: 'idle' };
      },
    };
    const runtime = new WorkflowConsumerRuntime({
      enabled: true,
      pollIntervalMs: 100,
      runner: { gate: true, consumer: flaky },
    });
    runtime.start();
    await jest.advanceTimersByTimeAsync(250);
    expect(calls).toBeGreaterThanOrEqual(2);
    await runtime.stop();
  });
});
