import { apiClient } from '@/lib/shared/api-client';

type TraceValue = string | number | boolean;

export interface TicketTraceStep {
  id: string;
  sequenceOrder: number;
  iteration: number | null;
  stepType: string;
  status: string;
  name?: string;
  startedAt: string;
  durationMs: number | null;
  metadata: Record<string, TraceValue | Record<string, TraceValue>>;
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
