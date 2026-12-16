import { Prisma, type AiTool, type WorkflowExecution } from '@prisma/client';
import type { StructuredLogger } from '../../utils/structured-logger';
import { normalizePhoneForStorage } from '../../utils/phone-normalizer';
import { TenantDomainAdapter, TENANT_OPERATIONS, isTenantOperation, type TenantOperation } from '../../ai/adapters/tenant-domain.adapter';
import { AiExecutionAuthorization } from '../../ai/security/ai-execution-authorization';
import { projectAgent } from '../../ai/registry/agent.registry';
import { safeToolInputSchema, validatesToolInput } from '../../ai/security/tool-input-schema';
import { RealtimeNotifier } from '../realtime/realtime-notifier.service';
import type { PrismaService } from '../prisma.service';
import { TENANT_OPERATION_PERMISSIONS } from '../authorization/domain-operation-permissions';
import { readConversationalControl } from '../../repositories/conversational-control.reader';
import { automatedControlAllowed } from '../../config/conversational-control';
import type { ClaimedStep } from './workflow-execution.contract';
import { isRecord, jsonBytes, readPath, sha256 } from './workflow-data';
import { buildStepDocument, type EffectfulStepRuntime, type EffectStepInput, type EffectStepOutcome } from './workflow-step.executors';

/**
 * Phase 2.8D.3C/D/E/F - effectful workflow steps.
 *
 * Two step types share one boundary:
 *
 *  - `ai_execution` admits/reuses exactly one child AiRun (never one per retry)
 *    and defers the step while it runs. The AI worker settles the parent in the
 *    child's finalization transaction.
 *  - `domain_tool` executes one tenant domain operation through the same
 *    `TenantDomainAdapter` used by AI tool calls, under a live authority
 *    recheck, a lease fence and a durable receipt. The receipt commits with the
 *    effect and the domain events; the workflow checkpoint may commit later and
 *    is recoverable from the receipt without repeating the effect.
 *
 * No model output grants authority, no UUID from a step output is trusted as a
 * resource grant, and no second agent/workflow engine exists here.
 */

/** Explicit enablement: recognizing an operation is not enabling it. */
export const DOMAIN_TOOL_ENABLEMENT: Readonly<
  Record<TenantOperation, 'read' | 'mutation' | 'event' | 'blocked'>
> = {
  validateNeighborhood: 'read',
  updateCitizenProfile: 'mutation',
  tagCitizen: 'mutation',
  closeTicket: 'event',
  closeConversation: 'event',
  assignDepartment: 'event',
  escalateToHuman: 'event',
  readQuotationCase: 'read',
  updateQuotationCaseField: 'mutation',
  requestSimulatedQuotation: 'mutation',
  createCitizen: 'blocked',
  confirmCitizenRegistration: 'blocked',
};

const AI_STEP_MAX_ITERATIONS = 8;
const AI_STEP_MAX_TOOL_CALLS = 8;
const MAX_EFFECT_OUTPUT_BYTES = 32 * 1024;

interface AttemptFacts {
  attemptStatus: string;
  leaseValid: boolean;
  stepStatus: string;
  executionStatus: string;
  deadlineExpired: boolean;
  tenantId: string;
  initiatedByUserId: string;
  workflowVersionId: string;
}

interface ActorAuthority {
  permissions: string[];
}

export interface WorkflowEffectRuntimeDeps {
  prisma: PrismaService;
  authorization: AiExecutionAuthorization;
  /** Defaults to false: without a running AI worker an AI step stays blocked. */
  aiConsumerAvailable?: () => boolean;
  /** Writes domain events in the effect transaction. Defaults to off. */
  domainEventsEnabled?: () => boolean;
  logger?: StructuredLogger;
}

class EffectDenied extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export class WorkflowEffectRuntime implements EffectfulStepRuntime {
  constructor(private readonly deps: WorkflowEffectRuntimeDeps) {}

  execute(input: EffectStepInput): Promise<EffectStepOutcome> {
    if (input.graphStep.type === 'ai_execution') return this.executeAiStep(input);
    return this.executeDomainTool(input);
  }

  // ── AI step ──────────────────────────────────────────────────────────────

  private async executeAiStep(input: EffectStepInput): Promise<EffectStepOutcome> {
    const { claim, execution, graphStep } = input;
    const sourceMessageId = sourceMessageIdOf(execution);
    if (!sourceMessageId) {
      return failure('WORKFLOW_AI_CONVERSATION_REQUIRED', 'sourceMessageId is required for an AI step');
    }
    const agentId = graphStep.config.agentId;
    const topicId = graphStep.config.topicId;
    const promptId = graphStep.config.promptId;
    if (typeof agentId !== 'string' || typeof topicId !== 'string' || typeof promptId !== 'string') {
      return failure('WORKFLOW_AI_CONFIGURATION_INVALID', 'AI step references are incomplete');
    }

    const binding = await this.conversationBinding(execution.tenantId, sourceMessageId);
    if (!binding) return failure('WORKFLOW_AI_CONVERSATION_INVALID', 'inbound message is not tenant-owned');

    const step = await this.deps.prisma.workflowStepExecution.findUnique({
      where: { id: claim.stepExecutionId },
      select: { aiRunId: true },
    });
    if (!step) return failure('WORKFLOW_STEP_NOT_FOUND', 'step row is missing');

    let runId = step.aiRunId;
    if (!runId) {
      const prior = await this.deps.prisma.aiRun.findUnique({
        where: { sourceMessageId },
        select: {
          id: true,
          principalKind: true,
          actorUserId: true,
          conversationId: true,
          citizenId: true,
          communicationLineId: true,
          agentId: true,
          topicId: true,
          promptId: true,
        },
      });
      if (prior) {
        const compatible =
          prior.principalKind === 'human_initiated' &&
          prior.actorUserId === execution.initiatedByUserId &&
          prior.conversationId === binding.conversationId &&
          prior.citizenId === binding.citizenId &&
          prior.communicationLineId === binding.communicationLineId &&
          prior.agentId === agentId &&
          prior.topicId === topicId &&
          prior.promptId === promptId;
        if (!compatible) {
          return { kind: 'incompatible', code: 'WORKFLOW_AI_EXECUTION_CONFLICT', message: 'source message already belongs to an incompatible AI execution' };
        }
        const owner = await this.deps.prisma.workflowStepExecution.findUnique({
          where: { aiRunId: prior.id },
          select: { id: true },
        });
        if (owner && owner.id !== claim.stepExecutionId) {
          return { kind: 'incompatible', code: 'WORKFLOW_AI_EXECUTION_CONFLICT', message: 'AI execution is already owned by another step' };
        }
        runId = prior.id;
      } else {
        if (!(this.deps.aiConsumerAvailable?.() ?? false)) {
          return failure('WORKFLOW_AI_CONSUMER_UNAVAILABLE', 'no durable AI consumer is configured');
        }
        const agent = await this.deps.prisma.aiAgent.findFirst({
          where: { id: agentId, tenantId: execution.tenantId, ownerScope: 'tenant', isActive: true },
        });
        const topic = await this.deps.prisma.aiTopic.findFirst({
          where: { id: topicId, tenantId: execution.tenantId, ownerScope: 'tenant', isActive: true },
          select: { id: true, slug: true },
        });
        const prompt = await this.deps.prisma.aiPrompt.findFirst({
          where: { id: promptId, tenantId: execution.tenantId, ownerScope: 'tenant', isActive: true },
          select: { id: true, content: true },
        });
        if (!agent || !topic || !prompt) {
          return failure('WORKFLOW_AI_CONFIGURATION_INVALID', 'AI configuration is not tenant-owned and active');
        }
        const admission = await this.deps.authorization.admit({
          conversationId: binding.conversationId,
          citizenId: binding.citizenId,
          communicationLineId: binding.communicationLineId,
          agentId,
          topicId,
          promptId,
          sourceMessageId,
          agent: projectAgent(agent),
          topic: {
            topicId,
            topicSlug: topic.slug,
            promptId,
            promptContent: prompt.content,
          },
          principal: { kind: 'human_initiated', actorUserId: execution.initiatedByUserId },
          correlationId: execution.correlationId,
          maxIterations: AI_STEP_MAX_ITERATIONS,
          maxToolCalls: AI_STEP_MAX_TOOL_CALLS,
          ...(execution.deadlineAt ? { deadlineAt: execution.deadlineAt } : {}),
        });
        if (!admission) {
          return failure('WORKFLOW_AI_ADMISSION_DENIED', 'AI admission was refused');
        }
        runId =
          admission.kind === 'admitted'
            ? admission.scope.executionId
            : admission.executionId;
      }

      const linked = await this.linkChild(claim, runId);
      if (linked === 'conflict') {
        return { kind: 'incompatible', code: 'WORKFLOW_AI_EXECUTION_CONFLICT', message: 'step is already linked to another AI execution' };
      }
      if (linked === 'lost') {
        // The attempt was fenced before the link committed. Cancel the just
        // admitted child so it cannot execute without a parent; a later
        // attempt adopts it by source message only if the parent is alive.
        await this.deps.authorization.cancelPending(
          runId,
          execution.initiatedByUserId,
          execution.tenantId,
        );
        return failure('WORKFLOW_LEASE_LOST', 'the attempt was lost before the child link');
      }
    }

    const run = await this.deps.prisma.aiRun.findUnique({
      where: { id: runId },
      select: { status: true, stopReason: true, modelResponse: true },
    });
    if (!run) return failure('WORKFLOW_AI_EXECUTION_MISSING', 'child execution is missing');
    if (run.status === 'completed') {
      const text = run.modelResponse ?? '';
      if (jsonBytes(text) > MAX_EFFECT_OUTPUT_BYTES) {
        return failure('WORKFLOW_AI_OUTPUT_TOO_LARGE', 'AI output exceeds the step limit');
      }
      return { kind: 'succeeded', output: { text, aiRunId: runId } };
    }
    if (run.status === 'pending' || run.status === 'running') {
      return { kind: 'deferred', reason: 'AWAITING_AI_RUN' };
    }
    if (run.stopReason === 'attempt_uncertain') {
      return { kind: 'uncertain', code: 'AI_RUN_UNCERTAIN', message: 'AI execution may have produced effects' };
    }
    return failure('WORKFLOW_AI_EXECUTION_FAILED', run.stopReason ?? 'AI execution failed');
  }

  /** Links the child once. A different existing child is a conflict, never an overwrite. */
  private async linkChild(
    claim: ClaimedStep,
    runId: string,
  ): Promise<'linked' | 'conflict' | 'lost'> {
    return this.deps.prisma.$transaction(
      async (tx) => {
        const facts = await this.lockAttempt(tx, claim);
        if (!facts || facts.attemptStatus !== 'running' || !facts.leaseValid) return 'lost';
        const rows = await tx.$executeRaw`
          UPDATE workflow_step_executions
          SET ai_run_id = ${runId}::uuid, updated_at = clock_timestamp()
          WHERE id = ${claim.stepExecutionId}::uuid
            AND (ai_run_id IS NULL OR ai_run_id = ${runId}::uuid)`;
        if (rows === 1) return 'linked';
        const step = await tx.workflowStepExecution.findUnique({
          where: { id: claim.stepExecutionId },
          select: { aiRunId: true },
        });
        return step?.aiRunId ? 'conflict' : 'lost';
      },
      { timeout: 15_000 },
    );
  }

  // ── Domain tool ─────────────────────────────────────────────────────────

  private async executeDomainTool(input: EffectStepInput): Promise<EffectStepOutcome> {
    const { claim, execution, graphStep, runtimeInput } = input;
    const toolId = graphStep.config.toolId;
    if (typeof toolId !== 'string') {
      return failure('WORKFLOW_DOMAIN_TOOL_INVALID', 'toolId is required');
    }
    const tool = await this.deps.prisma.aiTool.findFirst({
      where: { id: toolId, tenantId: execution.tenantId, isActive: true },
    });
    if (!tool) return failure('WORKFLOW_DOMAIN_TOOL_NOT_FOUND', 'tool is not tenant-owned and active');
    const operation = tenantOperationOf(tool);
    if (!operation) return failure('WORKFLOW_DOMAIN_TOOL_BLOCKED', 'tool is not a tenant domain operation');
    const enablement = DOMAIN_TOOL_ENABLEMENT[operation];
    if (enablement === 'blocked') {
      return failure('WORKFLOW_DOMAIN_TOOL_BLOCKED', `${operation} has no safe workflow contract yet`);
    }

    const document = buildStepDocument(runtimeInput);
    const rawInput =
      typeof graphStep.config.inputPath === 'string'
        ? readPath(document, graphStep.config.inputPath)
        : document;
    if (!isRecord(rawInput)) {
      return failure('WORKFLOW_DOMAIN_INPUT_INVALID', 'tool input must be an object');
    }
    // The persisted column is a raw JSON schema; the validator consumes the
    // compiled, bounded form (same as the AI tool registry).
    const inputSchema = safeToolInputSchema(tool.inputSchema);
    if (!inputSchema || !validatesToolInput(inputSchema, rawInput)) {
      return failure('WORKFLOW_DOMAIN_INPUT_INVALID', 'tool input does not match its schema');
    }
    const allowed = TENANT_OPERATIONS[operation];
    if (!Object.keys(rawInput).every((key) => allowed.includes(key))) {
      return failure('WORKFLOW_DOMAIN_INPUT_INVALID', 'tool input has unsupported fields');
    }

    const sourceMessageId = sourceMessageIdOf(execution);
    if (!sourceMessageId) {
      return failure('WORKFLOW_DOMAIN_CONTEXT_REQUIRED', 'sourceMessageId is required for a domain tool');
    }
    const binding = await this.conversationBinding(execution.tenantId, sourceMessageId);
    if (!binding) {
      return failure('WORKFLOW_DOMAIN_CONTEXT_INVALID', 'inbound message is not tenant-owned');
    }
    const resourceIssue = resourceBindingIssue(rawInput, binding);
    if (resourceIssue) return failure('WORKFLOW_DOMAIN_RESOURCE_DENIED', resourceIssue);

    const resourceIdentity = `${operation}|${binding.conversationId}|${binding.citizenId}|${binding.communicationLineId}`.slice(0, 255);
    const requestHash = sha256({
      toolId: tool.id,
      operation,
      input: rawInput,
      resource: resourceIdentity,
    });

    try {
      return await this.deps.prisma.$transaction(
        async (tx) => {
          const facts = await this.lockAttempt(tx, claim);
          if (!facts || facts.attemptStatus !== 'running') {
            return failure('WORKFLOW_ATTEMPT_LOST', 'the attempt is no longer live');
          }
          if (!facts.leaseValid) return failure('WORKFLOW_LEASE_LOST', 'the lease expired');
          if (!['pending', 'running'].includes(facts.executionStatus)) {
            return failure('WORKFLOW_EXECUTION_TERMINAL', 'the parent execution is terminal');
          }
          if (facts.deadlineExpired) {
            return failure('WORKFLOW_DEADLINE_EXCEEDED', 'the execution deadline passed');
          }

          const authority = await this.actorAuthority(
            tx,
            execution.tenantId,
            execution.initiatedByUserId,
          );
          if (!authority) {
            return failure('WORKFLOW_AUTHORIZATION_REVOKED', 'actor authority is no longer valid');
          }
          const required = TENANT_OPERATION_PERMISSIONS[operation];
          if (!required.every((permission) => authority.permissions.includes(permission))) {
            return failure('WORKFLOW_DOMAIN_PERMISSION_DENIED', 'actor lacks a required domain permission');
          }

          // Human control interrupts automated effects. The facts are read in
          // this transaction, from the bound conversation, never from input.
          const control = await readConversationalControl(
            tx,
            binding.conversationId,
            execution.tenantId,
          );
          if (!control || !automatedControlAllowed(control.state)) {
            return failure(
              'WORKFLOW_HUMAN_CONTROL_ACTIVE',
              `conversation control is ${control?.state ?? 'missing'}`,
            );
          }

          const existing = await tx.workflowStepEffect.findUnique({
            where: {
              executionId_stepId_operation_invocationOrdinal: {
                executionId: execution.id,
                stepId: claim.stepLogicalId,
                operation,
                invocationOrdinal: 1,
              },
            },
          });
          if (existing) {
            if (existing.requestHash !== requestHash) {
              return { kind: 'incompatible', code: 'WORKFLOW_EFFECT_INCOMPATIBLE', message: 'the same effect identity was requested with different arguments' };
            }
            if (existing.status === 'confirmed') {
              return { kind: 'succeeded', output: existing.result ?? null };
            }
            if (existing.status === 'uncertain') {
              return { kind: 'uncertain', code: existing.errorCode ?? 'EFFECT_UNCERTAIN', message: 'a previous attempt may have applied this effect', receiptId: existing.id };
            }
            if (existing.status === 'incompatible') {
              return { kind: 'incompatible', code: 'WORKFLOW_EFFECT_INCOMPATIBLE', message: 'the effect receipt is incompatible' };
            }
            return { kind: 'uncertain', code: 'EFFECT_IN_PROGRESS', message: 'the effect receipt is still running', receiptId: existing.id };
          }

          const receipt = await tx.workflowStepEffect.create({
            data: {
              tenantId: execution.tenantId,
              executionId: execution.id,
              stepExecutionId: claim.stepExecutionId,
              stepId: claim.stepLogicalId,
              operation,
              invocationOrdinal: 1,
              resourceIdentity,
              requestHash,
              attemptToken: claim.attemptToken,
            },
            select: { id: true },
          });

          const notifier = this.domainNotifier();
          const result = await new TenantDomainAdapter(
            tx,
            {
              tenantId: execution.tenantId,
              actorUserId: execution.initiatedByUserId,
              conversationId: binding.conversationId,
              citizenId: binding.citizenId,
              communicationLineId: binding.communicationLineId,
            },
            notifier,
          ).execute(operation, rawInput);

          if (isRecord(result) && typeof result.error === 'string' && result.error.endsWith('DENIED')) {
            throw new EffectDenied(
              typeof result.reason === 'string' ? result.reason : 'domain_denied',
            );
          }

          const alive = await this.attemptAlive(tx, claim);
          // Throwing rolls the domain effect and the receipt back together.
          if (!alive) throw new Error('WORKFLOW_LEASE_LOST_AFTER_EFFECT');

          const bounded = boundedResult(result);
          const confirmed = await tx.workflowStepEffect.updateMany({
            where: { id: receipt.id, status: 'running', attemptToken: claim.attemptToken },
            data: {
              status: 'confirmed',
              result: bounded as Prisma.InputJsonValue,
              resultHash: sha256(bounded),
              finishedAt: new Date(),
            },
          });
          if (confirmed.count !== 1) throw new Error('WORKFLOW_EFFECT_RECEIPT_LOST');
          return { kind: 'succeeded', output: bounded };
        },
        { timeout: 15_000 },
      );
    } catch (error) {
      if (error instanceof EffectDenied) {
        return failure('WORKFLOW_DOMAIN_DENIED', error.reason);
      }
      if (error instanceof Error && error.message === 'WORKFLOW_LEASE_LOST_AFTER_EFFECT') {
        return failure('WORKFLOW_LEASE_LOST', 'the lease was lost before the receipt could commit');
      }
      throw error;
    }
  }

  // ── Shared authority ────────────────────────────────────────────────────

  private async conversationBinding(tenantId: string, messageId: string) {
    const message = await this.deps.prisma.message.findFirst({
      where: { id: messageId, tenantId, direction: 'inbound' },
      select: {
        conversationId: true,
        conversation: {
          select: {
            tenantId: true,
            citizenId: true,
            communicationLineId: true,
            citizen: { select: { phone: true } },
          },
        },
      },
    });
    if (!message || message.conversation.tenantId !== tenantId) return undefined;
    if (!message.conversation.communicationLineId) return undefined;
    return {
      conversationId: message.conversationId,
      citizenId: message.conversation.citizenId,
      communicationLineId: message.conversation.communicationLineId,
      citizenPhone: message.conversation.citizen.phone,
    };
  }

  private async actorAuthority(
    tx: Prisma.TransactionClient,
    tenantId: string,
    actorUserId: string,
  ): Promise<ActorAuthority | undefined> {
    const [scope] = await tx.$queryRaw<
      { tenantStatus: string; userActive: boolean; membershipStatus: string | null; capable: boolean }[]
    >`
      SELECT t.status::text AS "tenantStatus", u.is_active AS "userActive",
        m.status::text AS "membershipStatus",
        EXISTS (
          SELECT 1 FROM tenant_capabilities c
          WHERE c.tenant_id = t.id AND c.capability = 'workflows_execution' AND c.enabled
        ) AS capable
      FROM tenants t
      JOIN users u ON u.id = ${actorUserId}::uuid
      LEFT JOIN tenant_memberships m ON m.tenant_id = t.id AND m.user_id = u.id
      WHERE t.id = ${tenantId}::uuid`;
    if (!scope) return undefined;
    if (scope.tenantStatus !== 'active' || !scope.userActive) return undefined;
    if (scope.membershipStatus !== 'active' || !scope.capable) return undefined;

    const rows = await tx.$queryRaw<{ slug: string }[]>`
      SELECT DISTINCT p.slug
      FROM tenant_memberships m
      JOIN tenant_membership_roles tmr ON tmr.tenant_id = m.tenant_id AND tmr.membership_id = m.id
      JOIN tenant_roles tr ON tr.tenant_id = tmr.tenant_id AND tr.id = tmr.tenant_role_id
      JOIN tenant_role_permissions trp ON trp.tenant_id = tr.tenant_id AND trp.tenant_role_id = tr.id
      JOIN permissions p ON p.id = trp.permission_id
      WHERE m.tenant_id = ${tenantId}::uuid AND m.user_id = ${actorUserId}::uuid
        AND m.status = 'active' AND p.is_active`;
    return { permissions: rows.map((row) => row.slug) };
  }

  private async lockAttempt(
    tx: Prisma.TransactionClient,
    claim: ClaimedStep,
  ): Promise<AttemptFacts | undefined> {
    const [row] = await tx.$queryRaw<
      {
        attempt_status: string;
        lease_valid: boolean;
        step_status: string;
        execution_status: string;
        deadline_expired: boolean;
        tenant_id: string;
        initiated_by_user_id: string;
        workflow_version_id: string;
      }[]
    >`
      SELECT a.status::text AS attempt_status,
             (a.lease_expires_at > clock_timestamp()) AS lease_valid,
             s.status::text AS step_status, e.status::text AS execution_status,
             (e.deadline_at IS NOT NULL AND e.deadline_at <= clock_timestamp()) AS deadline_expired,
             e.tenant_id, e.initiated_by_user_id, e.workflow_version_id
      FROM workflow_step_attempts a
      JOIN workflow_step_executions s ON s.id = a.step_execution_id
      JOIN workflow_executions e ON e.id = a.execution_id
      WHERE a.id = ${claim.attemptId}::uuid
        AND a.attempt_token = ${claim.attemptToken}::uuid
        AND a.step_execution_id = ${claim.stepExecutionId}::uuid
      FOR UPDATE OF a, s, e`;
    if (!row) return undefined;
    return {
      attemptStatus: row.attempt_status,
      leaseValid: row.lease_valid,
      stepStatus: row.step_status,
      executionStatus: row.execution_status,
      deadlineExpired: row.deadline_expired,
      tenantId: row.tenant_id,
      initiatedByUserId: row.initiated_by_user_id,
      workflowVersionId: row.workflow_version_id,
    };
  }

  private async attemptAlive(tx: Prisma.TransactionClient, claim: ClaimedStep): Promise<boolean> {
    const [row] = await tx.$queryRaw<{ alive: boolean }[]>`
      SELECT (a.lease_expires_at > clock_timestamp()
        AND a.status = 'running'
        AND e.status::text IN ('pending', 'running')
        AND (e.deadline_at IS NULL OR e.deadline_at > clock_timestamp())) AS alive
      FROM workflow_step_attempts a
      JOIN workflow_executions e ON e.id = a.execution_id
      WHERE a.id = ${claim.attemptId}::uuid AND a.attempt_token = ${claim.attemptToken}::uuid`;
    return row?.alive === true;
  }

  private domainNotifier(): RealtimeNotifier | undefined {
    return (this.deps.domainEventsEnabled?.() ?? false)
      ? new RealtimeNotifier(undefined, true)
      : undefined;
  }
}

function tenantOperationOf(tool: AiTool): TenantOperation | undefined {
  return tool.kind === 'internal' && tool.internalKey && isTenantOperation(tool.internalKey)
    ? tool.internalKey
    : undefined;
}

function failure(code: string, message: string): EffectStepOutcome {
  return { kind: 'failed', code, message };
}

function sourceMessageIdOf(execution: WorkflowExecution): string | undefined {
  const input = isRecord(execution.input) ? execution.input : {};
  const value = input.sourceMessageId ?? input.messageId;
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : undefined;
}

function resourceBindingIssue(
  input: Record<string, unknown>,
  binding: { conversationId: string; citizenId: string; citizenPhone: string | null },
): string | undefined {
  if (
    typeof input.conversationId === 'string' &&
    input.conversationId !== binding.conversationId
  ) {
    return 'conversation is outside the execution binding';
  }
  if (
    typeof input.citizenId === 'string' &&
    input.citizenId.toLowerCase() !== binding.citizenId
  ) {
    return 'citizen is outside the execution binding';
  }
  if (
    typeof input.phone === 'string' &&
    (!binding.citizenPhone ||
      normalizePhoneForStorage(input.phone) !== binding.citizenPhone)
  ) {
    return 'phone is outside the execution binding';
  }
  return undefined;
}

function boundedResult(result: Record<string, unknown>): Record<string, unknown> {
  return jsonBytes(result) <= MAX_EFFECT_OUTPUT_BYTES
    ? result
    : { truncated: true, reason: 'EFFECT_OUTPUT_TOO_LARGE' };
}
