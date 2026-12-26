import type { WaInboundMessage } from '../../types/whatsapp.types';

export type AIProviderName = 'openai' | 'anthropic';

/**
 * Clasificación de efecto de una herramienta de IA, derivada de metadatos
 * confiables (configuración/contrato), nunca del nombre ni del método HTTP.
 *
 * - `llm_generation`: generación LLM sin efectos externos.
 * - `verified_read`: lectura verificada (sin mutación observable).
 * - `idempotent_write`: escritura con idempotencia demostrada.
 * - `non_idempotent_write`: escritura sin idempotencia demostrada.
 * - `unknown`: comportamiento desconocido → política conservadora.
 */
export type ToolEffectClass =
  | 'llm_generation'
  | 'verified_read'
  | 'idempotent_write'
  | 'non_idempotent_write'
  | 'unknown';

export interface AIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: AIToolCall[];
}

export interface AIToolDefinition {
  id: string;
  /** Persisted owner; only built-in in-process definitions may omit it. */
  tenantId?: string | null;
  name: string;
  description: string;
  kind: 'internal' | 'external';
  internalKey?: string;
  externalUrl?: string;
  externalMethod?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  externalHeaders?: Record<string, string>;
  externalAuthEnvKey?: string;
  timeoutMs: number;
  allowlistDomains: string[];
  /** Clasificación de efecto confiable. Ausente => 'unknown' (conservador). */
  effectClass?: ToolEffectClass;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

export interface AIToolCall {
  id: string;
  /** Omitted when the adapter assigned a fallback ID. */
  providerToolCallId?: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AIUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface AIStreamChunk {
  textDelta: string;
  accumulatedText: string;
  raw: Record<string, unknown>;
}

export interface AIResponse {
  text: string;
  /** Razonamiento explícito del proveedor, reservado para la traza interna. */
  reasoning?: string;
  toolCalls: AIToolCall[];
  raw: Record<string, unknown>;
  usage?: AIUsage;
  finishReason?: string;
  reportedModel?: string;
  requestId?: string;
  providerUnavailable?: boolean;
}

export interface AIProviderInput {
  model: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  topK?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  chatTemplateKwargs?: Record<string, unknown>;
  stream?: boolean;
  abortSignal?: AbortSignal;
  onChunk?: (chunk: AIStreamChunk) => Promise<void> | void;
  messages: AIMessage[];
  tools: AIToolDefinition[];
}

export interface AIProvider {
  generate(input: AIProviderInput): Promise<AIResponse>;
}

export interface AIExecutionContext {
  conversationId: string;
  citizenId: string;
  phone: string;
  lineExternalIdentifier?: string;
  messageId: string;
  messageText: string;
  inboundMessages?: WaInboundMessage[];
  flowState: string;
  correlationId: string;
  excludeMessageIds?: string[];
  batchGeneration?: number;
  abortSignal?: AbortSignal;
  /** Token del lease FSM de conversación que autoriza escrituras del turno de IA. */
  fsmLockToken?: string;
}
