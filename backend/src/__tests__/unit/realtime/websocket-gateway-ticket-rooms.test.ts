import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { WebsocketGatewayService } from '../../../services/realtime/websocket-gateway.service';
import { buildTicketUpdatedEvent } from '../../../services/realtime/ticket-event.builder';
import { ConversationRealtimeAction, CriticalEventType, SocketEventName } from '../../../services/realtime/realtime-event.contracts';

/**
 * Phase 2.5F domain room separation.
 *
 * Ticket events must reach `tenant:{id}:tickets`, never the messaging tenant
 * room, and a ticket-only member must not be subscribed to messaging.
 */

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CONV = '33333333-3333-4333-8333-333333333333';
const TICKET = '44444444-4444-4444-8444-444444444444';

interface Emitted {
  room: string;
  event: string;
  payload: unknown;
}

function makeGateway(options: { capability?: boolean; membershipSlug?: string } = {}) {
  const emitted: Emitted[] = [];
  const namespace = {
    use: jest.fn(),
    on: jest.fn(),
    emit: jest.fn(),
    to: (room: string) => ({
      emit: (event: string, payload: unknown) => emitted.push({ room, event, payload }),
    }),
  };
  const prisma = {
    user: { findUnique: jest.fn(async () => ({ isActive: true })) },
    userRole: { findMany: jest.fn(async () => []) },
    refreshSession: {
      findFirst: jest.fn(async () => ({
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      })),
    },
    tenantMembership: {
      findMany: jest.fn(async (args: any) => {
        const slug = args?.where?.tenantRoles?.some?.tenantRole?.permissions?.some?.permission
          ?.slug;
        const requested = typeof slug === 'object' ? slug.in : [slug];
        return requested.includes(options.membershipSlug ?? 'tenant.tickets.read')
          ? [{ tenantId: TENANT }]
          : [];
      }),
    },
  };
  const gateway = new WebsocketGatewayService(
    { of: () => namespace, close: jest.fn() } as never,
    {
      prisma: prisma as never,
      capabilities: {
        isEnabledForTenant: jest.fn(async () => options.capability ?? true),
      } as never,
    },
  );
  return { gateway, emitted, prisma };
}

function makeSocket() {
  const joined: string[] = [];
  const left: string[] = [];
  return {
    id: 'socket-1',
    connected: true,
    data: {
      user: {
        userId: USER,
        email: 'u@example.test',
        roles: [] as string[],
        sessionId: 'session-1',
      },
    },
    rooms: new Set<string>(),
    on: jest.fn(),
    emit: jest.fn(),
    disconnect: jest.fn(),
    join: jest.fn(async (room: string) => {
      joined.push(room);
    }),
    leave: jest.fn(async (room: string) => {
      left.push(room);
    }),
    joined,
    left,
  };
}

describe('WebsocketGatewayService ticket rooms', () => {
  let gateway: WebsocketGatewayService | undefined;

  afterEach(() => {
    gateway?.dispose();
    gateway = undefined;
  });

  it('routes ticket events only to the ticket room of the tenant', () => {
    const fixture = makeGateway();
    gateway = fixture.gateway;
    const event = {
      ...buildTicketUpdatedEvent(
        { id: TICKET, conversationId: CONV, status: 'IN_PROGRESS', assignedUserId: USER },
        'corr-1',
        '2026-01-01T00:00:00.000Z',
        'test',
        'status',
      ),
      tenantId: TENANT,
    };

    gateway.emitRealtimeEvent(event);

    expect(fixture.emitted).toHaveLength(1);
    expect(fixture.emitted[0].room).toBe(`tenant:${TENANT}:tickets`);
    expect(fixture.emitted[0].room).not.toBe('platform:admin');
    expect(fixture.emitted[0].room).not.toBe(`tenant:${TENANT}`);
  });

  it('keeps messaging events in the messaging tenant room', () => {
    const fixture = makeGateway();
    gateway = fixture.gateway;
    gateway.emitRealtimeEvent({
      eventId: '55555555-5555-4555-8555-555555555555',
      correlationId: 'corr-2',
      schemaVersion: 1,
      eventType: CriticalEventType.ConversationHandover,
      socketEventName: SocketEventName.ConversationHandover,
      occurredAt: '2026-01-01T00:00:00.000Z',
      source: 'test',
      conversationId: CONV,
      tenantId: TENANT,
    });

    expect(fixture.emitted[0].room).toBe(`tenant:${TENANT}`);
  });

  it('subscribes a ticket-only member to the ticket room only', async () => {
    const fixture = makeGateway({ membershipSlug: 'tenant.tickets.read' });
    gateway = fixture.gateway;
    const socket = makeSocket();

    await (gateway as never as { joinAuthorizedRooms: (s: unknown, u: unknown) => Promise<void> })
      .joinAuthorizedRooms(socket, socket.data.user);

    expect(socket.joined).toContain(`tenant:${TENANT}:tickets`);
    expect(socket.joined).not.toContain(`tenant:${TENANT}`);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('does not subscribe when the tickets capability is disabled', async () => {
    const fixture = makeGateway({ capability: false });
    gateway = fixture.gateway;
    const socket = makeSocket();

    await (gateway as never as { joinAuthorizedRooms: (s: unknown, u: unknown) => Promise<void> })
      .joinAuthorizedRooms(socket, socket.data.user);

    expect(socket.joined).not.toContain(`tenant:${TENANT}:tickets`);
    // No messaging room and no ticket room: the socket has no workspace.
    expect(socket.disconnect).toHaveBeenCalledWith(true);
  });

  it('keeps the transfer action on the ticket update event', () => {
    const event = buildTicketUpdatedEvent(
      { id: TICKET, conversationId: CONV, status: 'OPEN', departmentSlug: 'soporte' },
      'corr-3',
      '2026-01-01T00:00:00.000Z',
      'test',
      'transfer',
    );
    expect(event.action).toBe(ConversationRealtimeAction.Transfer);
  });
});
