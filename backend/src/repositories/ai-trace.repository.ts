import type { AiRun, AiTraceStep, Prisma } from '@prisma/client';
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
> & { model?: string; stepsTruncated: boolean; steps: TicketTraceStep[] };

interface TicketTracePage {
  items: TicketTraceRun[];
  meta: { hasNextPage: boolean; nextCursor?: string };
}

const MAX_STEPS_PER_RUN = 100;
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
  tool_call: ['toolKind', 'internalKey', 'httpMethod', 'httpStatus', 'errorCategory'],
  tool_rejected: ['rejectionReason', 'toolName'],
  state_transition: ['confirmed', 'source'],
  guardrail: ['reason', 'action'],
  outbound: [],
};
const STATE_FIELDS = ['flowState', 'attendanceMode', 'botEnabled', 'departmentSlug'];

function jsonObject(value: Prisma.JsonValue | undefined): Prisma.JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function operationalLabel(value: string): string | undefined {
  return /^[a-z0-9][a-z0-9_.:/ -]{0,119}$/i.test(value) &&
    !/https?:|bearer |(?:^|\s)sk-[\w-]+/i.test(value)
    ? value
    : undefined;
}

function selectScalars(source: Prisma.JsonObject, keys: readonly string[]): Prisma.JsonObject {
  const result: Prisma.JsonObject = {};
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' || typeof value === 'boolean') result[key] = value;
    if (typeof value === 'string') {
      const label = operationalLabel(value);
      if (label !== undefined) result[key] = label;
    }
  }
  return result;
}

function publicStepMetadata(stepType: string, value: Prisma.JsonValue): Prisma.JsonObject {
  if (!Object.prototype.hasOwnProperty.call(STEP_FIELDS, stepType)) return {};
  const source = jsonObject(value);
  const result = selectScalars(source, STEP_FIELDS[stepType as TraceStepType]);
  if (stepType === 'state_transition') {
    for (const key of ['before', 'after']) {
      const state = selectScalars(jsonObject(source[key]), STATE_FIELDS);
      if (Object.keys(state).length) result[key] = state;
    }
  }
  return result;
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
          where: { tenantId, conversationId, id: { in: ids } },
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
              },
            },
          },
        })
      : [];

    return {
      items: runs.map(({ traceSteps, model, ...run }) => ({
        ...run,
        model: operationalLabel(model),
        stepsTruncated: traceSteps.length > MAX_STEPS_PER_RUN,
        steps: traceSteps.slice(0, MAX_STEPS_PER_RUN).map(({ name, metadata, ...step }) => ({
          ...step,
          name: operationalLabel(name),
          metadata: publicStepMetadata(step.stepType, metadata),
        })),
      })),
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
