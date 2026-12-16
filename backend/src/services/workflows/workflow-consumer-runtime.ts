import { createStructuredLogger } from '../../utils/structured-logger';

/**
 * Phase 2.8D.5.1 - bounded polling runtime for the private workflow/AI
 * consumers.
 *
 * It is deliberately not a scheduler: the durable authority is PostgreSQL
 * (`FOR UPDATE SKIP LOCKED`, leases, attempt tokens). This runtime only decides
 * *whether* a consumer may poll and owns the process lifecycle:
 *
 * - a consumer never starts when its gate is off;
 * - a gate that is on without a constructed consumer is a configuration error
 *   (fail closed, never a silent no-op that would look like a running worker);
 * - one interval per consumer, never duplicated by a second `start()`;
 * - no overlapping `runOnce()` for the same consumer;
 * - `stop()` clears timers and waits for in-flight cycles;
 * - a failed cycle is logged and retried; it does not crash the process.
 */

export interface WorkflowConsumer {
  runOnce(): Promise<unknown>;
}

export interface WorkflowConsumerBinding {
  /** Operational gate. When false the consumer is never polled. */
  gate: boolean;
  /** Constructed consumer. Required when `gate` is true. */
  consumer?: WorkflowConsumer;
}

export interface WorkflowConsumerRuntimeOptions {
  /** Master switch: internal polling enabled in this process. */
  enabled: boolean;
  pollIntervalMs: number;
  runner?: WorkflowConsumerBinding;
  aiWorker?: WorkflowConsumerBinding;
  /** Private document processing consumer (Phase 2.8E.3). */
  documentWorker?: WorkflowConsumerBinding;
  /** Structured semantic extraction consumer (Phase 2.8E.4). */
  extractionWorker?: WorkflowConsumerBinding;
  /** Durable quotation request consumer (Phase 2.8E.5). */
  quotationWorker?: WorkflowConsumerBinding;
  logger?: ReturnType<typeof createStructuredLogger>;
}

interface ActiveConsumer {
  name: string;
  consumer: WorkflowConsumer;
  timer?: NodeJS.Timeout;
  inFlight?: Promise<void>;
  cycles: number;
}

const MIN_POLL_INTERVAL_MS = 50;
const MAX_POLL_INTERVAL_MS = 300_000;

export class WorkflowConsumerConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowConsumerConfigurationError';
  }
}

export class WorkflowConsumerRuntime {
  private readonly active: ActiveConsumer[] = [];
  private readonly log: ReturnType<typeof createStructuredLogger>;
  private readonly pollIntervalMs: number;
  private started = false;
  private stopped = false;

  constructor(options: WorkflowConsumerRuntimeOptions) {
    this.log = options.logger ?? createStructuredLogger('WorkflowConsumerRuntime');
    if (
      !Number.isInteger(options.pollIntervalMs) ||
      options.pollIntervalMs < MIN_POLL_INTERVAL_MS ||
      options.pollIntervalMs > MAX_POLL_INTERVAL_MS
    ) {
      throw new WorkflowConsumerConfigurationError(
        `WORKFLOW_CONSUMER_POLL_INTERVAL_INVALID: ${options.pollIntervalMs}`,
      );
    }
    this.pollIntervalMs = options.pollIntervalMs;

    const bindings: Array<[string, WorkflowConsumerBinding | undefined]> = [
      ['workflow-runner', options.runner],
      ['ai-worker', options.aiWorker],
      ['document-worker', options.documentWorker],
      ['extraction-worker', options.extractionWorker],
      ['quotation-worker', options.quotationWorker],
    ];
    for (const [name, binding] of bindings) {
      if (!binding?.gate) continue;
      if (!binding.consumer) {
        throw new WorkflowConsumerConfigurationError(
          `WORKFLOW_CONSUMER_UNAVAILABLE: ${name} is enabled without a constructed consumer`,
        );
      }
      if (options.enabled) {
        this.active.push({ name, consumer: binding.consumer, cycles: 0 });
      }
    }
  }

  /** Starts one interval per active consumer. Idempotent. */
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    for (const active of this.active) {
      this.schedule(active);
    }
  }

  /** Stops timers and waits for the cycles already running. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    const pending: Array<Promise<void>> = [];
    for (const active of this.active) {
      if (active.timer) clearInterval(active.timer);
      active.timer = undefined;
      if (active.inFlight) pending.push(active.inFlight);
    }
    await Promise.allSettled(pending);
  }

  /** Observable state for bootstrap tests; never used for authorization. */
  snapshot(): { started: boolean; stopped: boolean; consumers: Array<{ name: string; cycles: number }> } {
    return {
      started: this.started,
      stopped: this.stopped,
      consumers: this.active.map((active) => ({ name: active.name, cycles: active.cycles })),
    };
  }

  private schedule(active: ActiveConsumer): void {
    if (this.stopped || active.timer) return;
    // First cycle immediately, then a fixed interval; the in-flight guard
    // prevents a slow claim from overlapping the next tick.
    void this.tick(active);
    active.timer = setInterval(() => void this.tick(active), this.pollIntervalMs);
    active.timer.unref?.();
  }

  private async tick(active: ActiveConsumer): Promise<void> {
    if (this.stopped || active.inFlight) return;
    active.inFlight = active.consumer
      .runOnce()
      .then(() => {
        active.cycles += 1;
      })
      .catch((error: unknown) => {
        this.log('error', 'workflow.consumer.cycle_failed', undefined, {
          consumer: active.name,
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      })
      .finally(() => {
        active.inFlight = undefined;
      });
    await active.inFlight;
  }
}
