import { apiClient } from '@/lib/shared/api-client';

export type TraceJson =
  | string
  | number
  | boolean
  | null
  | TraceJson[]
  | { [key: string]: TraceJson };
type TraceMessagePreview = {
  role: string;
  contentPreview: string;
  toolCallId?: string;
  toolName?: string;
};
type TraceToolReference = { id: string; name: string };
export type TraceDeliveryStatus =
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'pending'
  | 'uncertain';

interface TicketTraceMetadata {
  [key: string]: TraceJson | undefined;
  messagesSent?: TraceMessagePreview[] | null;
  toolsOffered?: string[] | null;
  reasoning?: string | null;
  assistantText?: string | null;
  toolCallsRequested?: TraceToolReference[] | null;
  toolName?: string | null;
  input?: TraceJson;
  output?: TraceJson;
}

export interface TicketTraceStep {
  id: string;
  sequenceOrder: number;
  iteration: number | null;
  stepType: string;
  status: string;
  name?: string;
  startedAt: string;
  durationMs: number | null;
  metadata?: TicketTraceMetadata | null;
}

export interface TicketTraceRun {
  id: string;
  status: string;
  provider: string;
  model?: string;
  routingReason: string | null;
  terminationCode: string | null;
  totalTokens: number | null;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  totalDurationMs: number | null;
  createdAt: string;
  finishedAt: string | null;
  stepsTruncated: boolean;
  steps: TicketTraceStep[];
  topicSlug?: string | null;
  inputMessage?: string | null;
  promptSnapshot?: string | null;
  modelResponse?: string | null;
  deliveredMessage?: string | null;
  toolCallsCount?: number | null;
  deliveryStatus?: TraceDeliveryStatus | null;
}

export interface TicketTracePage {
  items: TicketTraceRun[];
  meta: { hasNextPage: boolean; nextCursor?: string };
}

export function getTicketAiTraces(ticketId: string, signal: AbortSignal, cursor?: string) {
  const query = cursor ? `?${new URLSearchParams({ cursor })}` : '';
  return apiClient.get<TicketTracePage>(
    `/tickets/${encodeURIComponent(ticketId)}/ai-traces${query}`,
    { signal },
  );
}
