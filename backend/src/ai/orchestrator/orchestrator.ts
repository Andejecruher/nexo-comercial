import { createHash } from 'node:crypto';
import { STATE_LABELS } from '../../config/conversation-states';
import { requireTenantId } from '../../database/tenant-context';
import type { RunTerminationCode } from '../../repositories/ai-trace.repository';
import { ConversationFlowState } from '../../types/whatsapp.types';
import { NVIDIA_MODELS } from '../config/multimodal-prompts';
import { renderPrompt } from '../core/agent';
import { AIExecutionContext, AIMessage, AIResponse, AIStreamChunk } from '../core/types';
import { buildFlowStatePromptInstruction, isAiBlocked } from '../fsm/fsm-guards';
import { TRANSITION_TOOL_KEYS } from '../fsm/fsm-transitions';
import { AILogger } from '../logging/ai.logger';
import { ProviderFactory } from '../providers/provider.factory';
import { ToolRegistry } from '../registry/tool.registry';
import { TopicRegistry } from '../registry/topic.registry';
import { DepartmentsService } from '../../services/departments.service';
import { ToolRunner, ToolRunnerContext } from '../runners/tool.runner';
import { evaluateOutputGuardrail } from '../security/output-guardrail';
import { AiTraceRecorder } from '../tracing/ai-trace.recorder';

interface AiTurn {
  id: string;
  inboundMessageIds: string[];
  ticketId?: string;
}

export function resolveAiTurn(context: AIExecutionContext): AiTurn {
  const { conversationId, batchGeneration, messageId, excludeMessageIds } = context;
  return {
    id:
      batchGeneration === undefined
        ? `ai:${conversationId}:${messageId}`
        : `ai:${conversationId}:batch:${batchGeneration}`,
    inboundMessageIds: [...new Set([...(excludeMessageIds ?? []), messageId])],
  };
}

interface OrchestratorInput {
  context: AIExecutionContext;
  lineId: string;
  turn?: AiTurn;
  /** Mensajes históricos de la conversación (en orden cronológico). Se inyectan entre el system prompt y el mensaje actual del usuario. */
  historyMessages?: AIMessage[];
  agent: {
    id: string;
    provider: 'openai' | 'anthropic';
    model: string;
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    topK?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
    stream?: boolean;
    chatTemplateKwargs?: Record<string, unknown>;
  };
  onChunk?: (payload: {
    runId: string;
    provider: 'openai' | 'anthropic';
    model: string;
    chunk: AIStreamChunk;
    iteration: number;
  }) => Promise<void> | void;
}

export interface OrchestratorResult {
  handled: boolean;
  responseText?: string;
  runId?: string;
  trace?: AiTraceRecorder;
  /** Razón por la que el guardrail cortó el loop, si aplica */
  guardReason?: 'max_iterations' | 'max_tool_calls';
  excludeFromAiContext?: boolean;
}

export interface OrchestratorLimits {
  /** Máximo de iteraciones del loop ReAct (cada llamada al provider = 1 iteración) */
  maxIterations: number;
  /** Máximo de tool calls acumuladas en toda la interacción */
  maxToolCalls: number;
  /** Máximo de repeticiones de la misma firma de tool antes de cortar por loop */
  duplicateToolLoopThreshold: number;
}

const DEFAULT_LIMITS: OrchestratorLimits = {
  maxIterations: 20,
  maxToolCalls: 10,
  duplicateToolLoopThreshold: 3,
};

export const GUARDED_FALLBACK_RESPONSE =
  'Estoy procesando tu solicitud, pero me quedé sin contexto para completarla. ¿Podés repetir tu último dato en un solo mensaje para continuar?';

export const OUTPUT_BLOCKED_FALLBACK_RESPONSE =
  'Estoy teniendo un problema técnico para responder en este momento. Por favor, reformulá tu consulta municipal en un solo mensaje.';

/** Loop ReAct con límites de iteraciones y tool calls configurables. */
export class AIOrchestrator {
  private readonly limits: OrchestratorLimits;

  constructor(
    private readonly providerFactory: ProviderFactory,
    private readonly topicRegistry: TopicRegistry,
    private readonly toolRegistry: ToolRegistry,
    private readonly toolRunner: ToolRunner,
    private readonly logger: AILogger,
    limits?: Partial<OrchestratorLimits>,
    private readonly traceRepository?: ConstructorParameters<typeof AiTraceRecorder>[0],
    private readonly departmentsService?: DepartmentsService,
  ) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  async run(input: OrchestratorInput): Promise<OrchestratorResult> {
    const startedAt = new Date();
    const topicPrompt = await this.topicRegistry.resolve({
      agentId: input.agent.id,
      messageText: input.context.messageText,
      flowState: input.context.flowState,
    });

    if (!topicPrompt) {
      return { handled: false };
    }

    const flowStatePromptInstruction = buildFlowStatePromptInstruction(
      input.context.flowState as ConversationFlowState,
    );

    // Contexto dinámico de departamentos disponibles para el tenant (horarios y
    // disponibilidad actual). Se inyecta como sección adicional al system prompt
    // para que el agente pueda responder consultas sobre departamentos sin
    // inventar información ni llamar herramientas solo para listarlos.
    let departmentsContext: string | undefined;
    if (this.departmentsService) {
      try {
        const nowIso = new Date().toISOString();
        const departments = await this.departmentsService.list({
          cursor: undefined,
          limit: 100,
          filters: { isActive: true },
        });
        const lines: string[] = [];
        for (const dept of departments.items) {
          let availabilityText = 'disponibilidad no verificada';
          try {
            const availability = await this.departmentsService.availability(dept.slug, nowIso);
            const intervalText = availability.currentInterval
              ? ` (${availability.currentInterval.startTime}-${availability.currentInterval.endTime})`
              : '';
            availabilityText = availability.isAvailable
              ? `disponible ahora${intervalText}`
              : 'no disponible ahora';
            if (!availability.isAvailable && availability.nextAvailableAt) {
              const next = availability.nextAvailableAt.replace('T', ' ').slice(0, 16);
              availabilityText += `; próximo disponible: ${next}`;
            }
          } catch {
            availabilityText = 'disponibilidad no verificada';
          }
          const hours =
            (Array.isArray(dept.schedule)
              ? dept.schedule
                  .filter((day) => day.isOpen && day.intervals.length > 0)
                  .map(
                    (day) =>
                      `${day.dayOfWeek}: ${day.intervals.map((i) => `${i.startTime}-${i.endTime}`).join(', ')}`,
                  )
                  .join('; ')
              : '');
          lines.push(
            `- ${dept.name}${dept.description ? ` — ${dept.description}` : ''}. Horario: ${hours || 'sin horario configurado'}. Estado actual: ${availabilityText}. (slug interno para transferencia: ${dept.slug})`,
          );
        }
        if (lines.length > 0) {
          departmentsContext = `## Departamentos disponibles del negocio\n${lines.join('\n')}`;
        }
      } catch (error) {
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: 'warn',
            service: 'AIOrchestrator',
            event: 'orchestrator.departments_context_failed',
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }

    const prependSections: string[] = [];
    if (departmentsContext) prependSections.push(departmentsContext);
    if (flowStatePromptInstruction) prependSections.push(flowStatePromptInstruction);

    const promptSnapshot = renderPrompt(
      topicPrompt.promptContent,
      {
        citizenId: input.context.citizenId,
        conversationId: input.context.conversationId,
        phone: input.context.phone,
        flowState: input.context.flowState,
      },
      {
        prependSections: prependSections.length > 0 ? prependSections : undefined,
      },
    );

    const turn = input.turn ?? resolveAiTurn(input.context);
    const runId = await this.logger.startRun({
      conversationId: input.context.conversationId,
      citizenId: input.context.citizenId,
      communicationLineId: input.lineId,
      agentId: input.agent.id,
      topicId: topicPrompt.topicId,
      promptId: topicPrompt.promptId,
      provider: input.agent.provider,
      model: input.agent.model,
      inputMessage: input.context.messageText,
      promptSnapshot,
      maxSteps: this.limits.maxIterations,
      correlationId: input.context.correlationId,
      turnId: turn.id,
      ticketId: turn.ticketId,
      inboundMessageIds: turn.inboundMessageIds,
      routingReason: topicPrompt.routingReason,
      promptVersion: topicPrompt.promptVersion,
    });

    const trace = this.traceRepository
      ? new AiTraceRecorder(this.traceRepository, runId, input.context.correlationId, startedAt)
      : undefined;

    let iterations = 0;
    let toolCalls = 0;
    let finalText = '';
    let guardReason: OrchestratorResult['guardReason'];
    let terminationCode: RunTerminationCode = 'error';
    let modelCompleted = false;
    const nemotron = input.agent.provider === 'openai' && input.agent.model === NVIDIA_MODELS.chat;
    const toolLoopCounter = new Map<string, { toolName: string; count: number }>();
    // Estado terminal AI-bloqueado observado en el resultado de una transition-tool.
    // Una vez seteado, el modelo no debe invocar más tools sobre el estado terminal.
    let terminalFlowState: ConversationFlowState | undefined;

    try {
      await trace?.recordRouting({
        name: topicPrompt.topicSlug,
        startedAt,
        metadata: {
          topicId: topicPrompt.topicId,
          topicSlug: topicPrompt.topicSlug,
          routingReason: topicPrompt.routingReason,
          matchedKeyword: topicPrompt.matchedKeyword,
          promptSource: topicPrompt.promptSource,
          promptId: topicPrompt.promptId,
          promptVersion: topicPrompt.promptVersion,
        },
      });
      const allowedTools = await this.toolRegistry.getToolsForTopic(topicPrompt.topicId);
      const messages: AIMessage[] = [
        { role: 'system', content: promptSnapshot },
        ...(input.historyMessages ?? []),
        { role: 'user', content: input.context.messageText },
      ];
      const toolContext: ToolRunnerContext = {
        tenantId: requireTenantId(),
        conversationId: input.context.conversationId,
        citizenId: input.context.citizenId,
        phone: input.context.phone,
        topicId: topicPrompt.topicId,
        correlationId: input.context.correlationId,
        ...(input.context.fsmLockToken ? { fsmLockToken: input.context.fsmLockToken } : {}),
      };

      while (iterations < this.limits.maxIterations) {
        input.context.abortSignal?.throwIfAborted();
        iterations += 1;

        // Post-transición a estado AI-bloqueado no se anuncian tools: el modelo
        // sólo debe redactar su mensaje final (ambos providers toleran []).
        const tools = terminalFlowState ? [] : allowedTools;
        const llmStartedAt = new Date();
        const recordLlmCall = (response?: AIResponse, unusable = false) =>
          trace?.recordLlmCall(
            {
              name: input.agent.provider,
              iteration: iterations,
              startedAt: llmStartedAt,
              finishedAt: new Date(),
              status:
                !response || unusable ? 'error' : response.providerUnavailable ? 'skipped' : 'ok',
              metadata: {
                provider: input.agent.provider,
                requestedModel: input.agent.model,
                reportedModel: response?.reportedModel,
                requestId: response?.requestId,
                inputTokens: response?.usage?.inputTokens,
                outputTokens: response?.usage?.outputTokens,
                totalTokens: response?.usage?.totalTokens,
                finishReason: response?.finishReason,
                toolCallsRequestedCount: response?.toolCalls.length,
              },
            },
            () => ({
              messages,
              tools,
              reasoning: response?.reasoning,
              assistantText:
                response && !evaluateOutputGuardrail(response.text).blocked
                  ? response.text
                  : undefined,
              toolCalls: response?.toolCalls,
            }),
          );
        let response: AIResponse;
        try {
          const provider = this.providerFactory.create(input.agent.provider);
          response = await provider.generate({
            model: input.agent.model,
            temperature: input.agent.temperature,
            maxTokens: input.agent.maxTokens,
            topP: input.agent.topP,
            topK: input.agent.topK,
            frequencyPenalty: input.agent.frequencyPenalty,
            presencePenalty: input.agent.presencePenalty,
            chatTemplateKwargs: input.agent.chatTemplateKwargs,
            stream: input.agent.stream,
            abortSignal: input.context.abortSignal,
            onChunk: input.onChunk
              ? async (chunk) => {
                  try {
                    await input.onChunk?.({
                      runId,
                      provider: input.agent.provider,
                      model: input.agent.model,
                      chunk,
                      iteration: iterations,
                    });
                  } catch (err) {
                    console.warn(
                      JSON.stringify({
                        ts: new Date().toISOString(),
                        level: 'warn',
                        service: 'AIOrchestrator',
                        event: 'orchestrator.chunk_callback_failed',
                        runId,
                        correlationId: input.context.correlationId,
                        conversationId: input.context.conversationId,
                        error: err instanceof Error ? err.message : String(err),
                      }),
                    );
                  }
                }
              : undefined,
            messages,
            tools,
          });
        } catch (error) {
          void recordLlmCall();
          throw error;
        }
        const hasText = Boolean(nemotron ? response.text.trim() : response.text);
        const hasCalls = response.toolCalls.length > 0;
        const unusable =
          nemotron &&
          !response.providerUnavailable &&
          ((!hasText && !hasCalls) ||
            response.finishReason === 'length' ||
            response.finishReason === 'content_filter');
        void recordLlmCall(response, unusable);
        input.context.abortSignal?.throwIfAborted();

        if (response.providerUnavailable) {
          const reason = response.raw.reason;
          const reasonText = typeof reason === 'string' ? reason : 'provider unavailable';
          await this.logger.skipRun(runId, reasonText);
          return { handled: false, runId, ...(trace ? { trace } : {}) };
        }

        if (unusable) throw new Error('Unusable AI completion');

        if (hasText) finalText = response.text;
        if (hasText || (nemotron && hasCalls)) {
          messages.push({
            role: 'assistant',
            content: response.text,
            ...(nemotron && hasCalls ? { toolCalls: response.toolCalls } : {}),
          });
        }

        if (!hasCalls) {
          modelCompleted = true;
          break;
        }

        let terminalNotice: AIMessage | undefined;
        for (const [position, call] of response.toolCalls.entries()) {
          input.context.abortSignal?.throwIfAborted();
          // Skip gracioso post-transición terminal: si la conversación quedó en un
          // estado AI-bloqueado, cualquier tool adicional es inválida (incidente:
          // una transición re-invocada sobre CLOSED). No se ejecuta, no cuenta
          // como tool call ni como firma duplicada; se responde con un marcador
          // para que el modelo redacte su mensaje final.
          if (terminalFlowState !== undefined) {
            await trace?.recordToolRejected({
              name: call.name,
              iteration: iterations,
              metadata: { rejectionReason: 'blocked_state', toolName: call.name },
            });
            messages.push({
              role: 'tool',
              name: call.name,
              toolCallId: call.id,
              content: JSON.stringify({
                skipped: true,
                reason: 'AI_BLOCKED_STATE',
                flowState: terminalFlowState,
                note: 'La conversación está en un estado donde la IA ya no puede operar. No invoques más herramientas; redactá tu mensaje final.',
              }),
            });
            continue;
          }

          if (toolCalls >= this.limits.maxToolCalls) {
            guardReason = 'max_tool_calls';
            await trace?.recordToolRejected({
              name: call.name,
              iteration: iterations,
              metadata: { rejectionReason: 'max_tool_calls', toolName: call.name },
            });
            break;
          }

          const toolSignature = `${call.name}:${JSON.stringify(call.input ?? {})}`;
          const repeatedCount = (toolLoopCounter.get(toolSignature)?.count ?? 0) + 1;
          toolLoopCounter.set(toolSignature, { toolName: call.name, count: repeatedCount });

          // Threshold 2 para transition-tools: una repetición idéntica dentro del
          // mismo run siempre es un loop — escalateToHuman/
          // confirmContactRegistration son single-shot por contrato. Corta ANTES
          // de ejecutar la 2ª llamada idéntica.
          const duplicateThreshold = TRANSITION_TOOL_KEYS.has(call.name)
            ? 2
            : this.limits.duplicateToolLoopThreshold;

          if (repeatedCount >= duplicateThreshold) {
            guardReason = 'max_tool_calls';
            await trace?.recordToolRejected({
              name: call.name,
              iteration: iterations,
              metadata: { rejectionReason: 'duplicate_tool_loop', toolName: call.name },
            });
            console.warn(
              JSON.stringify({
                ts: new Date().toISOString(),
                level: 'warn',
                service: 'AIOrchestrator',
                event: 'orchestrator.guard.duplicate_tool_loop',
                runId,
                correlationId: input.context.correlationId,
                conversationId: input.context.conversationId,
                toolName: call.name,
                repeatedCount,
                threshold: duplicateThreshold,
              }),
            );
            break;
          }

          toolCalls += 1;
          const result = trace
            ? await this.toolRunner.execute(runId, call, allowedTools, toolContext, {
                recorder: trace,
                iteration: iterations,
                position,
              })
            : await this.toolRunner.execute(runId, call, allowedTools, toolContext);
          messages.push({
            role: 'tool',
            name: call.name,
            toolCallId: call.id,
            content: JSON.stringify(result),
          });

          // Si la tool dejó la conversación en un estado AI-bloqueado, se notifica
          // al modelo UNA sola vez con un mensaje user prefijado [SISTEMA] (no se
          // usa role 'system': Anthropic descarta system messages intermedios).
          const resultFlowState =
            typeof result['flowState'] === 'string'
              ? (result['flowState'] as ConversationFlowState)
              : undefined;
          if (resultFlowState && isAiBlocked(resultFlowState) && terminalFlowState === undefined) {
            terminalFlowState = resultFlowState;
            const notice: AIMessage = {
              role: 'user',
              content: `[SISTEMA] La conversación pasó al estado "${STATE_LABELS[terminalFlowState]}" (${terminalFlowState}). Ya no podés invocar herramientas. Escribí únicamente tu mensaje final al ciudadano (breve y cordial) y terminá tu turno.`,
            };
            if (nemotron) terminalNotice = notice;
            else messages.push(notice);
          }
        }
        if (terminalNotice) messages.push(terminalNotice);

        if (guardReason === 'max_tool_calls') {
          console.warn(
            JSON.stringify({
              ts: new Date().toISOString(),
              level: 'warn',
              service: 'AIOrchestrator',
              event: 'orchestrator.guard.max_tool_calls',
              runId,
              correlationId: input.context.correlationId,
              conversationId: input.context.conversationId,
              toolCalls,
              limit: this.limits.maxToolCalls,
            }),
          );
          break;
        }
      }

      input.context.abortSignal?.throwIfAborted();
      if (!guardReason && !modelCompleted && iterations >= this.limits.maxIterations) {
        guardReason = 'max_iterations';
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: 'warn',
            service: 'AIOrchestrator',
            event: 'orchestrator.guard.max_iterations',
            runId,
            correlationId: input.context.correlationId,
            conversationId: input.context.conversationId,
            iterations,
            limit: this.limits.maxIterations,
          }),
        );
      }

      if (guardReason) {
        const replaceOutput = finalText.trim().length === 0;
        if (replaceOutput) finalText = GUARDED_FALLBACK_RESPONSE;
        if (replaceOutput || guardReason === 'max_tool_calls' || !modelCompleted) {
          await trace?.recordGuardrail({
            name: 'loop_limit',
            metadata: {
              reason: guardReason,
              action: replaceOutput ? 'replace_output' : 'stop_loop',
            },
          });
        }
      }

      const outputGuardrail = evaluateOutputGuardrail(finalText);
      if (outputGuardrail.blocked) {
        const reason = outputGuardrail.reason ?? 'unknown_pattern';
        await trace?.recordGuardrail({
          name: 'output_guardrail',
          status: 'blocked',
          metadata: { reason, action: 'block_and_replace_output' },
        });
        await this.logger.markOutputGuardrail(runId, reason);

        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: 'warn',
            service: 'AIOrchestrator',
            event: 'orchestrator.guard.output_blocked',
            runId,
            correlationId: input.context.correlationId,
            conversationId: input.context.conversationId,
            reason,
          }),
        );

        finalText = OUTPUT_BLOCKED_FALLBACK_RESPONSE;
      }

      const repeatedTools = [...toolLoopCounter.entries()]
        .filter(([, { count }]) => count > 1)
        .map(([signature, data]) => ({
          ...data,
          signatureHash: createHash('sha256').update(signature).digest('hex').slice(0, 12),
        }));
      if (repeatedTools.length > 0) {
        console.log(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: 'info',
            service: 'AIOrchestrator',
            event: 'orchestrator.telemetry.repeated_tools',
            runId,
            correlationId: input.context.correlationId,
            conversationId: input.context.conversationId,
            repeatedTools,
          }),
        );
      }

      await this.logger.completeRun(runId, finalText, iterations, toolCalls);
      if (outputGuardrail.blocked) terminationCode = 'guardrail';
      else if (guardReason === 'max_tool_calls' || !modelCompleted) terminationCode = 'max_steps';
      else if (terminalFlowState === 'ESCALATED' || terminalFlowState === 'HUMAN_FLOW')
        terminationCode = 'handoff';
      else if (terminalFlowState !== undefined) terminationCode = 'blocked_state';
      else terminationCode = 'completed';
      return {
        handled: finalText.trim().length > 0,
        responseText: finalText.trim() || undefined,
        runId,
        guardReason,
        ...(guardReason || outputGuardrail.blocked ? { excludeFromAiContext: true } : {}),
        ...(trace ? { trace } : {}),
      };
    } catch (error) {
      if (
        input.context.abortSignal?.aborted ||
        (error instanceof Error && error.name === 'AbortError')
      ) {
        terminationCode = 'aborted';
      }
      const message = error instanceof Error ? error.message : String(error);
      await this.logger.failRun(runId, message, iterations, toolCalls);
      return { handled: false, runId, ...(trace ? { trace } : {}) };
    } finally {
      await trace?.finalizeRun(terminationCode);
    }
  }
}
