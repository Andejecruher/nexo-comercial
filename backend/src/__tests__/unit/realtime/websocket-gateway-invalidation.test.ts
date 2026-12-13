import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { WebsocketGatewayService } from '../../../services/realtime/websocket-gateway.service';

/**
 * Phase 2.7E (SI-08) — invalidation-driven WebSocket revocation.
 *
 * A single instance receives the event and revalidates its own sockets. The
 * test asserts observable behavior (rooms and disconnects), not room names
 * alone, and proves independent sessions of one user are not both dropped.
 */
const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

type PrismaMock = {
  user: { findUnique: jest.Mock };
  userRole: { findMany: jest.Mock };
  refreshSession: { findFirst: jest.Mock };
  tenantMembership: { findMany: jest.Mock };
};

function makeGateway(options: { campaignAllowed?: boolean; ticketAllowed?: boolean } = {}) {
  const namespace = {
    use: jest.fn(),
    on: jest.fn(),
    emit: jest.fn(),
    to: () => ({ emit: jest.fn() }),
  };
  const campaignAllowed =
    options.campaignAllowed === undefined ? true : options.campaignAllowed;
  const ticketAllowed = options.ticketAllowed === undefined ? true : options.ticketAllowed;
  const prisma: PrismaMock = {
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
        const requested: string[] = typeof slug === 'object' ? slug.in : [slug];
        if (requested.includes('tenant.campaigns.read')) {
          return campaignAllowed ? [{ tenantId: TENANT }] : [];
        }
        if (requested.includes('tenant.tickets.read')) {
          return ticketAllowed ? [{ tenantId: TENANT }] : [];
        }
        return [];
      }),
    },
  };
  const gateway = new WebsocketGatewayService(
    { of: () => namespace, close: jest.fn() } as never,
    {
      prisma: prisma as never,
      capabilities: { isEnabledForTenant: jest.fn(async () => true) } as never,
    },
  );
  return { gateway, prisma };
}

let socketCounter = 0;
function makeSocket(sessionId: string, roles: string[] = []) {
  const joined = new Set<string>();
  const left: string[] = [];
  const socket = {
    id: `socket-${++socketCounter}`,
    connected: true,
    data: {
      user: {
        userId: USER,
        email: 'u@example.test',
        roles,
        sessionId,
      },
    },
    rooms: new Set<string>(),
    on: jest.fn(),
    emit: jest.fn(),
    disconnect: jest.fn(),
    join: jest.fn(async (room: string) => {
      socket.rooms.add(room);
      joined.add(room);
    }),
    leave: jest.fn(async (room: string) => {
      socket.rooms.delete(room);
      left.push(room);
    }),
    joined,
    left,
  };
  return socket;
}

async function connect(
  gateway: WebsocketGatewayService,
  socket: ReturnType<typeof makeSocket>,
): Promise<void> {
  await (
    gateway as never as {
      joinAuthorizedRooms: (s: unknown, u: unknown) => Promise<void>;
    }
  ).joinAuthorizedRooms(socket, socket.data.user);
}

describe('WebsocketGatewayService invalidation', () => {
  let gateway: WebsocketGatewayService | undefined;

  afterEach(() => {
    gateway?.dispose();
    gateway = undefined;
  });

  it('revokes only the session named by the event, not the user other sessions', async () => {
    const fixture = makeGateway();
    gateway = fixture.gateway;
    const first = makeSocket('session-1');
    const second = makeSocket('session-2');
    await connect(gateway, first);
    await connect(gateway, second);

    // The revocation is persisted; the event only triggers the re-read.
    fixture.prisma.refreshSession.findFirst = jest.fn(async (args: any) =>
      args?.where?.jti === 'session-1'
        ? null
        : { revokedAt: null, expiresAt: new Date(Date.now() + 60_000) },
    );

    await gateway.applyAuthorizationInvalidation({
      subject: 'session',
      subjectId: 'session-1',
    });

    expect(first.disconnect).toHaveBeenCalledWith(true);
    expect(second.disconnect).not.toHaveBeenCalled();
  });

  it('removes the campaign room but keeps the independently authorized ticket room', async () => {
    const fixture = makeGateway();
    gateway = fixture.gateway;
    const socket = makeSocket('session-1');
    await connect(gateway, socket);
    expect(socket.rooms.has(`tenant:${TENANT}:campaigns`)).toBe(true);
    expect(socket.rooms.has(`tenant:${TENANT}:tickets`)).toBe(true);

    // Membership/role change: campaigns permission is gone, tickets remain.
    fixture.prisma.tenantMembership.findMany = jest.fn(async (args: any) => {
      const slug = args?.where?.tenantRoles?.some?.tenantRole?.permissions?.some?.permission?.slug;
      const requested: string[] = typeof slug === 'object' ? slug.in : [slug];
      return requested.includes('tenant.campaigns.read') ? [] : [{ tenantId: TENANT }];
    });

    await gateway.applyAuthorizationInvalidation({
      subject: 'membership',
      subjectId: 'membership-1',
      tenantId: TENANT,
    });

    expect(socket.left).toContain(`tenant:${TENANT}:campaigns`);
    expect(socket.rooms.has(`tenant:${TENANT}:tickets`)).toBe(true);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('disconnects every socket of a suspended user', async () => {
    const fixture = makeGateway();
    gateway = fixture.gateway;
    const first = makeSocket('session-1');
    const second = makeSocket('session-2');
    await connect(gateway, first);
    await connect(gateway, second);

    fixture.prisma.user.findUnique = jest.fn(async () => ({ isActive: false }));
    await gateway.applyAuthorizationInvalidation({ subject: 'user', subjectId: USER });

    expect(first.disconnect).toHaveBeenCalledWith(true);
    expect(second.disconnect).toHaveBeenCalledWith(true);
  });

  it('closes a socket when authoritative revalidation keeps failing past the staleness bound', async () => {
    const fixture = makeGateway();
    gateway = fixture.gateway;
    const socket = makeSocket('session-1');
    await connect(gateway, socket);

    fixture.prisma.user.findUnique = jest.fn(async () => {
      throw new Error('database unavailable');
    });
    // Simulate that the last successful check is older than 120 s.
    (socket.data.user as { lastAuthorizedAt?: number }).lastAuthorizedAt = Date.now() - 130_000;

    await gateway.applyAuthorizationInvalidation({ subject: 'user', subjectId: USER });

    expect(socket.disconnect).toHaveBeenCalledWith(true);
  });

  it('drops the platform admin room when the platform role is removed', async () => {
    const fixture = makeGateway();
    gateway = fixture.gateway;
    const socket = makeSocket('session-1', ['SUPER_ADMIN']);
    await connect(gateway, socket);
    expect(socket.rooms.has('platform:admin')).toBe(true);

    fixture.prisma.userRole.findMany = jest.fn(async () => []);
    await gateway.applyAuthorizationInvalidation({
      subject: 'platform_authorization',
      subjectId: USER,
    });

    expect(socket.rooms.has('platform:admin')).toBe(false);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });
});
