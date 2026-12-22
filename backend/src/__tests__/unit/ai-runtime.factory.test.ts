import { describe, expect, it, jest } from '@jest/globals';
import { AiRuntimeFactory } from '../../services/orchestrator/ai-runtime.factory';

class RecoverableFactory extends (AiRuntimeFactory as new (deps: any) => any) {
  public attempts = 0;
  private shouldFail = true;

  public succeedOnNextBuild(): void {
    this.shouldFail = false;
  }

  protected async buildRuntime(): Promise<Record<string, unknown>> {
    this.attempts += 1;
    if (this.shouldFail) throw new Error('temporary import failure');
    return { ready: true };
  }
}

describe('AiRuntimeFactory recovery', () => {
  it('retries after a transient failure without restarting the process', async () => {
    const factory = new RecoverableFactory({} as never);

    await expect((factory as any).buildOrchestrator('corr-1')).rejects.toThrow('temporary');
    expect((factory as any).attempts).toBe(1);

    (factory as any).succeedOnNextBuild();
    const orchestrator = await (factory as any).buildOrchestrator('corr-2');

    expect(orchestrator).toBeDefined();
    expect((factory as any).attempts).toBe(2);
  });

  it('shares one in-flight initialization across concurrent callers', async () => {
    const factory = new RecoverableFactory({} as never);
    (factory as any).succeedOnNextBuild();
    let resolveBuild!: (value: Record<string, unknown>) => void;
    const pendingBuild = new Promise<Record<string, unknown>>((resolve) => {
      resolveBuild = resolve;
    });
    const originalBuild = (factory as any).buildRuntime.bind(factory);
    (factory as any).buildRuntime = jest.fn(() => pendingBuild);

    const first = (factory as any).buildOrchestrator('corr-a');
    const second = (factory as any).buildOrchestrator('corr-b');

    expect((factory as any).buildRuntime).toHaveBeenCalledTimes(1);

    resolveBuild({ ready: true });
    await expect(first).resolves.toBeDefined();
    await expect(second).resolves.toBeDefined();

    (factory as any).buildRuntime = originalBuild;
  });

  it('does not retry a permanent configuration error', async () => {
    class PermanentFactory extends (AiRuntimeFactory as new (deps: any) => any) {
      public attempts = 0;
      protected async buildRuntime(): Promise<Record<string, unknown>> {
        this.attempts += 1;
        throw Object.assign(new Error('Missing required environment variable'), {
          name: 'ConfigurationError',
        });
      }
    }

    const factory = new PermanentFactory({} as never);

    await expect((factory as any).buildOrchestrator('corr-1')).rejects.toThrow('Missing required');
    const attemptsBefore = (factory as any).attempts;

    await expect((factory as any).buildOrchestrator('corr-2')).rejects.toThrow('Missing required');

    expect((factory as any).attempts).toBe(attemptsBefore);
  });
});