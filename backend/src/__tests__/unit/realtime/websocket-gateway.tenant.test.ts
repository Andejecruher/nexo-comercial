import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Socket, Server as SocketIOServer } from 'socket.io';
import {
  CriticalEventType,
  SocketEventName,
  type RealtimeDurableEvent,
} from '../../../services/realtime/realtime-event.contracts';

jest.mock('../../../utils/token.util', () => ({
  verifyAccessToken: jest.fn(() => ({
    sub: '550e8400-e29b-41d4-a716-446655440010',
    email: 'admin@example.test',
    roles: ['COORDINADOR'],
    type: 'access',
  })),
}));

import {
  WebsocketGatewayService,
  type ResolveSocketTenant,
} from '../../../services/realtime/websocket-gateway.service';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const USER = '550e8400-e29b-41d4-a716-446655440010';
const ASSIGNED = '550e8400-e29b-41d4-a716-446655440011';
const CONVERSATION = '550e8400-e29b-41d4-a716-446655440001';

type Middleware = (socket: Socket, next: (err?: Error) => void) => void;
type ConnectionHandler = (socket: Socket) => void;

function flush(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function durableEvent(overrides: Partial<RealtimeDurableEvent> = {}): RealtimeDurableEvent {
  return {
    tenantId: T1,
    eventId: '550e8400-e29b-41d4-a716-446655440000',
    correlationId: 'corr-gateway',
    schemaVersion: 1,
    eventType: CriticalEventType.ConversationUpdated,
    socketEventName: SocketEventName.ConversationUpdated,
    occurredAt: new Date().toISOString(),
    source: 'test',
    conversationId: CONVERSATION,
    ...overrides,
  };
}

describe('WebsocketGatewayService tenant isolation', () => {
  const roomEmitMock = jest.fn();
  const namespaceEmitMock = jest.fn();
  const toMock = jest.fn(() => ({ emit: roomEmitMock }));
  const namespaceUseMock = jest.fn();
  const namespaceOnMock = jest.fn();

  function createIoMock(): SocketIOServer {
    const namespaceMock = {
      emit: namespaceEmitMock,
      to: toMock,
      use: namespaceUseMock,
      on: namespaceOnMock,
    };
    return { of: jest.fn(() => namespaceMock) } as unknown as SocketIOServer;
  }

  function fakeSocket(auth: Record<string, unknown> = {}) {
    const join = jest.fn(async () => undefined);
    const on = jest.fn();
    const emit = jest.fn();
    const disconnect = jest.fn();
    const socket = {
      handshake: { auth, headers: {}, query: {} },
      data: {} as Record<string, unknown>,
      join,
      on,
      emit,
      disconnect,
    } as unknown as Socket;
    return { socket, join, on, emit, disconnect };
  }

  function createGateway(resolveTenant?: ResolveSocketTenant) {
    const gateway = new WebsocketGatewayService(createIoMock(), {
      ...(resolveTenant ? { resolveTenant } : {}),
    });
    const middleware = namespaceUseMock.mock.calls[0]?.[0] as Middleware | undefined;
    const connection = namespaceOnMock.mock.calls.find(
      (call) => call[0] === 'connection',
    )?.[1] as ConnectionHandler | undefined;
    return { gateway, middleware, connection };
  }

  beforeEach(() => {
    roomEmitMock.mockClear();
    namespaceEmitMock.mockClear();
    toMock.mockClear();
    namespaceUseMock.mockClear();
    namespaceOnMock.mockClear();
  });

  it('accepts a socket whose requested tenant has an active membership', async () => {
    const resolveTenant = jest.fn(async (_userId: string, requested: string | undefined) => requested);
    const { middleware } = createGateway(resolveTenant);
    const { socket } = fakeSocket({ token: 'synthetic-jwt', tenantId: T1 });
    const next = jest.fn();

    middleware?.(socket, next);
    await flush();

    expect(resolveTenant).toHaveBeenCalledWith(USER, T1);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]).toHaveLength(0);
    expect(socket.data.user).toMatchObject({ userId: USER, tenantId: T1 });
  });

  it('rejects a socket requesting a tenant without membership', async () => {
    const resolveTenant = jest.fn(async () => {
      throw new Error('Tenant access denied');
    });
    const { middleware } = createGateway(resolveTenant);
    const { socket } = fakeSocket({ token: 'synthetic-jwt', tenantId: T2 });
    const next = jest.fn();

    middleware?.(socket, next);
    await flush();

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ message: 'Tenant access denied' });
    expect(socket.data.user).toBeUndefined();
  });

  it('rejects a panel user without a resolved tenant', async () => {
    const resolveTenant = jest.fn(async () => undefined);
    const { middleware } = createGateway(resolveTenant);
    const { socket } = fakeSocket({ token: 'synthetic-jwt' });
    const next = jest.fn();

    middleware?.(socket, next);
    await flush();

    expect(next.mock.calls[0]?.[0]).toMatchObject({ message: 'Tenant required' });
  });

  it('rejects a malformed tenant id before resolving it', () => {
    const resolveTenant = jest.fn<ResolveSocketTenant>();
    const { middleware } = createGateway(resolveTenant);
    const { socket } = fakeSocket({ token: 'synthetic-jwt', tenantId: 'not-a-uuid' });
    const next = jest.fn();

    middleware?.(socket, next);

    expect(resolveTenant).not.toHaveBeenCalled();
    expect(next.mock.calls[0]?.[0]).toMatchObject({ message: 'Invalid tenant id' });
  });

  it('joins the tenant room and scopes presence to it', () => {
    const { connection } = createGateway();
    const { socket, join } = fakeSocket();
    socket.data.user = { userId: USER, email: 'admin@example.test', roles: ['COORDINADOR'], tenantId: T1 };

    connection?.(socket);

    expect(join).toHaveBeenCalledWith(`tenant:${T1}`);
    expect(join).toHaveBeenCalledWith(`tenant:${T1}:user:${USER}`);
    expect(toMock).toHaveBeenCalledWith(`tenant:${T1}`);
    expect(namespaceEmitMock).not.toHaveBeenCalled();
  });

  it('emits tenant events to the tenant room instead of the whole namespace', () => {
    const { gateway } = createGateway();

    gateway.emitRealtimeEvent(durableEvent());

    expect(toMock).toHaveBeenCalledWith(`tenant:${T1}`);
    expect(namespaceEmitMock).not.toHaveBeenCalled();
  });

  it('targets the tenant-scoped user room, never the global one', () => {
    const { gateway } = createGateway();

    gateway.emitRealtimeEvent(durableEvent({ inboxPatch: { assignedUserId: ASSIGNED } }));

    expect(toMock).toHaveBeenCalledWith(`tenant:${T1}:user:${ASSIGNED}`);
    expect(toMock).not.toHaveBeenCalledWith(`user:${ASSIGNED}`);
  });
});
