import type { Prisma } from '@prisma/client';
import type {
  AiTraceRepository,
  RunTerminationCode,
  TraceStepWrite,
} from '../../repositories/ai-trace.repository';
import { createStructuredLogger } from '../../utils/structured-logger';
import type { AIUsage } from '../core/types';

const log = createStructuredLogger('AiTraceRecorder');
const OMITTED_KEYS = new Set([
  'authorization',
  'authorizationheader',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'xapikey',
  'apikey',
  'token',
  'accesstoken',
  'bearertoken',
  'refreshtoken',
  'secret',
  'clientsecret',
  'secretkey',
  'password',
  'headers',
  'requestheaders',
  'responseheaders',
  'httpheaders',
  'externalheaders',
  'promptsnapshot',
  'promptcontent',
  'body',
  'rawbody',
  'httpbody',
  'httprequestbody',
  'httpresponsebody',
  'responsebody',
  'requestbody',
  'raw',
  'rawrequest',
  'rawresponse',
  'inputpayload',
  'outputpayload',
  'url',
]);
const MAX_STRING_LENGTH = 500;
const MAX_METADATA_ENTRIES = 100;
const UNSAFE_STRING = /https?:\/\/\S*[?#]|\bBearer\s+\S+/i;

function sanitizeMetadata(metadata: Record<string, unknown> = {}): Prisma.InputJsonObject {
  let remaining = MAX_METADATA_ENTRIES;
  const sanitize = (value: unknown, depth: number): Prisma.InputJsonValue | undefined => {
    if (--remaining < 0 || depth > 5) return undefined;
    if (typeof value === 'string') {
      return UNSAFE_STRING.test(value) ? undefined : value.slice(0, MAX_STRING_LENGTH);
    }
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      return value;
    }
    if (Array.isArray(value)) {
      const entries: Prisma.InputJsonValue[] = [];
      for (const entry of value) {
        if (remaining <= 0) break;
        const safe = sanitize(entry, depth + 1);
        if (safe !== undefined) entries.push(safe);
      }
      return entries;
    }
    if (value && typeof value === 'object') {
      const entries: Array<[string, Prisma.InputJsonValue]> = [];
      for (const [key, entry] of Object.entries(value)) {
        if (remaining <= 0) break;
        if (OMITTED_KEYS.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''))) continue;
        if (UNSAFE_STRING.test(key)) continue;
        const safe = sanitize(entry, depth + 1);
        if (safe !== undefined) entries.push([key.slice(0, MAX_STRING_LENGTH), safe]);
      }
      return Object.fromEntries(entries);
    }
    return undefined;
  };
  return sanitize(metadata, 0) as Prisma.InputJsonObject;
}

type StepInput = Omit<
  TraceStepWrite,
  'sequenceOrder' | 'stepType' | 'name' | 'status' | 'metadata'
> & {
  name?: string;
  status?: TraceStepWrite['status'];
  metadata?: Record<string, unknown>;
};

type LlmStep = StepInput & { metadata: Record<string, unknown> & AIUsage };

export class AiTraceRecorder {
  private sequenceOrder = 0;
  private readonly usage: AIUsage = {};

  constructor(
    private readonly repo: Pick<
      AiTraceRepository,
      'createStep' | 'updateRunSummary' | 'linkOutboundToRun'
    >,
    private readonly runId: string,
    private readonly correlationId: string,
    private readonly startedAt: Date,
  ) {}

  recordRouting(step: StepInput): Promise<void> {
    return this.record('routing', step);
  }

  recordLlmCall(step: LlmStep): Promise<void> {
    return this.record('llm_call', step, () => {
      const { inputTokens, outputTokens, totalTokens } = step.metadata;
      this.addTokens('inputTokens', inputTokens);
      this.addTokens('outputTokens', outputTokens);
      this.addTokens(
        'totalTokens',
        totalTokens ??
          (inputTokens !== undefined && outputTokens !== undefined
            ? inputTokens + outputTokens
            : undefined),
      );
    });
  }

  recordToolCall(step: StepInput): Promise<void> {
    return this.record('tool_call', step);
  }

  recordToolRejected(step: StepInput): Promise<void> {
    return this.record('tool_rejected', { status: 'blocked', ...step });
  }

  recordStateTransition(step: StepInput): Promise<void> {
    return this.record('state_transition', step);
  }

  recordGuardrail(step: StepInput): Promise<void> {
    return this.record('guardrail', step);
  }

  async recordOutbound(conversationId: string, idempotencyKey: string): Promise<void> {
    const startedAt = new Date();
    await this.attempt('link_outbound', async () => {
      const link = await this.repo.linkOutboundToRun(this.runId, conversationId, idempotencyKey);
      if (link) {
        await this.record('outbound', { name: 'enqueued', startedAt, metadata: { ...link } });
      } else {
        this.warn('outbound_not_found');
      }
    });
  }

  finalizeRun(terminationCode: RunTerminationCode, finishedAt = new Date()): Promise<void> {
    return this.attempt('finalize_run', () =>
      this.repo.updateRunSummary(this.runId, {
        terminationCode,
        totalInputTokens: this.usage.inputTokens,
        totalOutputTokens: this.usage.outputTokens,
        totalTokens: this.usage.totalTokens,
        totalDurationMs: Math.max(0, finishedAt.getTime() - this.startedAt.getTime()),
      }),
    );
  }

  private addTokens(key: keyof AIUsage, value?: number): void {
    if (value !== undefined && Number.isSafeInteger(value) && value >= 0) {
      this.usage[key] = (this.usage[key] ?? 0) + value;
    }
  }

  private record(
    stepType: TraceStepWrite['stepType'],
    step: StepInput,
    beforeWrite?: () => void,
  ): Promise<void> {
    const sequenceOrder = ++this.sequenceOrder;
    return this.attempt(stepType, async () => {
      beforeWrite?.();
      const {
        metadata,
        name,
        status = 'ok',
        startedAt = new Date(),
        finishedAt = new Date(),
      } = step;
      await this.repo.createStep(this.runId, {
        sequenceOrder,
        stepType,
        name: name
          ? UNSAFE_STRING.test(name)
            ? stepType
            : name.slice(0, MAX_STRING_LENGTH)
          : stepType,
        status,
        toolCallId: step.toolCallId,
        iteration: step.iteration,
        startedAt,
        finishedAt,
        durationMs: step.durationMs ?? Math.max(0, finishedAt.getTime() - startedAt.getTime()),
        metadata: sanitizeMetadata(metadata),
      });
    });
  }

  private async attempt(operation: string, write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch {
      this.warn(operation);
    }
  }

  private warn(operation: string): void {
    try {
      log('warn', 'ai_trace.write_failed', this.correlationId, { operation, runId: this.runId });
    } catch {
      // La salida del logger tampoco debe afectar el turno.
    }
  }
}
