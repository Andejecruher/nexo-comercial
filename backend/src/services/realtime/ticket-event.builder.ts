import { randomUUID } from 'crypto';
import {
  ConversationRealtimeAction,
  CriticalEventType,
  RealtimeDurableEvent,
  SocketEventName,
} from './realtime-event.contracts';

/**
 * Snapshot mínimo de ticket suficiente para construir un evento durable.
 * Se admite desde el servicio de tickets (Ticket completo) o desde consultas
 * acotadas en transacciones (closeActiveTicketsInTransaction).
 */
export interface TicketClosedSnapshot {
  id: string;
  conversationId: string;
  assignedUserId?: string | null;
  departmentSlug?: string | null;
  closedAt?: Date | string | null;
}

/** Snapshot para asignación/transferencia/cambio de estado. */
export interface TicketRealtimeSnapshot {
  id: string;
  conversationId: string;
  status: string;
  priority?: string | null;
  assignedUserId?: string | null;
  departmentSlug?: string | null;
  updatedAt?: Date | string | null;
}

function iso(value: Date | string | null | undefined, fallback: string): string {
  if (value instanceof Date) return value.toISOString();
  return value ?? fallback;
}

function ticketPatchOf(ticket: TicketRealtimeSnapshot, occurredAt: string) {
  return {
    id: ticket.id,
    status: ticket.status as 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED',
    ...(ticket.priority
      ? { priority: ticket.priority as 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT' }
      : {}),
    ...(ticket.assignedUserId ? { assignedUserId: ticket.assignedUserId } : {}),
    ...(ticket.departmentSlug ? { departmentSlug: ticket.departmentSlug } : {}),
    updatedAt: iso(ticket.updatedAt, occurredAt),
  };
}

/**
 * Evento durable `ticket.closed` transportado sobre `conversation.updated`
 * (compat hacia atrás con el derivador de la UI). Incluye ticketPatch +
 * conversationPatch + inboxPatch para aplicación idempotente en frontend.
 */
export function buildTicketClosedEvent(
  ticket: TicketClosedSnapshot,
  correlationId: string,
  occurredAt: string,
  source: string,
): RealtimeDurableEvent {
  const closedAtIso = iso(ticket.closedAt, occurredAt);

  return {
    eventId: randomUUID(),
    correlationId,
    schemaVersion: 1,
    eventType: CriticalEventType.TicketClosed,
    socketEventName: SocketEventName.ConversationUpdated,
    occurredAt,
    source,
    conversationId: ticket.conversationId,
    action: ConversationRealtimeAction.Close,
    conversationPatch: {
      id: ticket.conversationId,
      status: 'closed',
      updatedAt: occurredAt,
    },
    ticketPatch: {
      id: ticket.id,
      status: 'CLOSED',
      ...(ticket.assignedUserId ? { assignedUserId: ticket.assignedUserId } : {}),
      ...(ticket.departmentSlug ? { departmentSlug: ticket.departmentSlug } : {}),
      updatedAt: closedAtIso,
    },
    inboxPatch: {
      inboxStatus: 'inactive',
      status: 'closed',
    },
    notificationPatch: {
      type: 'ticket.closed',
      conversationId: ticket.conversationId,
      ticketId: ticket.id,
      ...(ticket.departmentSlug ? { departmentSlug: ticket.departmentSlug } : {}),
      ...(ticket.assignedUserId ? { assignedUserId: ticket.assignedUserId } : {}),
    },
  };
}

/**
 * Assignment/reassignment event. The recipient is not chosen here: the
 * projector resolves the ticket's persisted assignee and revalidates its
 * membership/permission inside the same transaction.
 */
export function buildTicketAssignedEvent(
  ticket: TicketRealtimeSnapshot,
  correlationId: string,
  occurredAt: string,
  source: string,
): RealtimeDurableEvent {
  return {
    eventId: randomUUID(),
    correlationId,
    schemaVersion: 1,
    eventType: CriticalEventType.TicketAssigned,
    socketEventName: SocketEventName.ConversationUpdated,
    occurredAt,
    source,
    conversationId: ticket.conversationId,
    action: ConversationRealtimeAction.Assign,
    conversationPatch: {
      id: ticket.conversationId,
      ...(ticket.assignedUserId !== undefined
        ? { assignedUserId: ticket.assignedUserId ?? null }
        : {}),
      ...(ticket.departmentSlug ? { assignedDept: ticket.departmentSlug } : {}),
      updatedAt: occurredAt,
    },
    ticketPatch: ticketPatchOf(ticket, occurredAt),
    notificationPatch: {
      type: 'ticket.assigned',
      conversationId: ticket.conversationId,
      ticketId: ticket.id,
      ...(ticket.assignedUserId ? { assignedUserId: ticket.assignedUserId } : {}),
      ...(ticket.departmentSlug ? { departmentSlug: ticket.departmentSlug } : {}),
    },
  };
}

/**
 * Status/department update that is not a closure. It reuses the existing
 * `conversation.updated` socket event and adds a minimal ticket patch.
 */
export function buildTicketUpdatedEvent(
  ticket: TicketRealtimeSnapshot,
  correlationId: string,
  occurredAt: string,
  source: string,
  action: 'status' | 'transfer',
): RealtimeDurableEvent {
  return {
    eventId: randomUUID(),
    correlationId,
    schemaVersion: 1,
    eventType: CriticalEventType.TicketUpdated,
    socketEventName: SocketEventName.ConversationUpdated,
    occurredAt,
    source,
    conversationId: ticket.conversationId,
    ...(action === 'transfer'
      ? { action: ConversationRealtimeAction.Transfer }
      : {}),
    conversationPatch: {
      id: ticket.conversationId,
      ...(action === 'transfer' && ticket.departmentSlug
        ? { assignedDept: ticket.departmentSlug }
        : {}),
      updatedAt: occurredAt,
    },
    ticketPatch: ticketPatchOf(ticket, occurredAt),
    notificationPatch: {
      type: 'ticket.updated',
      conversationId: ticket.conversationId,
      ticketId: ticket.id,
      ...(ticket.departmentSlug ? { departmentSlug: ticket.departmentSlug } : {}),
      ...(ticket.assignedUserId ? { assignedUserId: ticket.assignedUserId } : {}),
    },
  };
}
