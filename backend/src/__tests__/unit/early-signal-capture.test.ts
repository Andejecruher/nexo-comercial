import { ProcessLifecycle } from '../../utils/process-lifecycle';
import { createEarlySignalCapture } from '../../utils/early-signal-capture';

function removeAddedListeners(before: {
  sigterm: NodeJS.SignalsListener[];
  sigint: NodeJS.SignalsListener[];
}): void {
  for (const listener of process.listeners('SIGTERM')) {
    if (!before.sigterm.includes(listener)) process.removeListener('SIGTERM', listener);
  }
  for (const listener of process.listeners('SIGINT')) {
    if (!before.sigint.includes(listener)) process.removeListener('SIGINT', listener);
  }
}

describe('createEarlySignalCapture', () => {
  let before: {
    sigterm: NodeJS.SignalsListener[];
    sigint: NodeJS.SignalsListener[];
  };

  beforeEach(() => {
    before = {
      sigterm: process.listeners('SIGTERM'),
      sigint: process.listeners('SIGINT'),
    };
  });

  afterEach(() => {
    removeAddedListeners(before);
  });

  it('closes admission and enters draining without binding a shutdown runner', () => {
    const lc = new ProcessLifecycle(1000);
    lc.markStarting();
    const capture = createEarlySignalCapture(lc);
    process.emit('SIGTERM', 'SIGTERM');
    expect(capture.earlySignal).toBe('SIGTERM');
    expect(lc.getState()).toBe('draining');
    expect(lc.isAdmissionOpen()).toBe(false);
    expect(lc.getState()).not.toBe('stopped');
  });

  it('delivers the captured signal to the real lifecycle shutdown runner on replay', async () => {
    const lc = new ProcessLifecycle(1000);
    lc.markStarting();
    const capture = createEarlySignalCapture(lc);
    process.emit('SIGTERM', 'SIGTERM');
    // A late markReady must not reopen admission after an early signal.
    lc.markReady();
    expect(lc.isAdmissionOpen()).toBe(false);

    const runner = jest.fn(async () => undefined);
    capture.registerShutdown((signal) => {
      void lc.shutdown(signal, runner);
    });
    capture.replay();

    await lc.shutdown('SIGTERM', runner);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(lc.getState()).toBe('stopped');
    expect(capture.earlySignal).toBeNull();
  });

  it('replays a captured signal once and keeps the last one', () => {
    const lc = new ProcessLifecycle(1000);
    lc.markStarting();
    const capture = createEarlySignalCapture(lc);
    process.emit('SIGTERM', 'SIGTERM');
    process.emit('SIGINT', 'SIGINT');
    expect(capture.earlySignal).toBe('SIGINT');
    const shutdown = jest.fn();
    capture.registerShutdown(shutdown);
    capture.replay();
    capture.replay();
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(shutdown).toHaveBeenCalledWith('SIGINT');
    expect(capture.earlySignal).toBeNull();
  });

  it('forwards signals directly once shutdown is registered', () => {
    const lc = new ProcessLifecycle(1000);
    lc.markStarting();
    const capture = createEarlySignalCapture(lc);
    const shutdown = jest.fn();
    capture.registerShutdown(shutdown);
    process.emit('SIGINT', 'SIGINT');
    expect(shutdown).toHaveBeenCalledWith('SIGINT');
  });
});
