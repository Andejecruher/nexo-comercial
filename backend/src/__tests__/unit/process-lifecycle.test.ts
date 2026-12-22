import { performance } from 'node:perf_hooks';
import { ProcessLifecycle, AdmissionClosedError, isAdmissionOpen, initProcessLifecycle, getProcessLifecycle } from '../../utils/process-lifecycle';

describe('ProcessLifecycle', () => {
  it('starts in starting state with admission closed', () => {
    const lc = new ProcessLifecycle(1000);
    expect(lc.getState()).toBe('starting');
    expect(lc.isAdmissionOpen()).toBe(false);
    expect(lc.isReady()).toBe(false);
  });

  it('markReady opens admission', () => {
    const lc = new ProcessLifecycle(1000);
    lc.markReady();
    expect(lc.getState()).toBe('ready');
    expect(lc.isAdmissionOpen()).toBe(true);
    expect(lc.isReady()).toBe(true);
  });

  it('markReady is idempotent and only from starting', () => {
    const lc = new ProcessLifecycle(1000);
    lc.markReady();
    lc.markReady();
    expect(lc.getState()).toBe('ready');
  });

  it('tracks active operations and removes on settle', async () => {
    const lc = new ProcessLifecycle(1000);
    let resolveFn: () => void;
    const p = new Promise<void>((r) => (resolveFn = r));
    void lc.track('op', p);
    expect(lc.getActiveCount()).toBe(1);
    resolveFn!();
    await p;
    await new Promise((r) => setTimeout(r, 10));
    expect(lc.getActiveCount()).toBe(0);
  });

  it('shutdown is idempotent', async () => {
    const lc = new ProcessLifecycle(1000);
    lc.markReady();
    const runner = jest.fn(async () => undefined);
    const p1 = lc.shutdown('SIGTERM', runner);
    const p2 = lc.shutdown('SIGINT', runner);
    expect(p1).toBe(p2);
    await p1;
    expect(runner).toHaveBeenCalledTimes(1);
    expect(lc.getState()).toBe('stopped');
    expect(lc.isAdmissionOpen()).toBe(false);
    expect(lc.isDraining()).toBe(true);
  });

  it('shutdown closes admission before runner completes', async () => {
    const lc = new ProcessLifecycle(1000);
    lc.markReady();
    let admissionDuring = true;
    const runner = async () => {
      admissionDuring = lc.isAdmissionOpen();
    };
    await lc.shutdown('SIGTERM', runner);
    expect(admissionDuring).toBe(false);
  });

  it('drainActiveOperations respects deadline', async () => {
    const lc = new ProcessLifecycle(50);
    const never = new Promise(() => {});
    void lc.track('never', never);
    const deadline = performance.now() + 30;
    const res = await lc.drainActiveOperations(deadline);
    expect(res.remaining).toBe(1);
  });

  it('remainingMs is 0 after shutdown', async () => {
    const lc = new ProcessLifecycle(1000);
    lc.markReady();
    await lc.shutdown('SIGTERM', async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(lc.remainingMs()).toBe(0);
  });

  it('markDraining closes admission early and shutdown later runs the real runner', async () => {
    const lc = new ProcessLifecycle(1000);
    lc.markReady();
    lc.markDraining();
    expect(lc.getState()).toBe('draining');
    expect(lc.isAdmissionOpen()).toBe(false);
    const runner = jest.fn(async () => undefined);
    await lc.shutdown('SIGTERM', runner);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(lc.getState()).toBe('stopped');
  });

  it('markDraining does not reopen via markReady', () => {
    const lc = new ProcessLifecycle(1000);
    lc.markStarting();
    lc.markDraining();
    lc.markReady();
    expect(lc.getState()).toBe('draining');
    expect(lc.isAdmissionOpen()).toBe(false);
  });

  it('snapshot reflects state', () => {
    const lc = new ProcessLifecycle(1000);
    const snap = lc.snapshot();
    expect(snap.state).toBe('starting');
    expect(snap.activeOperations).toBe(0);
    expect(snap.admissionOpen).toBe(false);
  });
});

describe('module helpers', () => {
  it('initProcessLifecycle returns singleton', () => {
    const a = initProcessLifecycle(1000);
    const b = initProcessLifecycle(2000);
    expect(a).toBe(b);
    expect(getProcessLifecycle()).toBe(a);
  });

  it('isAdmissionOpen is a function', () => {
    expect(typeof isAdmissionOpen).toBe('function');
  });
});

describe('AdmissionClosedError', () => {
  it('is Error with name', () => {
    const e = new AdmissionClosedError();
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('AdmissionClosedError');
  });
});
