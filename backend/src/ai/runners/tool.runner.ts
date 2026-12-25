import { ConversationFlowState } from '../../types/whatsapp.types';
import { AIToolCall, AIToolDefinition } from '../core/types';
import type { FsmRouterV2 } from '../fsm/fsm-router-v2';
import { TRANSITION_TOOL_KEYS } from '../fsm/fsm-transitions';
import { AILogger } from '../logging/ai.logger';
import { PrismaService } from '../../services/prisma.service';
import { getCurrentTenantId, requireTenantId } from '../../database/tenant-context';
import {
  classifyToolEffect,
  isUncertaintySensitive,
  isWriteEffect,
  UNCERTAIN_EXTERNAL_EFFECT_CODE,
} from '../security/tool-effect-classification';
import { AppError } from '../../utils/app-error';
import { assertToolOwnership } from '../security/tool-ownership';
import { ExternalToolRunner } from './external-tool.runner';
import { InternalToolRunner } from './internal-tool.runner';
import type { ToolExecutionContext } from '../core/tool-execution-context';

export interface ToolRunnerContext extends ToolExecutionContext {
  correlationId: string;
  fsmLockToken?: string;
}

export class ToolRunner {
  private fsmRouter?: FsmRouterV2;

  constructor(
    private readonly internalRunner: InternalToolRunner,
    private readonly externalRunner: ExternalToolRunner,
    private readonly logger: AILogger,
    fsmRouter?: FsmRouterV2,
    private readonly prisma?: PrismaService,
  ) {
    this.fsmRouter = fsmRouter;
  }

  /**
   * Inyecta FsmRouterV2 después de la construcción para romper la dependencia circular.
   * FsmRouterV2 → AIService → ToolRunner → FsmRouterV2
   */
  setFsmRouter(router: FsmRouterV2): void {
    this.fsmRouter = router;
  }

  async execute(
    runId: string,
    call: AIToolCall,
    allowedTools: AIToolDefinition[],
    context?: ToolRunnerContext,
  ): Promise<Record<string, unknown>> {
    const tool = allowedTools.find((candidate) => candidate.name === call.name);
    if (!tool) {
      throw new Error(`Tool ${call.name} is not allowed for current topic`);
    }
    assertToolOwnership(tool);

    const effectClass = classifyToolEffect(tool);

    const currentTenantId = getCurrentTenantId();
    if (currentTenantId && isWriteEffect(effectClass) && this.prisma) {
      const tenant =
        typeof this.prisma.tenant?.findUnique === 'function'
          ? await this.prisma.tenant.findUnique({
              where: { id: currentTenantId },
              select: { status: true },
            })
          : null;
      if (tenant?.status === 'suspended') {
        throw new AppError('Tenant is suspended', 403, 'TENANT_ACCESS_DENIED');
      }
    }

    // Guardia de reejecución: si ya existe un resultado incierto previo O una
    // fila running (activa o abandonada) para la misma operación lógica
    // (tenant + conversación + tool + input), no se reejecuta la herramienta.
    // La operación lógica no se redefine por runId: cambiar runId no demuestra
    // una nueva operación legítima. La exclusión es atómica vía advisory lock
    // de PostgreSQL (hashtext de la clave lógica) para evitar que dos workers
    // independientes superen la guardia simultáneamente. Sin transacción abierta
    // durante la llamada externa: el lock se libera al commit del slot.
    if (isUncertaintySensitive(effectClass) && context?.conversationId) {
      let tenantId: string | undefined;
      try {
        tenantId = requireTenantId();
      } catch {
        tenantId = undefined;
      }

      if (tenantId) {
        const slot = await this.reserveToolCallSlot(runId, call, tool, context, tenantId);
        if ('priorId' in slot) {
          const startedAt = Date.now();
          const callId = await this.logger.startToolCall(runId, tool.id, tool.name, call.input);
          const recordedMessage = `${UNCERTAIN_EXTERNAL_EFFECT_CODE}: prior uncertain/running tool call ${slot.priorId} - reexecution blocked`;
          await this.logger.failToolCall(callId, recordedMessage, Date.now() - startedAt);
          const thrown = new Error(recordedMessage);
          throw thrown;
        }
        // slot.callId already created as running
        const callId = slot.callId;
        const startedAt = Date.now();
        const timeoutMs = tool.timeoutMs > 0 ? tool.timeoutMs : 30_000;
        try {
          const result = await this.executeWithTimeout(tool, call, timeoutMs, context);

          await this.logger.completeToolCall(callId, result, Date.now() - startedAt);

          if (
            this.fsmRouter &&
            context &&
            TRANSITION_TOOL_KEYS.has(call.name) &&
            this.shouldTriggerTransition(call.name, result)
          ) {
            const flowState = await this.triggerFsmTransition(
              call.name,
              context,
              result,
              Date.now() - startedAt,
            );
            if (flowState !== undefined) {
              return { ...result, flowState };
            }
          }

          return result;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const isNetworkOrTimeout =
            error instanceof Error &&
            (error.name === 'AbortError' ||
              error.name === 'TypeError' ||
              /timed out/i.test(message) ||
              /fetch failed/i.test(message) ||
              /network/i.test(message));
          const uncertain =
            (tool.kind === 'external' && isNetworkOrTimeout) ||
            (isUncertaintySensitive(effectClass) && isNetworkOrTimeout);
          const recordedMessage = uncertain
            ? `${UNCERTAIN_EXTERNAL_EFFECT_CODE}: ${message}`
            : message;
          await this.logger.failToolCall(callId, recordedMessage, Date.now() - startedAt);
          const thrown = new Error(recordedMessage);
          if (error instanceof Error) thrown.stack = error.stack;
          throw thrown;
        }
      }
    }

    // Camino estándar (no uncertainty-sensitive o sin tenant/conversación)
    const startedAt = Date.now();
    const callId = await this.logger.startToolCall(runId, tool.id, tool.name, call.input);
    const timeoutMs = tool.timeoutMs > 0 ? tool.timeoutMs : 30_000;

    try {
      const result = await this.executeWithTimeout(tool, call, timeoutMs, context);

      await this.logger.completeToolCall(callId, result, Date.now() - startedAt);

      if (
        this.fsmRouter &&
        context &&
        TRANSITION_TOOL_KEYS.has(call.name) &&
        this.shouldTriggerTransition(call.name, result)
      ) {
        const flowState = await this.triggerFsmTransition(
          call.name,
          context,
          result,
          Date.now() - startedAt,
        );
        if (flowState !== undefined) {
          return { ...result, flowState };
        }
      }

      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const isNetworkOrTimeout =
        error instanceof Error &&
        (error.name === 'AbortError' ||
          error.name === 'TypeError' ||
          /timed out/i.test(message) ||
          /fetch failed/i.test(message) ||
          /network/i.test(message));
      const uncertain =
        (tool.kind === 'external' && isNetworkOrTimeout) ||
        (isUncertaintySensitive(effectClass) && isNetworkOrTimeout);
      const recordedMessage = uncertain ? `${UNCERTAIN_EXTERNAL_EFFECT_CODE}: ${message}` : message;
      await this.logger.failToolCall(callId, recordedMessage, Date.now() - startedAt);
      const thrown = new Error(recordedMessage);
      if (error instanceof Error) thrown.stack = error.stack;
      throw thrown;
    }
  }

  private async reserveToolCallSlot(
    runId: string,
    call: AIToolCall,
    tool: AIToolDefinition,
    context: ToolRunnerContext,
    tenantId: string,
  ): Promise<{ priorId: string } | { callId: string }> {
    const lockString = `${tenantId}:${context.conversationId}:${tool.name}:${JSON.stringify(call.input)}`;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const useTx = typeof (this.prisma as any)?.$transaction === 'function';
    if (!useTx) {
      // Fallback (tests / PG no disponible): check then create via logger.
      const prior = await this.findPriorUncertainToolCall(
        context.conversationId,
        call,
        tool,
        tenantId,
      );
      if (prior) return { priorId: prior.id };
      const callId = await this.logger.startToolCall(runId, tool.id, tool.name, call.input);
      return { callId };
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return await (this.prisma as any).$transaction(async (tx: any) => {
        if (typeof tx?.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockString}))`;
        }
        const prior = await tx.aiToolCall.findFirst({
          where: {
            tenantId,
            toolName: tool.name,
            OR: [
              { status: 'failed', errorMessage: { contains: UNCERTAIN_EXTERNAL_EFFECT_CODE } },
              { status: 'running', finishedAt: null },
            ],
            run: { conversationId: context.conversationId },
            inputPayload: { equals: call.input as object },
          },
          select: { id: true },
        });
        if (prior) return { priorId: prior.id };
        const created = await tx.aiToolCall.create({
          data: {
            tenantId,
            runId,
            toolId: tool.id,
            toolName: tool.name,
            status: 'running',
            inputPayload: call.input as object,
          },
        });
        return { callId: created.id };
      });
    } catch {
      // Si falla la transacción (PG no disponible), conservar comportamiento previo.
      const prior = await this.findPriorUncertainToolCall(
        context.conversationId,
        call,
        tool,
        tenantId,
      );
      if (prior) return { priorId: prior.id };
      const callId = await this.logger.startToolCall(runId, tool.id, tool.name, call.input);
      return { callId };
    }
  }

  private async findPriorUncertainToolCall(
    conversationId: string,
    call: AIToolCall,
    tool: AIToolDefinition,
    tenantId?: string,
  ): Promise<{ id: string } | null> {
    if (!this.prisma) return null;
    let resolvedTenant: string | undefined = tenantId;
    if (!resolvedTenant) {
      try {
        resolvedTenant = requireTenantId();
      } catch {
        return null;
      }
    }
    try {
      const prior = await this.prisma.aiToolCall.findFirst({
        where: {
          tenantId: resolvedTenant,
          toolName: tool.name,
          OR: [
            { status: 'failed', errorMessage: { contains: UNCERTAIN_EXTERNAL_EFFECT_CODE } },
            { status: 'running', finishedAt: null },
          ],
          run: { conversationId },
          inputPayload: { equals: call.input as object },
        },
        select: { id: true },
      });
      return prior ? { id: prior.id } : null;
    } catch {
      return null;
    }
  }

  // ─── Timeout por tool ────────────────────────────────────────────────────────
  private async executeWithTimeout(
    tool: AIToolDefinition,
    call: AIToolCall,
    timeoutMs: number,
    context?: ToolRunnerContext,
  ): Promise<Record<string, unknown>> {
    const executionPromise =
      tool.kind === 'internal'
        ? this.internalRunner.execute(tool.internalKey ?? '', call.input, context)
        : this.externalRunner.execute(tool, call.input);

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(
        () => reject(new Error(`Tool '${call.name}' timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
    });

    try {
      return await Promise.race([executionPromise, timeoutPromise]);
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  // ─── FSM transition post-tool ─────────────────────────────────────────────
  private shouldTriggerTransition(toolKey: string, result: Record<string, unknown>): boolean {
    if (toolKey === 'confirmContactRegistration') {
      return result['confirmed'] === true;
    }

    if (toolKey === 'assignDepartment') {
      return result['assigned'] === true;
    }

    return true;
  }

  private async triggerFsmTransition(
    toolKey: string,
    context: ToolRunnerContext,
    result: Record<string, unknown>,
    elapsedMs: number,
  ): Promise<ConversationFlowState | undefined> {
    try {
      const departmentSlug =
        toolKey === 'assignDepartment' && typeof result['departmentSlug'] === 'string'
          ? (result['departmentSlug'] as string)
          : undefined;
      const transitionOpts = {
        ...(departmentSlug !== undefined ? { departmentSlug } : {}),
        ...(context.fsmLockToken ? { lockToken: context.fsmLockToken } : {}),
      };
      if (Object.keys(transitionOpts).length > 0) {
        return await this.fsmRouter!.executeToolTransition(
          context.conversationId,
          toolKey,
          context.correlationId,
          transitionOpts,
        );
      }
      return await this.fsmRouter!.executeToolTransition(
        context.conversationId,
        toolKey,
        context.correlationId,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: 'error',
          service: 'ToolRunner',
          event: 'tool_runner.fsm_transition.failed',
          correlationId: context.correlationId,
          conversationId: context.conversationId,
          toolKey,
          elapsedMs,
          error: message,
        }),
      );
      return undefined;
    }
  }
}
