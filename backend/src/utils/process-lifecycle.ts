import { performance } from 'node:perf_hooks';
/**
 * Minimal process lifecycle, admission control and active-operation tracking
 * for graceful shutdown (W2-B5).
 *
 * One instance per Node process. Worker and realtime relay initialise it early
 * (before connecting to PostgreSQL) so SIGTERM/SIGINT during startup are covered.
 */

export type LifecycleState = 'starting' | 'ready' | 'draining' | 'stopped';

export class AdmissionClosedError extends Error {
  constructor(message = 'admission closed') {
    super(message);
    this.name = 'AdmissionClosedError';
  }
}

export interface ProcessLifecycleSnapshot {
  state: LifecycleState;
  activeOperations: number;
  admissionOpen: boolean;
  startedAt: number | null;
  shutdownStartedAt: number | null;
  shutdownDeadline: number | null;
}

export class ProcessLifecycle {
  private state: LifecycleState = 'starting';
  private startedAt: number = performance.now();
  private shutdownStartedAt: number | null = null;
  private shutdownDeadline: number | null = null;
  private admissionOpen = false;
  private drainingPromise: Promise<void> | null = null;
  private readonly activeOps = new Set<Promise<unknown>>();
  private signalCount = 0;

  constructor(private readonly shutdownTimeoutMs: number) {}

  getState(): LifecycleState {
    return this.state;
  }

  isReady(): boolean {
    return this.state === 'ready';
  }

  isDraining(): boolean {
    return this.state === 'draining' || this.state === 'stopped';
  }

  isAdmissionOpen(): boolean {
    return this.admissionOpen && this.state === 'ready';
  }

  markReady(): void {
    if (this.state === 'starting') {
      this.state = 'ready';
      this.admissionOpen = true;
    }
  }

  markStarting(): void {
    this.state = 'starting';
    this.admissionOpen = false;
  }

  // --- active operation tracking ------------------------------------------

  track<T>(_name: string, promise: Promise<T>): Promise<T> {
    // Keep the registry bounded: finished promises are removed via finally.
    this.activeOps.add(promise);
    const cleanup = () => {
      this.activeOps.delete(promise);
    };
    promise.then(cleanup, cleanup);
    return promise;
  }

  getActiveCount(): number {
    return this.activeOps.size;
  }

  async drainActiveOperations(deadline: number): Promise<{ drained: number; remaining: number }> {
    const start = this.activeOps.size;
    let remaining = this.activeOps.size;
    // Wait for active ops but never beyond the deadline.
    const budget = Math.max(0, deadline - performance.now());
    if (budget <= 0 || this.activeOps.size === 0) {
      return { drained: start - this.activeOps.size, remaining: this.activeOps.size };
    }
    await Promise.race([
      Promise.allSettled(Array.from(this.activeOps)),
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, budget);
        t.unref?.();
      }),
    ]);
    remaining = this.activeOps.size;
    return { drained: start - remaining, remaining };
  }

  /**
   * Cierra la admisión e inicia el presupuesto de apagado sin vincular todavía
   * un runner de shutdown. Se usa cuando llega una señal antes de registrar el
   * runner real: conserva el deadline y evita que `shutdown()` quede atrapado
   * por un runner no-op previo.
   */
  markDraining(): void {
    if (this.state === 'stopped') return;
    this.admissionOpen = false;
    if (this.state !== 'draining') this.state = 'draining';
    if (this.shutdownStartedAt === null) {
      this.shutdownStartedAt = performance.now();
      this.shutdownDeadline = this.shutdownStartedAt + this.shutdownTimeoutMs;
    }
  }

  // --- shutdown -----------------------------------------------------------

  getShutdownTimeoutMs(): number {
    return this.shutdownTimeoutMs;
  }

  shutdown(_signal: string, runner: (deadline: number) => Promise<void>): Promise<void> {
    this.signalCount += 1;
    // Idempotent: reuse the in-flight shutdown promise.
    if (this.drainingPromise) {
      // Repeated signal: do not start a concurrent shutdown. If the budget is
      // already exhausted, force exit.
      if (performance.now() >= (this.shutdownDeadline ?? 0)) {
          process.exit(1);
      }
      return this.drainingPromise;
    }

    this.markDraining();

    this.drainingPromise = (async () => {
      try {
        await runner(this.shutdownDeadline as number);
      } finally {
        this.state = 'stopped';
      }
    })();

    return this.drainingPromise;
  }

  getSignalCount(): number {
    return this.signalCount;
  }

  snapshot(): ProcessLifecycleSnapshot {
    return {
      state: this.state,
      activeOperations: this.activeOps.size,
      admissionOpen: this.admissionOpen,
      startedAt: this.startedAt,
      shutdownStartedAt: this.shutdownStartedAt,
      shutdownDeadline: this.shutdownDeadline,
    };
  }

  remainingMs(): number {
    if (this.state === 'stopped') return 0;
    if (this.shutdownDeadline === null) return this.shutdownTimeoutMs;
    return Math.max(0, this.shutdownDeadline - performance.now());
  }
}

// Process-level singleton helpers.
let current: ProcessLifecycle | null = null;

export function initProcessLifecycle(shutdownTimeoutMs: number): ProcessLifecycle {
  if (!current) current = new ProcessLifecycle(shutdownTimeoutMs);
  return current;
}

export function getProcessLifecycle(): ProcessLifecycle | null {
  return current;
}

export function isAdmissionOpen(): boolean {
  return current ? current.isAdmissionOpen() : true;
}

export function assertAdmissionOpen(): void {
  if (current && !current.isAdmissionOpen()) {
    throw new AdmissionClosedError();
  }
}
