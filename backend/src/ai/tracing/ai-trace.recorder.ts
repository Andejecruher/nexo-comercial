import type { Prisma } from '@prisma/client';
import type {
  AiTraceRepository,
  RunTerminationCode,
  TraceStepWrite,
} from '../../repositories/ai-trace.repository';
import { createStructuredLogger } from '../../utils/structured-logger';
import type { AIMessage, AIToolCall, AIToolDefinition, AIUsage } from '../core/types';
import { redactTraceText } from './trace-redaction';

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
const MAX_METADATA_BYTES = 16_384;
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

interface LlmCapture {
  messages: readonly AIMessage[];
  tools: readonly Pick<AIToolDefinition, 'name'>[];
  reasoning?: string;
  assistantText?: string;
  toolCalls?: readonly Pick<AIToolCall, 'id' | 'name'>[];
}

interface LlmCaptureSnapshot {
  messages: readonly Pick<AIMessage, 'role' | 'content' | 'toolCallId' | 'name'>[];
  tools: readonly string[];
  reasoning?: string;
  assistantText?: string;
  toolCalls: readonly Pick<AIToolCall, 'id' | 'name'>[];
}

type TraceRecorderRepository = Pick<
  AiTraceRepository,
  'createStep' | 'updateRunSummary' | 'linkOutboundToRun'
> &
  Partial<Pick<AiTraceRepository, 'readRunLineSecrets'>>;

const jsonBytes = (value: Prisma.InputJsonValue | null): number =>
  Buffer.byteLength(JSON.stringify(value), 'utf8');

function boundedMetadata(metadata: Prisma.InputJsonObject, availableBytes: number) {
  const entries: [string, Prisma.InputJsonValue][] = [];
  let remaining = availableBytes - 2;
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined || value === null) continue;
    const bytes = jsonBytes(key) + 1 + jsonBytes(value) + (entries.length ? 1 : 0);
    if (bytes <= remaining) {
      entries.push([key, value]);
      remaining -= bytes;
    }
  }
  return Object.fromEntries(entries);
}

function fitTraceText(safe: string, maxJsonBytes: number): string {
  if (jsonBytes(safe) <= maxJsonBytes) return safe;
  const suffix = '… [Truncado]';
  let remaining = maxJsonBytes - jsonBytes(suffix);
  if (remaining < 0) return '';
  let result = '';
  for (const character of safe) {
    remaining -= jsonBytes(character) - 2;
    if (remaining < 0) break;
    result += character;
  }
  return result + suffix;
}

function snapshotMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content.slice(0, MAX_METADATA_ENTRIES)) {
    if (!part || typeof part !== 'object') continue;
    const { type, text } = part as Record<string, unknown>;
    if (
      (type === 'text' || type === 'input_text' || type === 'output_text') &&
      typeof text === 'string'
    ) {
      parts.push(text);
    } else if (type === 'image' || type === 'image_url' || type === 'input_image') {
      parts.push('[imagen]');
    } else if (type === 'audio' || type === 'input_audio' || type === 'audio_url') {
      parts.push('[audio]');
    } else if (type === 'video' || type === 'video_url' || type === 'input_video') {
      parts.push('[video]');
    } else if (type === 'file' || type === 'input_file' || type === 'document') {
      parts.push('[archivo]');
    }
  }
  return parts.join('\n');
}

function snapshotLlmCapture(capture: LlmCapture): LlmCaptureSnapshot {
  return {
    messages: capture.messages.slice(0, MAX_METADATA_ENTRIES).map((message) => ({
      role: message.role,
      content: message.role === 'system' ? '' : snapshotMessageText(message.content),
      toolCallId: message.toolCallId,
      name: message.name,
    })),
    tools: capture.tools.slice(0, MAX_METADATA_ENTRIES).map(({ name }) => name),
    reasoning: capture.reasoning,
    assistantText: capture.assistantText,
    toolCalls:
      capture.toolCalls?.slice(0, MAX_METADATA_ENTRIES).map(({ id, name }) => ({ id, name })) ?? [],
  };
}

function llmMetadata(
  telemetry: Prisma.InputJsonObject,
  capture: LlmCaptureSnapshot,
  secrets: readonly string[],
): Prisma.InputJsonObject {
  const emptyDetail = {
    messagesSent: [],
    toolsOffered: [],
    reasoning: null,
    assistantText: null,
    toolCallsRequested: [],
  };
  const detailBytes = jsonBytes(emptyDetail);
  const legacy = boundedMetadata(telemetry, MAX_METADATA_BYTES - detailBytes + 1);
  let remaining = MAX_METADATA_BYTES - jsonBytes(legacy) - detailBytes + 1;
  const addText = (value: string | undefined) => {
    const limit = Math.min(3072, remaining + jsonBytes(null));
    if (!value?.trim() || limit < 8) return null;
    const safe = fitTraceText(redactTraceText(value, limit, secrets), limit);
    if (!safe) return null;
    remaining -= jsonBytes(safe) - jsonBytes(null);
    return safe;
  };
  const addList = <T>(
    source: readonly T[],
    maxBytes: number,
    summarize: (value: T) => Prisma.InputJsonValue,
  ) => {
    const output: Prisma.InputJsonValue[] = [];
    let budget = Math.min(maxBytes, remaining);
    for (const value of source) {
      if (budget <= 0 || output.length === MAX_METADATA_ENTRIES) break;
      const entry = summarize(value);
      const bytes = jsonBytes(entry) + (output.length ? 1 : 0);
      if (bytes > budget) break;
      output.push(entry);
      remaining -= bytes;
      budget -= bytes;
    }
    return output;
  };
  return {
    ...legacy,
    reasoning: addText(capture.reasoning),
    assistantText: addText(capture.assistantText),
    toolsOffered: addList(capture.tools, 1536, (tool) => redactTraceText(tool, 128, secrets)),
    toolCallsRequested: addList(capture.toolCalls, 2048, (call) => ({
      id: redactTraceText(call.id, 128, secrets),
      name: redactTraceText(call.name, 128, secrets),
    })),
    messagesSent: addList(capture.messages, 8192, (message) => ({
      role: message.role,
      contentPreview: redactTraceText(message.content, 1024, secrets),
      ...(message.toolCallId
        ? { toolCallId: redactTraceText(message.toolCallId, 128, secrets) }
        : {}),
      ...(message.name ? { toolName: redactTraceText(message.name, 128, secrets) } : {}),
    })),
  };
}

export class AiTraceRecorder {
  private sequenceOrder = 0;
  private readonly usage: AIUsage = {};
  private lineSecrets?: Promise<readonly string[] | undefined>;

  constructor(
    private readonly repo: TraceRecorderRepository,
    private readonly runId: string,
    private readonly correlationId: string,
    private readonly startedAt: Date,
  ) {}

  recordRouting(step: StepInput): Promise<void> {
    return this.record('routing', step);
  }

  recordLlmCall(step: LlmStep, capture?: () => LlmCapture): Promise<void> {
    return this.record(
      'llm_call',
      step,
      () => {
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
      },
      capture,
    );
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

  private async readLineSecrets(): Promise<readonly string[] | undefined> {
    try {
      return await this.repo.readRunLineSecrets?.(this.runId);
    } catch {
      this.warn('read_run_line_secrets');
      return undefined;
    }
  }

  private record(
    stepType: TraceStepWrite['stepType'],
    step: StepInput,
    beforeWrite?: () => void,
    llmCapture?: () => LlmCapture,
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
      const safeMetadata = sanitizeMetadata(metadata);
      // El orquestador puede modificar el historial en cuanto retorna esta llamada.
      const capture = llmCapture && snapshotLlmCapture(llmCapture());
      const secrets = capture && (await (this.lineSecrets ??= this.readLineSecrets()));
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
        metadata:
          capture && secrets
            ? llmMetadata(safeMetadata, capture, secrets)
            : boundedMetadata(safeMetadata, MAX_METADATA_BYTES),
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
