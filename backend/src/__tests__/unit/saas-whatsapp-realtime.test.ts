import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import { io, type Socket } from 'socket.io-client';

import { createIdentity } from '../../saas/identity';
import {
  attachWhatsappRealtime,
  WHATSAPP_REALTIME_PATH,
  type WhatsappRealtimeEvent,
} from '../../saas/whatsapp-events/realtime';

const secret = 'realtime-test-signature-only-without-credentials';
const session = { userId: randomUUID(), sessionId: randomUUID() };
const origin = 'https://workbench.example.test';
const scope = { tenantId: randomUUID(), lineId: randomUUID(), conversationId: randomUUID() };
const second = { tenantId: randomUUID(), lineId: randomUUID(), conversationId: randomUUID() };
const differentLine = { ...scope, lineId: randomUUID() };
const badConversation = { ...scope, conversationId: randomUUID() };
const change = { id: randomUUID(), version: 1, type: 'messages_changed' as const };
const accept = { ok: true };
const deny = { ok: false };

function sign(expiresIn = 900) {
  return jwt.sign({ sid: session.sessionId, typ: 'access', sub: session.userId }, secret, {
    algorithm: 'HS256',
    audience: 'nexo-saas-api',
    issuer: 'nexo-saas',
    expiresIn,
  });
}

function until<T>(fn: () => T | undefined, timeout = 1800): Promise<T> {
  const expires = Date.now() + timeout;
  return new Promise((resolve, reject) => {
    function check() {
      const result = fn();
      if (result !== undefined) resolve(result);
      else if (Date.now() > expires) reject(new Error('Realtime assertion timed out'));
      else setTimeout(check, 10);
    }
    check();
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function database() {
  const state = {
    active: true,
    blocked: new Set<string>(),
    latest: new Map<string, { id: string; version: number; type: string }>(),
    readBarrier: undefined as ReturnType<typeof deferred> | undefined,
    reads: 0,
  };
  const query = async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const sql = strings.join('');
    if (sql.includes('set_config')) return [];
    if (sql.includes('saas.active_session')) return [{ active: state.active }];
    if (!sql.includes('saas.read_simulated_whatsapp_realtime')) throw new Error('Unexpected query');
    const [userId, sessionId, tenantId, lineId, conversationId] = args;
    state.reads++;
    if (
      userId !== session.userId ||
      sessionId !== session.sessionId ||
      !state.active ||
      ![scope, second].some(
        (candidate) =>
          candidate.tenantId === tenantId &&
          candidate.lineId === lineId &&
          candidate.conversationId === conversationId &&
          !state.blocked.has(candidate.conversationId),
      )
    )
      return [];
    const event = state.latest.get(String(conversationId));
    const readBarrier = state.readBarrier;
    if (readBarrier) {
      state.readBarrier = undefined;
      await readBarrier.promise;
    }
    return [
      {
        id: event?.id ?? null,
        version: event?.version ?? 0,
        type: event?.type ?? null,
        valid_ms: 30_000,
      },
    ];
  };
  const prisma = {
    $queryRaw: query,
    $transaction: async (work: (tx: { $queryRaw: typeof query }) => Promise<unknown>) =>
      work({ $queryRaw: query }),
  } as unknown as PrismaClient;
  return { prisma, state };
}

let clients: Socket[];
let servers: ReturnType<typeof attachWhatsappRealtime>[];

beforeEach(() => {
  clients = [];
  servers = [];
});
afterEach(async () => {
  for (const client of clients) client.disconnect();
  await Promise.all(servers.map((server) => server.close()));
});

async function setup(prisma: PrismaClient) {
  const http: Server = createServer();
  const server = attachWhatsappRealtime(http, {
    prisma,
    identity: createIdentity(prisma, secret, false),
    allowedOrigins: [origin],
    pollIntervalMs: 20,
  });
  servers.push(server);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  return (http.address() as AddressInfo).port;
}

function open(port: number, accessToken = sign(), requestOrigin = origin) {
  const client = io('http://127.0.0.1:' + port, {
    path: WHATSAPP_REALTIME_PATH,
    auth: { accessToken },
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { Origin: requestOrigin },
  });
  clients.push(client);
  return client;
}

async function connect(client: Socket) {
  await new Promise<void>((resolve, reject) => {
    client.once('connect', resolve);
    client.once('connect_error', reject);
  });
  return client;
}

const subscribe = (socket: Socket, request: object | null) =>
  socket.timeout(1400).emitWithAck('whatsapp:subscribe', request) as Promise<{ ok: boolean }>;

it('rejects expired or revoked connections and origins outside the allowlist', async () => {
  const db = database();
  const port = await setup(db.prisma);
  await expect(connect(open(port, sign(-30)))).rejects.toThrow();
  await expect(connect(open(port, sign(), 'https://untrusted.example.test'))).rejects.toThrow();
  db.state.active = false;
  await expect(connect(open(port))).rejects.toThrow();
});

it('individually authorizes tenant, line and conversation on both instances and sends only minimal changes once', async () => {
  const db = database();
  const [a, b] = await Promise.all([setup(db.prisma), setup(db.prisma)]);
  const [one, two, unrelated] = await Promise.all([a, b, b].map((port) => connect(open(port))));
  const delivered: WhatsappRealtimeEvent[][] = [[], [], []];
  [one, two, unrelated].forEach((socket, i) =>
    socket.on('whatsapp:changed', (event: WhatsappRealtimeEvent) => delivered[i]!.push(event)),
  );
  await expect(subscribe(unrelated, { ...scope, tenantId: second.tenantId })).resolves.toEqual(
    deny,
  );
  await expect(subscribe(unrelated, differentLine)).resolves.toEqual(deny);
  await expect(subscribe(unrelated, badConversation)).resolves.toEqual(deny);
  await expect(subscribe(unrelated, second)).resolves.toEqual(accept);
  await expect(subscribe(one, scope)).resolves.toEqual(accept);
  await expect(subscribe(two, scope)).resolves.toEqual(accept);

  db.state.latest.set(scope.conversationId, {
    ...change,
    privateBody: 'must never leave storage',
  } as typeof change);
  await until(() => (delivered[0]!.length && delivered[1]!.length ? true : undefined));
  const reads = db.state.reads;
  await until(() => (db.state.reads > reads + 6 ? true : undefined));
  expect(delivered).toEqual([[{ ...scope, ...change }], [{ ...scope, ...change }], []]);

  const disconnected = new Promise<void>((resolve) => one.once('disconnect', () => resolve()));
  one.disconnect();
  await disconnected;
  const replacement = await connect(open(a));
  const newEvents: WhatsappRealtimeEvent[] = [];
  replacement.on('whatsapp:changed', (event) => newEvents.push(event));
  await expect(subscribe(replacement, scope)).resolves.toEqual(accept);
  const next = { ...change, id: randomUUID(), version: 2 };
  db.state.latest.set(scope.conversationId, next);
  await until(() => (newEvents.length ? true : undefined));
  expect(newEvents).toEqual([{ ...scope, ...next }]);
});

it('does not restore a previously selected scope when its async response arrives after a tenant/line switch', async () => {
  const db = database();
  const port = await setup(db.prisma);
  const client = await connect(open(port));
  const delivered: WhatsappRealtimeEvent[] = [];
  client.on('whatsapp:changed', (event) => delivered.push(event));

  const stale = deferred();
  db.state.readBarrier = stale;
  const oldSelection = subscribe(client, scope);
  await until(() => (db.state.readBarrier === undefined ? true : undefined));
  // A later packet is processed by Socket.IO before releasing the original authorization.
  const peer = [...servers[0]!.sockets.sockets.values()][0]!;
  const switchArrived = new Promise<void>((resolve) =>
    peer.once('whatsapp:subscribe', () => resolve()),
  );
  const switchSelection = subscribe(client, second);
  await switchArrived;
  stale.resolve();
  await expect(oldSelection).resolves.toEqual(deny);
  await expect(switchSelection).resolves.toEqual(accept);
  db.state.latest.set(scope.conversationId, change);
  const next = { ...change, id: randomUUID() };
  db.state.latest.set(second.conversationId, next);
  await until(() => (delivered.length ? true : undefined));
  expect(delivered).toEqual([{ ...second, ...next }]);
});

it('discards a pending delivery when the socket unsubscribes, then disconnects on session revocation', async () => {
  const db = database();
  const client = await connect(open(await setup(db.prisma)));
  const delivered: WhatsappRealtimeEvent[] = [];
  client.on('whatsapp:changed', (event) => delivered.push(event));
  await expect(subscribe(client, scope)).resolves.toEqual(accept);

  const stale = deferred();
  db.state.readBarrier = stale;
  db.state.latest.set(scope.conversationId, change);
  await until(() => (db.state.readBarrier === undefined ? true : undefined));
  await expect(subscribe(client, null)).resolves.toEqual(accept);
  stale.resolve();
  db.state.active = false;
  await until(() => (!client.connected ? true : undefined));
  expect(delivered).toEqual([]);
});

it('never sends a delayed authorization result after bearer expiry', async () => {
  const db = database();
  const client = await connect(open(await setup(db.prisma), sign(2)));
  const delivered: WhatsappRealtimeEvent[] = [];
  client.on('whatsapp:changed', (event) => delivered.push(event));
  await expect(subscribe(client, scope)).resolves.toEqual(accept);
  const stale = deferred();
  db.state.readBarrier = stale;
  db.state.latest.set(scope.conversationId, change);
  await until(() => (db.state.readBarrier === undefined ? true : undefined));
  try {
    await until(() => (!client.connected ? true : undefined), 2500);
  } finally {
    stale.resolve();
  }
  expect(delivered).toEqual([]);
});
