import type {
  AiRun,
  AiTraceStep,
  MessageStatusValue,
  OutboxEventStatus,
  Prisma,
} from '@prisma/client';
import { redactTraceJson, redactTraceText } from '../ai/tracing/trace-redaction';
import { requireTenantId } from '../database/tenant-context';
import type { PrismaService } from '../services/prisma.service';

type TraceStepType =
  | 'routing'
  | 'llm_call'
  | 'tool_call'
  | 'tool_rejected'
  | 'state_transition'
  | 'guardrail'
  | 'outbound';

export type RunTerminationCode =
  | 'completed'
  | 'max_steps'
  | 'blocked_state'
  | 'handoff'
  | 'guardrail'
  | 'aborted'
  | 'error';

export interface TraceStepWrite {
  sequenceOrder: number;
  stepType: TraceStepType;
  name: string;
  status: 'ok' | 'error' | 'blocked' | 'skipped';
  toolCallId?: string;
  iteration?: number;
  startedAt?: Date;
  finishedAt?: Date;
  durationMs?: number;
  metadata?: Prisma.InputJsonObject;
}

interface RunSummary {
  terminationCode: RunTerminationCode;
  totalDurationMs: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalTokens?: number;
}

interface OutboundTraceLink {
  outboundMessageId: string;
  outboxEventId: string;
}

type TicketTraceStep = Pick<
  AiTraceStep,
  'id' | 'sequenceOrder' | 'iteration' | 'stepType' | 'status' | 'startedAt' | 'durationMs'
> & { name?: string; metadata: Prisma.JsonObject };

type TicketTraceRun = Pick<
  AiRun,
  | 'id'
  | 'status'
  | 'provider'
  | 'routingReason'
  | 'terminationCode'
  | 'createdAt'
  | 'finishedAt'
  | 'totalInputTokens'
  | 'totalOutputTokens'
  | 'totalTokens'
  | 'totalDurationMs'
  | 'toolCallsCount'
> & {
  model?: string;
  topicSlug: string | null;
  inputMessage: string | null;
  promptSnapshot: string | null;
  modelResponse: string | null;
  deliveredMessage: string | null;
  deliveryStatus: MessageStatusValue | 'pending' | 'uncertain' | null;
  stepsTruncated: boolean;
  steps: TicketTraceStep[];
};

interface TicketTracePage {
  items: TicketTraceRun[];
  meta: { hasNextPage: boolean; nextCursor?: string };
}

const MAX_STEPS_PER_RUN = 100;
const MAX_TOOL_PAYLOAD_BYTES = 8192;
const MAX_STEP_INSPECTION_ITEMS = 48;
const LINE_REDACTION_FIELDS = {
  tenantId: true,
  whatsappAccessToken: true,
  whatsappAppSecret: true,
} as const;
const STEP_FIELDS: Record<TraceStepType, readonly string[]> = {
  routing: ['topicSlug', 'routingReason', 'promptSource', 'promptVersion'],
  llm_call: [
    'provider',
    'requestedModel',
    'reportedModel',
    'inputTokens',
    'outputTokens',
    'totalTokens',
    'finishReason',
    'toolCallsRequestedCount',
  ],
  tool_call: ['toolKind', 'internalKey', 'httpMethod', 'httpStatus', 'errorCategory', 'errorMessage'],
  tool_rejected: ['rejectionReason', 'toolName'],
  state_transition: ['confirmed', 'source'],
  guardrail: ['reason', 'action'],
  outbound: [],
};
const STATE_FIELDS = ['flowState', 'attendanceMode', 'botEnabled', 'departmentSlug'];

function jsonObject(value: Prisma.JsonValue | undefined): Prisma.JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function lineSecrets(line: {
  whatsappAccessToken: string | null;
  whatsappAppSecret: string | null;
}) {
  return [line.whatsappAccessToken, line.whatsappAppSecret]
    .filter((value): value is string => Boolean(value))
    .sort((a, b) => b.length - a.length);
}

function operationalLabel(value: string, secrets: readonly string[]): string | undefined {
  return /^[a-z0-9][a-z0-9_.:/ -]{0,119}$/i.test(value) &&
    !/https?:/i.test(value) &&
    redactTraceText(value, 512, secrets) === value
    ? value
    : undefined;
}

function selectScalars(
  source: Prisma.JsonObject,
  keys: readonly string[],
  secrets: readonly string[],
): Prisma.JsonObject {
  const result: Prisma.JsonObject = {};
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' || typeof value === 'boolean') result[key] = value;
    if (typeof value === 'string') {
      const label = operationalLabel(value, secrets);
      if (label !== undefined) result[key] = label;
    }
  }
  return result;
}

function publicText(value: unknown, secrets: readonly string[], maxBytes?: number): string | null {
  return typeof value === 'string' ? redactTraceText(value, maxBytes, secrets) : null;
}

function publicArray(
  value: unknown,
  item: (entry: Prisma.JsonValue) => Prisma.JsonValue | undefined,
): Prisma.JsonArray | null {
  if (!Array.isArray(value)) return null;
  return value.slice(0, MAX_STEP_INSPECTION_ITEMS).flatMap((entry) => {
    const safe = item(entry);
    return safe === undefined ? [] : [safe];
  });
}

function publicStepMetadata(
  stepType: string,
  value: Prisma.JsonValue,
  secrets: readonly string[],
): Prisma.JsonObject {
  if (!Object.prototype.hasOwnProperty.call(STEP_FIELDS, stepType)) return {};
  const source = jsonObject(value);
  const result = selectScalars(source, STEP_FIELDS[stepType as TraceStepType], secrets);
  if (stepType === 'llm_call') {
    result.messagesSent = publicArray(source.messagesSent, (entry) => {
      const message = jsonObject(entry);
      const fields = selectScalars(message, ['toolCallId', 'toolName'], secrets);
      const role = message.role;
      if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'tool') {
        return undefined;
      }
      return {
        ...fields,
        role,
        contentPreview:
          role === 'system' ? '' : (publicText(message.contentPreview, secrets, 2048) ?? ''),
      };
    });
    result.toolsOffered = publicArray(source.toolsOffered, (entry) =>
      typeof entry === 'string' ? operationalLabel(entry, secrets) : undefined,
    );
    result.reasoning = publicText(source.reasoning, secrets, 4096);
    result.assistantText = publicText(source.assistantText, secrets, 4096);
    result.toolCallsRequested = publicArray(source.toolCallsRequested, (entry) => {
      const fields = selectScalars(jsonObject(entry), ['id', 'name'], secrets);
      return typeof fields.id === 'string' && typeof fields.name === 'string' ? fields : undefined;
    });
  }
  if (stepType === 'state_transition') {
    for (const key of ['before', 'after']) {
      const state = selectScalars(jsonObject(source[key]), STATE_FIELDS, secrets);
      if (Object.keys(state).length) result[key] = state;
    }
  }
  if (stepType === 'tool_call') {
    const errorMessage = publicText(source.errorMessage, secrets, 1024);
    if (errorMessage) result.errorMessage = errorMessage;
  }
  return result;
}

function deliveryStatus(
  statuses: readonly { status: MessageStatusValue }[],
  outboxStatus?: OutboxEventStatus,
  messageState?: Prisma.JsonValue,
): TicketTraceRun['deliveryStatus'] {
  // El estado terminal y el avance se interpretan igual que en el historial.
  const observed = (['failed', 'read', 'delivered', 'sent'] as const).find((status) =>
    statuses.some((entry) => entry.status === status),
  );
  if (observed) return observed;
  if (outboxStatus === 'sent') return 'sent';
  if (messageState === 'uncertain') return 'uncertain';
  if (messageState === 'failed' || outboxStatus === 'dead_lettered') return 'failed';
  return outboxStatus ? 'pending' : null;
}

export class AiTraceRepository {
  constructor(
    private readonly prisma: Pick<
      PrismaService,
      'aiRun' | 'aiTraceStep' | 'message' | 'outboxEvent' | 'ticket' | '$queryRaw'
    >,
  ) {}

  async resolveTurnTicket(
    conversationId: string,
    inboundMessageIds: string[],
  ): Promise<string | undefined> {
    const tenantId = requireTenantId();
    const messages = await this.prisma.message.findMany({
      where: {
        id: { in: inboundMessageIds },
        tenantId,
        conversationId,
        direction: 'inbound',
        ticket: { is: { tenantId, conversationId } },
      },
      select: { ticketId: true },
    });
    const ticketId = messages[0]?.ticketId;
    if (
      ticketId &&
      messages.length === inboundMessageIds.length &&
      messages.every((message) => message.ticketId === ticketId)
    ) {
      return ticketId;
    }
    return undefined;
  }

  /** Solo para redactar la captura; estas credenciales nunca forman parte del DTO. */
  async readRunLineSecrets(runId: string): Promise<readonly string[]> {
    const tenantId = requireTenantId();
    const run = await this.prisma.aiRun.findUnique({
      where: { id: runId, tenantId, communicationLine: { tenantId } },
      select: { communicationLine: { select: LINE_REDACTION_FIELDS } },
    });
    if (run?.communicationLine.tenantId !== tenantId) {
      throw new Error('Trace communication line unavailable');
    }
    return lineSecrets(run.communicationLine);
  }

  async listTicketRuns({
    ticketId,
    limit,
    cursor,
  }: {
    ticketId: string;
    limit: number;
    cursor?: string;
  }): Promise<TicketTracePage | undefined> {
    const tenantId = requireTenantId();
    const ticket = await this.prisma.ticket.findUnique({
      where: { id: ticketId, tenantId },
      select: { conversationId: true },
    });
    if (!ticket) return undefined;
    const { conversationId } = ticket;
    const pageSize = Math.max(1, Math.min(20, limit));

    // Los runs históricos solo son elegibles si no falta ningún mensaje del turno
    // y todos son entrantes del mismo ticket. Validar antes del cast conserva
    // el lookup por PK y evita que un ID histórico inválido rompa la página.
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH eligible AS NOT MATERIALIZED (
        SELECT r.id, r.created_at
        FROM ai_runs r
        WHERE r.tenant_id = ${tenantId}::uuid AND r.conversation_id = ${conversationId}::uuid
          AND (
            r.ticket_id = ${ticketId}::uuid OR (
              r.ticket_id IS NULL AND cardinality(r.inbound_message_ids) > 0
              AND NOT EXISTS (
                SELECT 1 FROM unnest(r.inbound_message_ids) AS inbound(id)
                WHERE NOT EXISTS (
                  SELECT 1 FROM messages m
                  WHERE m.ticket_id = ${ticketId}::uuid
                    AND m.tenant_id = r.tenant_id AND m.conversation_id = r.conversation_id
                    AND m.direction = 'inbound'
                    AND m.id = CASE
                      WHEN inbound.id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      THEN inbound.id::uuid
                    END
                )
              )
            )
          )
      )
      SELECT id FROM eligible
      WHERE ${cursor ?? null}::uuid IS NULL OR (created_at, id) < (
        SELECT created_at, id FROM eligible WHERE id = ${cursor ?? null}::uuid
      )
      ORDER BY created_at DESC, id DESC
      LIMIT ${pageSize + 1}
    `;
    const ids = rows.slice(0, pageSize).map(({ id }) => id);
    const hasNextPage = rows.length > pageSize;
    const runs = ids.length
      ? await this.prisma.aiRun.findMany({
          where: { tenantId, conversationId, id: { in: ids }, communicationLine: { tenantId } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            status: true,
            provider: true,
            model: true,
            routingReason: true,
            terminationCode: true,
            totalInputTokens: true,
            totalOutputTokens: true,
            totalTokens: true,
            totalDurationMs: true,
            createdAt: true,
            finishedAt: true,
            toolCallsCount: true,
            inputMessage: true,
            promptSnapshot: true,
            modelResponse: true,
            topic: { select: { tenantId: true, slug: true } },
            communicationLine: { select: LINE_REDACTION_FIELDS },
            outboundMessageId: true,
            outboxEventId: true,
            traceSteps: {
              where: { tenantId },
              orderBy: { sequenceOrder: 'asc' },
              take: MAX_STEPS_PER_RUN + 1,
              select: {
                id: true,
                sequenceOrder: true,
                iteration: true,
                stepType: true,
                name: true,
                status: true,
                startedAt: true,
                durationMs: true,
                metadata: true,
                toolCall: {
                  select: {
                    tenantId: true,
                    runId: true,
                    toolName: true,
                    inputPayload: true,
                    outputPayload: true,
                    httpStatus: true,
                    tool: { select: { kind: true, tenantId: true } },
                  },
                },
              },
            },
          },
        })
      : [];

    const messageIds = runs.flatMap((run) =>
      run.outboundMessageId ? [run.outboundMessageId] : [],
    );
    const eventIds = runs.flatMap((run) => (run.outboxEventId ? [run.outboxEventId] : []));
    const [messages, events] = await Promise.all([
      messageIds.length
        ? this.prisma.message.findMany({
            where: {
              id: { in: messageIds },
              tenantId,
              conversationId,
              direction: 'outbound',
              OR: [{ ticketId }, { ticketId: null }],
            },
            select: {
              id: true,
              body: true,
              idempotencyKey: true,
              meta: true,
              statuses: { where: { tenantId }, select: { status: true } },
            },
          })
        : [],
      eventIds.length
        ? this.prisma.outboxEvent.findMany({
            where: { id: { in: eventIds }, tenantId, conversationId },
            select: { id: true, status: true, idempotencyKey: true },
          })
        : [],
    ]);
    const messagesById = new Map(messages.map((message) => [message.id, message]));
    const eventsById = new Map(events.map((event) => [event.id, event]));

    return {
      items: runs.map(
        ({
          traceSteps,
          model,
          topic,
          communicationLine,
          inputMessage,
          promptSnapshot,
          modelResponse,
          outboundMessageId,
          outboxEventId,
          routingReason,
          terminationCode,
          ...run
        }) => {
          const secrets =
            communicationLine?.tenantId === tenantId ? lineSecrets(communicationLine) : [];
          const message = outboundMessageId ? messagesById.get(outboundMessageId) : undefined;
          const event = outboxEventId ? eventsById.get(outboxEventId) : undefined;
          const eventStatus =
            message?.idempotencyKey && event?.idempotencyKey === message.idempotencyKey
              ? event.status
              : undefined;
          const routedTopic = jsonObject(
            traceSteps.find((step) => step.stepType === 'routing')?.metadata,
          ).topicSlug;
          const topicSlug =
            (typeof routedTopic === 'string' && operationalLabel(routedTopic, secrets)) ||
            (topic?.tenantId === tenantId && operationalLabel(topic.slug, secrets)) ||
            null;
          return {
            ...run,
            model: operationalLabel(model, secrets),
            topicSlug,
            routingReason: (routingReason && operationalLabel(routingReason, secrets)) || null,
            terminationCode:
              (terminationCode && operationalLabel(terminationCode, secrets)) || null,
            inputMessage: publicText(inputMessage, secrets),
            promptSnapshot: publicText(promptSnapshot, secrets, 16_384),
            modelResponse: publicText(modelResponse, secrets),
            deliveredMessage: publicText(message?.body, secrets),
            deliveryStatus: deliveryStatus(
              message?.statuses ?? [],
              eventStatus,
              jsonObject(message?.meta).deliveryState,
            ),
            stepsTruncated: traceSteps.length > MAX_STEPS_PER_RUN,
            steps: traceSteps
              .slice(0, MAX_STEPS_PER_RUN)
              .map(({ name, metadata, toolCall, ...step }) => {
                const safe = publicStepMetadata(step.stepType, metadata, secrets);
                const safeName = operationalLabel(name, secrets);
                if (step.stepType === 'tool_call') {
                  const call =
                    toolCall?.tenantId === tenantId && toolCall.runId === run.id
                      ? toolCall
                      : undefined;
                  if (safe.toolKind !== 'internal' && safe.toolKind !== 'external') {
                    const tool = call?.tool;
                    safe.toolKind =
                      tool?.tenantId === tenantId ||
                      (tool?.tenantId === null && tool.kind === 'internal')
                        ? tool.kind
                        : null;
                  }
                  safe.toolName =
                    (call && operationalLabel(call.toolName, secrets)) ?? safeName ?? null;
                  safe.input = redactTraceJson(call?.inputPayload, MAX_TOOL_PAYLOAD_BYTES, secrets);
                  safe.output = redactTraceJson(
                    call?.outputPayload,
                    MAX_TOOL_PAYLOAD_BYTES,
                    secrets,
                  );
                  const httpStatus = call?.httpStatus ?? safe.httpStatus;
                  if (
                    safe.toolKind === 'external' &&
                    typeof httpStatus === 'number' &&
                    Number.isInteger(httpStatus) &&
                    httpStatus >= 100 &&
                    httpStatus <= 599
                  ) {
                    safe.httpStatus = httpStatus;
                  } else delete safe.httpStatus;
                }
                return {
                  ...step,
                  stepType: Object.prototype.hasOwnProperty.call(STEP_FIELDS, step.stepType)
                    ? step.stepType
                    : 'unknown',
                  status: ['ok', 'error', 'blocked', 'skipped'].includes(step.status)
                    ? step.status
                    : 'unknown',
                  name: safeName,
                  metadata: safe,
                };
              }),
          };
        },
      ),
      meta: { hasNextPage, nextCursor: hasNextPage ? ids.at(-1) : undefined },
    };
  }

  async createStep(runId: string, step: TraceStepWrite): Promise<void> {
    const tenantId = requireTenantId();
    const { toolCallId, ...data } = step;
    await this.prisma.aiTraceStep.create({
      data: {
        ...data,
        tenantId,
        run: { connect: { id: runId, tenantId } },
        ...(toolCallId ? { toolCall: { connect: { id: toolCallId, tenantId, runId } } } : {}),
      },
    });
  }

  async updateRunSummary(runId: string, summary: RunSummary): Promise<void> {
    const tenantId = requireTenantId();
    await this.prisma.aiRun.update({ where: { id: runId, tenantId }, data: summary });
  }

  async linkOutboundToRun(
    runId: string,
    conversationId: string,
    idempotencyKey: string,
  ): Promise<OutboundTraceLink | undefined> {
    const tenantId = requireTenantId();
    const where = { tenantId_idempotencyKey: { tenantId, idempotencyKey }, conversationId };
    const [message, event] = await Promise.all([
      this.prisma.message.findUnique({
        where: { ...where, direction: 'outbound' },
        select: { id: true },
      }),
      this.prisma.outboxEvent.findUnique({ where, select: { id: true } }),
    ]);
    if (!message || !event) return undefined;
    const link = { outboundMessageId: message.id, outboxEventId: event.id };
    await this.prisma.aiRun.update({
      where: { id: runId, tenantId, conversationId },
      data: link,
    });
    return link;
  }
}
