import { randomUUID } from 'node:crypto';
import { Prisma, type AiRun } from '@prisma/client';
import { env } from '../../config/env.config';
import { AiExecutionAuthorization } from '../../ai/security/ai-execution-authorization';
import {
  AI_EXECUTION_DENIAL_REASON,
  type AiExecutionDenialReason,
} from '../../ai/security/ai-execution-denials';
import {
  toExecutionAdmissionDto,
  toExecutionCancellationDto,
  toExecutionResultDto,
  toExecutionStatusDto,
  type AiExecutionAdmissionDto,
  type AiExecutionCancellationDto,
  type AiExecutionResultDto,
  type AiExecutionStatusDto,
} from '../../ai/security/ai-execution-dto';
import { projectAgent } from '../../ai/registry/agent.registry';
import { TENANT_AI_EXECUTION_PERMISSION_SLUG } from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../prisma.service';
import { TENANT_CAPABILITY } from '../tenants/tenant-capability.catalog';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';

/**
 * Phase 2.8D.1B — authenticated manual execution producer.
 *
 * This service is a transport adapter plus a server-side selection resolver. It
 * is NOT an authority:
 *   - it never constructs an `AiExecutionScope`;
 *   - it never inserts an `AiRun`;
 *   - it never selects a permission, capability, principal or tool from the
 *     request payload;
 *   - it delegates every admission decision to `AiExecutionAuthorization.start`.
 *
 * Admission and execution are deliberately separate. A run is only admitted when
 * a durable consumer port exists, so the HTTP request can never leave a
 * `running` row that nothing will execute. When no consumer is integrated, the
 * request is denied with `consumer_unavailable` and no row is created.
 */

/** Bounded execution limits for a manual run. Never supplied by the caller. */
export const MANUAL_MAX_ITERATIONS = 12;
export const MANUAL_MAX_TOOL_CALLS = 8;

/**
 * Durable consumer port. Phase 2.8D.2/D.3 integrates the implementation; until
 * then the producer runs with `undefined` and admission is blocked.
 */
export interface AiExecutionDispatcher {
  submit(input: {
    tenantId: string;
    executionId: string;
    correlationId: string;
  }): Promise<void>;
}

export interface AiExecutionProducerDeps {
  prisma: PrismaService;
  authorization: AiExecutionAuthorization;
  capabilities: TenantCapabilityService;
  dispatcher?: AiExecutionDispatcher;
}

export interface AiExecutionRequestInput {
  actorUserId: string;
  /** Resolved from TenantContext. Never read from the payload. */
  tenantId: string;
  messageId: string;
  conversationId?: string;
  agentId?: string;
}

export type AiExecutionRequestOutcome =
  | { kind: 'accepted'; admission: AiExecutionAdmissionDto }
  | { kind: 'denied'; reason: AiExecutionDenialReason };

export type AiExecutionReadOutcome<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'denied'; reason: AiExecutionDenialReason };

interface ResolvedSelection {
  conversationId: string;
  citizenId: string;
  communicationLineId: string;
  agentId: string;
  topicId: string;
  topicSlug: string;
  promptId: string;
  promptContent: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AiExecutionProducer {
  constructor(private readonly deps: AiExecutionProducerDeps) {}

  async request(input: AiExecutionRequestInput): Promise<AiExecutionRequestOutcome> {
    const { prisma, authorization } = this.deps;

    if (!UUID_RE.test(input.tenantId) || !UUID_RE.test(input.actorUserId)) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.invalidRequest };
    }
    if (!UUID_RE.test(input.messageId)) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.invalidRequest };
    }
    if (input.conversationId !== undefined && !UUID_RE.test(input.conversationId)) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.invalidRequest };
    }
    if (input.agentId !== undefined && !UUID_RE.test(input.agentId)) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.invalidRequest };
    }

    // 1. Global kill switch. It is the outer gate and always wins.
    if (!env.TENANT_PRIVATE_AI_EXECUTION_ENABLED) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.gateDisabled };
    }

    // 2. Per-tenant capability (never inferred from the payload).
    const capable = await this.deps.capabilities.isEnabledForTenant(
      input.tenantId,
      TENANT_CAPABILITY.aiExecution,
    );
    if (!capable) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.capabilityDisabled };
    }

    // 3. Live delegation: active tenant, active membership, active user and the
    //    execution permission. It is re-read here and again inside the boundary.
    const delegated = await this.delegated(prisma, input.actorUserId, input.tenantId);
    if (!delegated) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.delegationInvalid };
    }

    // 4. A durable consumer must exist BEFORE any row is created. This is the
    //    minimal admission/execution separation: no consumer, no admission.
    if (!this.deps.dispatcher) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.consumerUnavailable };
    }

    // 5. Server-side selection. A UUID in the payload is a reference, never an
    //    authorization.
    const selection = await this.resolveSelection(input);
    if ('reason' in selection) return { kind: 'denied', reason: selection.reason };

    const agentRow = await prisma.aiAgent.findFirst({
      where: { id: selection.agentId, tenantId: input.tenantId, ownerScope: 'tenant' },
    });
    if (!agentRow) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    }
    if (!agentRow.isActive) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.agentDisabled };
    }

    const correlationId = randomUUID();
    const admission = await authorization.admit({
      conversationId: selection.conversationId,
      citizenId: selection.citizenId,
      communicationLineId: selection.communicationLineId,
      agentId: selection.agentId,
      topicId: selection.topicId,
      promptId: selection.promptId,
      sourceMessageId: input.messageId,
      agent: projectAgent(agentRow),
      topic: {
        topicId: selection.topicId,
        topicSlug: selection.topicSlug,
        promptId: selection.promptId,
        promptContent: selection.promptContent,
      },
      principal: { kind: 'human_initiated', actorUserId: input.actorUserId },
      correlationId,
      maxIterations: MANUAL_MAX_ITERATIONS,
      maxToolCalls: MANUAL_MAX_TOOL_CALLS,
    });

    if (!admission) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    }

    const executionId =
      admission.kind === 'replay' || admission.kind === 'queued'
        ? admission.executionId
        : admission.scope.executionId;
    const run = await prisma.aiRun.findUnique({ where: { id: executionId } });
    if (!run) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    }

    if (admission.kind === 'replay') {
      // A replayed admission may still be pending if the original process died
      // before hand-off; re-signalling is safe and idempotent.
      if (run.status === 'pending') await this.signal(admission.executionId, input.tenantId, correlationId);
      return { kind: 'accepted', admission: toExecutionAdmissionDto(run, true) };
    }

    // 6. The durable intent is already committed with the run. Signalling the
    //    consumer is best-effort: a failed wake-up never loses admitted work,
    //    because a worker discovers `pending` rows from PostgreSQL.
    await this.signal(executionId, input.tenantId, correlationId);

    return { kind: 'accepted', admission: toExecutionAdmissionDto(run, false) };
  }

  private async signal(
    executionId: string,
    tenantId: string,
    correlationId: string,
  ): Promise<void> {
    const dispatcher = this.deps.dispatcher;
    if (!dispatcher) return;
    try {
      await dispatcher.submit({ tenantId, executionId, correlationId });
    } catch {
      // The intent is durable; the worker does not depend on this notification.
    }
  }

  async status(
    actorUserId: string,
    tenantId: string,
    executionId: string,
  ): Promise<AiExecutionReadOutcome<AiExecutionStatusDto>> {
    const run = await this.readOwnedRun(actorUserId, tenantId, executionId);
    if (!run) return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    return { kind: 'ok', value: toExecutionStatusDto(run) };
  }

  async result(
    actorUserId: string,
    tenantId: string,
    executionId: string,
  ): Promise<AiExecutionReadOutcome<AiExecutionResultDto>> {
    const run = await this.readOwnedRun(actorUserId, tenantId, executionId);
    if (!run) return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    return { kind: 'ok', value: toExecutionResultDto(run) };
  }

  /**
   * Cancels a run owned by the initiating actor. It never transfers authority and
   * never claims to revert confirmed effects: it stops further steps only.
   */
  async cancel(
    actorUserId: string,
    tenantId: string,
    executionId: string,
  ): Promise<AiExecutionReadOutcome<AiExecutionCancellationDto>> {
    if (!UUID_RE.test(executionId)) {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.invalidRequest };
    }
    const run = await this.readOwnedRun(actorUserId, tenantId, executionId);
    if (!run) return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    if (run.status === 'pending') {
      const cancelled = await this.deps.authorization.cancelPending(
        executionId,
        actorUserId,
        tenantId,
      );
      if (!cancelled) {
        return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.executionTerminal };
      }
      const pending = await this.readOwnedRun(actorUserId, tenantId, executionId);
      if (!pending) return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
      return { kind: 'ok', value: toExecutionCancellationDto(pending) };
    }
    if (run.status !== 'running') {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.executionTerminal };
    }

    const updated = await this.deps.prisma.$executeRaw`
      UPDATE ai_runs SET status = 'skipped', stop_reason = 'cancelled',
        finished_at = clock_timestamp()
      WHERE id = ${executionId}::uuid AND actor_user_id = ${actorUserId}::uuid
        AND principal_kind = 'human_initiated' AND status = 'running'
        AND EXISTS (
          SELECT 1 FROM conversations c
          WHERE c.id = ai_runs.conversation_id
            AND c.conversation_tenant_id = ${tenantId}::uuid
        )`;

    const after = await this.readOwnedRun(actorUserId, tenantId, executionId);
    if (!after) return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    if (updated !== 1 && after.status !== 'running') {
      return { kind: 'denied', reason: AI_EXECUTION_DENIAL_REASON.executionTerminal };
    }
    return { kind: 'ok', value: toExecutionCancellationDto(after) };
  }

  private async readOwnedRun(
    actorUserId: string,
    tenantId: string,
    executionId: string,
  ): Promise<AiRun | null> {
    if (!UUID_RE.test(executionId) || !UUID_RE.test(tenantId) || !UUID_RE.test(actorUserId)) {
      return null;
    }
    // Typed read: the owner predicate is merged into the query, so a foreign
    // execution simply does not match. Raw `SELECT r.*` would return snake_case
    // columns typed as the camelCase model, silently losing every mapped field.
    return this.deps.prisma.aiRun.findFirst({
      where: {
        id: executionId,
        principalKind: 'human_initiated',
        actorUserId,
        conversation: { tenantId },
      },
    });
  }

  private async delegated(
    prisma: PrismaService,
    actorUserId: string,
    tenantId: string,
  ): Promise<boolean> {
    const [row] = await prisma.$queryRaw<{ allowed: boolean }[]>`
      SELECT (
        t.status::text = 'active'
        AND m.status::text = 'active'
        AND u.is_active
        AND EXISTS (
          SELECT 1 FROM tenant_capabilities tc
          WHERE tc.tenant_id = t.id AND tc.capability = 'ai_execution' AND tc.enabled
        )
        AND EXISTS (
          SELECT 1
          FROM tenant_membership_roles tmr
          JOIN tenant_roles tr ON tr.tenant_id = tmr.tenant_id AND tr.id = tmr.tenant_role_id
          JOIN tenant_role_permissions trp
            ON trp.tenant_id = tr.tenant_id AND trp.tenant_role_id = tr.id
          JOIN permissions p ON p.id = trp.permission_id
          WHERE tmr.tenant_id = t.id AND tmr.membership_id = m.id
            AND p.slug = ${TENANT_AI_EXECUTION_PERMISSION_SLUG} AND p.is_active
        )
      ) AS allowed
      FROM tenants t
      JOIN tenant_memberships m ON m.tenant_id = t.id AND m.user_id = ${actorUserId}::uuid
      JOIN users u ON u.id = m.user_id
      WHERE t.id = ${tenantId}::uuid`;
    return row?.allowed === true;
  }

  /**
   * Resolves the exact selection from persisted rows inside the selected tenant.
   * It returns an opaque denial for a foreign or missing resource and never
   * reveals which of the two occurred.
   */
  private async resolveSelection(
    input: AiExecutionRequestInput,
  ): Promise<ResolvedSelection | { reason: AiExecutionDenialReason }> {
    const prisma = this.deps.prisma;
    const [message] = await prisma.$queryRaw<
      { id: string; tenantId: string | null; conversationId: string; direction: string }[]
    >`
      SELECT m.id, m.tenant_id AS "tenantId", m.conversation_id AS "conversationId",
        m.direction::text AS direction
      FROM messages m
      WHERE m.id = ${input.messageId}::uuid
      LIMIT 1`;
    if (!message) return { reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    if (message.tenantId !== input.tenantId) {
      return { reason: AI_EXECUTION_DENIAL_REASON.resourceForeign };
    }
    if (message.direction !== 'inbound') {
      return { reason: AI_EXECUTION_DENIAL_REASON.domainStateIncompatible };
    }
    if (input.conversationId && input.conversationId !== message.conversationId) {
      return { reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    }

    const [row] = await prisma.$queryRaw<
      {
        conversationId: string;
        citizenId: string;
        lineId: string;
        agentId: string;
        topicId: string;
        topicSlug: string;
        promptId: string;
        promptContent: string;
        agentActive: boolean;
        lineActive: boolean;
        lineAiEnabled: boolean;
      }[]
    >`
      SELECT c.id AS "conversationId", c.citizen_id AS "citizenId",
        l.id AS "lineId", a.id AS "agentId", t.id AS "topicId", t.slug AS "topicSlug",
        p.id AS "promptId", p.content AS "promptContent",
        a.is_active AS "agentActive", l.is_active AS "lineActive",
        l.ai_enabled AS "lineAiEnabled"
      FROM conversations c
      JOIN conversation_meta cm ON cm.conversation_id = c.id AND cm.tenant_id = ${input.tenantId}::uuid
      JOIN citizens ct ON ct.id = c.citizen_id AND ct.citizen_tenant_id = ${input.tenantId}::uuid
      JOIN communication_lines l ON l.id = c.communication_line_id
        AND l.communication_line_tenant_id = ${input.tenantId}::uuid
      JOIN ai_agents a ON a.id = COALESCE(l.agent_id, l.ai_agent_id)
        AND a.tenant_id = ${input.tenantId}::uuid AND a.owner_scope = 'tenant'
      JOIN ai_agent_topics at ON at.agent_id = a.id AND at.is_active
      JOIN ai_topics t ON t.id = at.topic_id AND t.is_active
        AND t.tenant_id = ${input.tenantId}::uuid AND t.owner_scope = 'tenant'
      JOIN LATERAL (
        SELECT pr.id, pr.content
        FROM ai_prompts pr
        WHERE pr.tenant_id = ${input.tenantId}::uuid AND pr.owner_scope = 'tenant'
          AND pr.is_active
          AND (
            pr.id = at.prompt_id
            OR (pr.id = t.system_prompt_id AND NOT EXISTS (
              SELECT 1 FROM ai_prompts preferred
              WHERE preferred.id = at.prompt_id AND preferred.is_active
            ))
          )
        ORDER BY (pr.id = at.prompt_id) DESC
        LIMIT 1
      ) p ON TRUE
      WHERE c.id = ${message.conversationId}::uuid
        AND c.conversation_tenant_id = ${input.tenantId}::uuid
        ${input.agentId ? Prisma.sql`AND a.id = ${input.agentId}::uuid` : Prisma.empty}
      ORDER BY at.is_default DESC, at.priority ASC, at.created_at ASC, at.id ASC
      LIMIT 1`;
    if (!row) return { reason: AI_EXECUTION_DENIAL_REASON.resourceNotFound };
    if (!row.agentActive) return { reason: AI_EXECUTION_DENIAL_REASON.agentDisabled };
    if (!row.lineActive || !row.lineAiEnabled) {
      return { reason: AI_EXECUTION_DENIAL_REASON.domainStateIncompatible };
    }
    return {
      conversationId: row.conversationId,
      citizenId: row.citizenId,
      communicationLineId: row.lineId,
      agentId: row.agentId,
      topicId: row.topicId,
      topicSlug: row.topicSlug,
      promptId: row.promptId,
      promptContent: row.promptContent,
    };
  }
}
