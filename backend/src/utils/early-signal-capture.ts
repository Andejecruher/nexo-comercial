import { ProcessLifecycle } from './process-lifecycle';

/**
 * Captures SIGTERM/SIGINT that arrive before the process has finished starting.
 *
 * Handlers are installed as early as possible (before connecting to PostgreSQL
 * or building processors) so a signal during startup is never lost. The real
 * shutdown runner is registered later, once startup has completed; any signal
 * captured in the meantime is replayed against it.
 */
export interface EarlySignalCapture {
  readonly earlySignal: NodeJS.Signals | null;
  registerShutdown(shutdown: (signal: NodeJS.Signals) => void): void;
  replay(): void;
}

export function createEarlySignalCapture(lifecycle: ProcessLifecycle): EarlySignalCapture {
  let captured: NodeJS.Signals | null = null;
  let shutdown: ((signal: NodeJS.Signals) => void) | null = null;

  const earlyHandler = (signal: NodeJS.Signals): void => {
    if (shutdown) {
      shutdown(signal);
      return;
    }
    captured = signal;
    // Close admission so no new work is claimed while startup is still running.
    // Do not bind a no-op shutdown runner here: the real runner registered later
    // must own the shutdown promise and run cleanup against the captured deadline.
    lifecycle.markDraining();
  };

  process.on('SIGTERM', earlyHandler);
  process.on('SIGINT', earlyHandler);

  return {
    get earlySignal() {
      return captured;
    },
    registerShutdown(next: (signal: NodeJS.Signals) => void): void {
      shutdown = next;
    },
    replay(): void {
      if (captured) {
        const signal = captured;
        captured = null;
        if (shutdown) shutdown(signal);
      }
    },
  };
}
