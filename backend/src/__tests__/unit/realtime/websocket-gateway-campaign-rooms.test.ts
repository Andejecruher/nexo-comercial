import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { WebsocketGatewayService } from '../../../services/realtime/websocket-gateway.service';
import {
  CriticalEventType,
  SocketEventName,
} from '../../../services/realtime/realtime-event.contracts';

/**
 * Phase 2.6G.4 campaign room separation.
 *
 * Campaign progress must reach `tenant:{id}:campaigns` only. It is never sent
 * to the messaging room, the ticket room or `platform:admin`, and a
 * campaign-only member must not be subscribed to the other domains.
 */
const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CAMPAIGN = '66666666-6666-4666-8666-666666666666';
const RECIPIENT = '77777777-7777-4777-8777-777777777777';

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
    refreshSession: {
      findFirst: jest.fn(async () => ({
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      })),
    },
    userRole: { findMany: jest.fn(async () => []) },
    tenantMembership: {
      findMany: jest.fn(async (args: any) => {
        const slug = args?.where?.tenantRoles?.some?.tenantRole?.permissions?.some?.permission
          ?.slug;
        const requested = typeof slug === 'object' ? slug.in : [slug];
        return requested.includes(options.membershipSlug ?? 'tenant.campaigns.read')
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

function campaignEvent(tenantId?: string) {
  return {
    eventId: '55555555-5555-4555-8555-555555555555',
    correlationId: `campaign:${CAMPAIGN}:recipient:${RECIPIENT}`,
    schemaVersion: 1 as const,
    eventType: CriticalEventType.CampaignProgress,
    socketEventName: SocketEventName.CampaignProgress,
    occurredAt: '2026-01-01T00:00:00.000Z',
    source: 'test',
    ...(tenantId ? { tenantId } : {}),
    campaignId: CAMPAIGN,
    campaignPatch: {
      campaignId: CAMPAIGN,
      recipientId: RECIPIENT,
      status: 'delivered' as const,
      dispatchState: 'accepted' as const,
      occurredStatus: 'delivered' as const,
    },
  };
}

describe('WebsocketGatewayService campaign rooms', () => {
  let gateway: WebsocketGatewayService | undefined;

  afterEach(() => {
    gateway?.dispose();
    gateway = undefined;
  });

  it('routes campaign progress only to the campaign room', () => {
    const fixture = makeGateway();
    gateway = fixture.gateway;
    gateway.emitRealtimeEvent(campaignEvent(TENANT));

    expect(fixture.emitted).toHaveLength(1);
    expect(fixture.emitted[0].room).toBe(`tenant:${TENANT}:campaigns`);
    expect(fixture.emitted[0].room).not.toBe(`tenant:${TENANT}`);
    expect(fixture.emitted[0].room).not.toBe(`tenant:${TENANT}:tickets`);
    expect(fixture.emitted[0].room).not.toBe('platform:admin');
  });

  it('fails closed when a campaign event has no persisted tenant', () => {
    const fixture = makeGateway();
    gateway = fixture.gateway;
    gateway.emitRealtimeEvent(campaignEvent());
    expect(fixture.emitted).toHaveLength(0);
  });

  it('subscribes a campaign-only member to the campaign room only', async () => {
    const fixture = makeGateway({ membershipSlug: 'tenant.campaigns.read' });
    gateway = fixture.gateway;
    const socket = makeSocket();
    await (gateway as never as { joinAuthorizedRooms: (s: unknown, u: unknown) => Promise<void> })
      .joinAuthorizedRooms(socket, socket.data.user);

    expect(socket.joined).toContain(`tenant:${TENANT}:campaigns`);
    expect(socket.joined).not.toContain(`tenant:${TENANT}`);
    expect(socket.joined).not.toContain(`tenant:${TENANT}:tickets`);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('does not subscribe when the campaigns capability is disabled', async () => {
    const fixture = makeGateway({ capability: false });
    gateway = fixture.gateway;
    const socket = makeSocket();
    await (gateway as never as { joinAuthorizedRooms: (s: unknown, u: unknown) => Promise<void> })
      .joinAuthorizedRooms(socket, socket.data.user);

    expect(socket.joined).not.toContain(`tenant:${TENANT}:campaigns`);
    expect(socket.disconnect).toHaveBeenCalledWith(true);
  });

  it('leaves the campaign room on revalidation when authorization is lost', async () => {
    const fixture = makeGateway({ membershipSlug: 'tenant.campaigns.read' });
    gateway = fixture.gateway;
    const socket = makeSocket();
    socket.rooms.add(`tenant:${TENANT}:campaigns`);

    // Membership/capability is gone at the next heartbeat.
    fixture.prisma.tenantMembership.findMany = jest.fn(async () => []);
    await (gateway as never as { syncAuthorization: (s: unknown, u: string) => Promise<void> })
      .syncAuthorization(socket, USER);

    expect(socket.left).toContain(`tenant:${TENANT}:campaigns`);
  });
});
