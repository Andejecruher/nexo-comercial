import { PrismaClient, type Prisma } from '@prisma/client';
import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import { randomInt } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';

import { createIdentity } from '../../saas/identity';
import {
  attachWhatsappRealtime,
  WHATSAPP_REALTIME_PATH,
  type WhatsappRealtimeEvent,
} from '../../saas/whatsapp-events/realtime';

function disposable(setting: string, role: string) {
  const url = new URL(process.env[setting] ?? 'invalid-disposable-url');
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' ||
      url.pathname !== '/nexo_phase01_saas_test' || url.username !== role) {
    throw new Error('Expected disposable SaaS database and role');
  }
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

const migrator = disposable('SAAS_TEST_MIGRATOR_DATABASE_URL', 'nexo_migrator');
const runtime = disposable('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime');
const worker = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker');
const secret = 'realtime-postgres-fixture-signing-value';
const identity = createIdentity(runtime, secret, false);

const service: ReturnType<typeof attachWhatsappRealtime>[] = [];
const sockets: Socket[] = [];
const ports: number[] = [];

type Id = { id: string };
function id(rows: Id[]) {
  if (!rows[0]) throw new Error('Missing fixture ID');
  return rows[0].id;
}

async function fixture() {
  const key = String(randomInt(1_000_000, 999_999_999));
  const [owner, subscriber] = await migrator.$queryRaw<Id[]>`
    INSERT INTO saas.users (email, password_hash)
    VALUES
      (${'wa-realtime-owner-' + key + '@example.test'}, saas.crypt('phase04-fixture-only', saas.gen_salt('bf', 4))),
      (${'wa-realtime-member-' + key + '@example.test'}, saas.crypt('phase04-fixture-only', saas.gen_salt('bf', 4)))
    RETURNING id
  `;
  if (!owner || !subscriber) throw new Error('Missing fixture users');
  const userId = subscriber.id;
  const tenantId = id(await migrator.$queryRaw<Id[]>`
    SELECT saas.provision_tenant((SELECT user_id FROM saas.platform_admins WHERE active LIMIT 1),
      ${'wa-realtime-' + key}, 'Realtime fixture', ${owner.id}::uuid, 'pro', gen_random_uuid()) AS id
  `);
  const app = key + '1';
  const waba = key + '2';
  const phoneId = key + '3';
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('app', ${app}, ${tenantId}::uuid, NULL, NULL),
      ('waba', ${waba}, ${tenantId}::uuid, 'app', ${app}),
      ('phone', ${phoneId}, ${tenantId}::uuid, 'waba', ${waba})
  `;
  const integrationId = id(await migrator.$queryRaw<Id[]>`
    INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
    VALUES (${tenantId}::uuid, ${app}, 'Realtime simulation only') RETURNING id
  `);
  const wabaId = id(await migrator.$queryRaw<Id[]>`
    INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, ${app}, ${waba}) RETURNING id
  `);
  const lineId = id(await migrator.$queryRaw<Id[]>`
    INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
    VALUES (${tenantId}::uuid, ${wabaId}::uuid, ${waba}, ${phoneId}, 'Realtime line') RETURNING id
  `);
  const citizen = id(await migrator.$queryRaw<Id[]>`
    INSERT INTO saas.citizens (tenant_id, name, phone)
    VALUES (${tenantId}::uuid, 'Private citizen fixture', '529622224466') RETURNING id
  `);
  const conversationId = id(await migrator.$queryRaw<Id[]>`
    SELECT saas.ensure_canonical_conversation(${tenantId}::uuid, ${lineId}::uuid, ${citizen}::uuid,
      'citizen_recontact') AS id
  `);
  const memberId = id(await migrator.$queryRaw<Id[]>`
    INSERT INTO saas.tenant_memberships (tenant_id, user_id)
    VALUES (${tenantId}::uuid, ${userId}::uuid) RETURNING id
  `);
  await migrator.$executeRaw`
    INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
    SELECT tenant_id, ${memberId}::uuid, id FROM saas.roles
    WHERE tenant_id = ${tenantId}::uuid AND slug = 'admin'
  `;
  const sessionId = id(await migrator.$queryRaw<Id[]>`
    INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
    SELECT id, decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'),
      authz_version, now() + interval '1 day' FROM saas.users WHERE id = ${userId}::uuid RETURNING id
  `);
  await migrator.$executeRaw`
    INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
    VALUES (${tenantId}::uuid, ${lineId}::uuid, ${memberId}::uuid)
  `;
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_simulation_gates (tenant_id, integration_id, realtime)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, true)
  `;
  const token = jwt.sign({ sid: sessionId, typ: 'access', sub: userId }, secret, {
    algorithm: 'HS256', audience: 'nexo-saas-api', issuer: 'nexo-saas', expiresIn: '15m',
  });
  return { scope: { tenantId, lineId, conversationId }, memberId, userId, sessionId, token };
}

let actor: Awaited<ReturnType<typeof fixture>>;
let foreign: Awaited<ReturnType<typeof fixture>>;

beforeAll(async () => {
  const rows = await migrator.$queryRaw<{ cluster: string; role: string }[]>`
    SELECT current_setting('cluster_name') AS cluster, current_user AS role
  `;
  expect(rows).toEqual([{ cluster: expect.stringMatching(/^nexo-phase01-/), role: 'nexo_migrator' }]);
  [actor, foreign] = await Promise.all([fixture(), fixture()]);
  for (let i = 0; i < 2; i++) {
    const http = createServer();
    service.push(attachWhatsappRealtime(http, {
      prisma: runtime, identity, allowedOrigins: [], pollIntervalMs: 35,
    }));
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    ports.push((http.address() as AddressInfo).port);
  }
}, 15_000);

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.disconnect();
});

afterAll(async () => {
  await Promise.all(service.map((server) => server.close()));
  await Promise.all([runtime.$disconnect(), migrator.$disconnect(), worker.$disconnect()]);
});

function open(port: number, token = actor.token) {
  const socket = io('http://127.0.0.1:' + port, {
    auth: { accessToken: token }, path: WHATSAPP_REALTIME_PATH, transports: ['websocket'],
    reconnection: false, timeout: 2000,
  });
  sockets.push(socket);
  return new Promise<Socket>((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

const subscribe = (socket: Socket, scope: typeof actor.scope) =>
  socket.timeout(3500).emitWithAck('whatsapp:subscribe', scope);

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function observed(socket: Socket) {
  const changes: WhatsappRealtimeEvent[] = [];
  const ended = deferred();
  const disconnected = deferred();
  socket.on('whatsapp:changed', (event) => changes.push(event));
  socket.once('whatsapp:subscription-ended', ended.resolve);
  socket.once('disconnect', () => disconnected.resolve());
  return { changes, ended: ended.promise, disconnected: disconnected.promise };
}

async function atMost(promise: Promise<unknown>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Realtime assertion timed out')), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function snapshot(tx: Prisma.TransactionClient) {
  const { userId, sessionId, scope } = actor;
  return tx.$queryRaw`SELECT id, version, type FROM saas.read_simulated_whatsapp_realtime(
    ${userId}::uuid, ${sessionId}::uuid, ${scope.tenantId}::uuid, ${scope.lineId}::uuid,
    ${scope.conversationId}::uuid
  )`;
}

async function record(tx: Prisma.TransactionClient) {
  const { tenantId, lineId, conversationId } = actor.scope;
  await tx.$queryRaw`SELECT saas.record_simulated_whatsapp_change(
    ${tenantId}::uuid, ${lineId}::uuid, ${conversationId}::uuid, 'messages_changed'
  )::text`;
}

function revokeLine(tx: Prisma.TransactionClient, revoked: boolean) {
  return tx.$executeRaw`
    UPDATE saas.communication_line_memberships SET revoked_at = CASE WHEN ${revoked} THEN now() ELSE NULL END
    WHERE (tenant_id, line_id, membership_id) =
      (${actor.scope.tenantId}::uuid, ${actor.scope.lineId}::uuid, ${actor.memberId}::uuid)
  `;
}

it('exposes only a scoped runtime function and suppresses uncommitted events on both instances', async () => {
  await expect(runtime.$queryRaw`SELECT * FROM saas.whatsapp_realtime_events`)
    .rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(snapshot(worker)).rejects.toMatchObject({ meta: { code: '42501' } });
  const [one, two] = await Promise.all(ports.map((port) => open(port)));
  const unauthorised = await open(ports[1]!, foreign.token);
  const captures = [one!, two!, unauthorised].map(observed);
  await expect(subscribe(unauthorised, actor.scope)).resolves.toEqual({ ok: false });
  await expect(subscribe(one!, { ...actor.scope, conversationId: foreign.scope.conversationId }))
    .resolves.toEqual({ ok: false });
  await expect(subscribe(one!, { ...actor.scope, lineId: foreign.scope.lineId }))
    .resolves.toEqual({ ok: false });
  await Promise.all([one!, two!].map((socket) =>
    expect(subscribe(socket, actor.scope)).resolves.toEqual({ ok: true })));

  await expect(migrator.$transaction(async (tx) => {
    await record(tx);
    await expect(snapshot(runtime)).resolves.toEqual([{ id: null, version: 0, type: null }]);
    expect(captures.map(({ changes }) => changes)).toEqual([[], [], []]);
    throw new Error('roll back fixture');
  })).rejects.toThrow('roll back fixture');
  expect(captures.map(({ changes }) => changes)).toEqual([[], [], []]);

  const deliveries = [one!, two!].map((socket) =>
    new Promise<WhatsappRealtimeEvent>((resolve) => socket.once('whatsapp:changed', resolve)));
  await migrator.$transaction(record);
  await atMost(Promise.all(deliveries), 3500);
  const [event] = await Promise.all(deliveries);
  expect(event).toEqual({ ...actor.scope, type: 'messages_changed', id: expect.any(String), version: 1 });
  expect(captures.map(({ changes }) => changes)).toEqual([[event], [event], []]);
});

it('holds real authorization rows through selection and revokes before emitting a concurrent update', async () => {
  await runtime.$transaction(async (tx) => {
    await snapshot(tx);
    await expect(migrator.$queryRaw`
      SELECT 1 FROM saas.communication_line_memberships
      WHERE (tenant_id, line_id, membership_id) =
        (${actor.scope.tenantId}::uuid, ${actor.scope.lineId}::uuid, ${actor.memberId}::uuid)
      FOR NO KEY UPDATE NOWAIT
    `).rejects.toMatchObject({ meta: { code: '55P03' } });
  });
  const connected = await Promise.all(ports.map((port) => open(port)));
  const captures = connected.map(observed);
  await Promise.all(connected.map((socket) =>
    expect(subscribe(socket, actor.scope)).resolves.toEqual({ ok: true })));

  const locked = deferred();
  const commit = deferred();
  const update = migrator.$transaction(async (tx) => {
    await revokeLine(tx, true);
    await record(tx);
    locked.resolve();
    await commit.promise;
  });
  try {
    await atMost(locked.promise, 3500);
    // Start a snapshot behind the already acquired revocation lock. PostgreSQL
    // must recheck the line grant after the writer commits, not use a stale row.
    const started = deferred<number>();
    const waiting = runtime.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (!row) throw new Error('Missing realtime reader backend PID');
      started.resolve(row.pid);
      return snapshot(tx);
    });
    const pid = await started.promise;
    const deadline = Date.now() + 2000;
    let blocked = false;
    while (!blocked && Date.now() < deadline) {
      const [lock] = await migrator.$queryRaw<{ blocked: boolean }[]>`
        SELECT cardinality(pg_blocking_pids(${pid}::integer)) > 0 AS blocked
      `;
      blocked = lock?.blocked === true;
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    commit.resolve();
    await update;
    await expect(waiting).resolves.toEqual([]);
    expect(blocked).toBe(true);
    await atMost(Promise.all(captures.map(({ ended }) => ended)), 3500);
    expect(captures.map(({ changes }) => changes)).toEqual([[], []]);
    for (const socket of connected) {
      await expect(subscribe(socket, actor.scope)).resolves.toEqual({ ok: false });
    }
  } finally {
    commit.resolve();
    await update;
    await revokeLine(migrator, false);
  }
});

it.each(['membership', 'permission'] as const)('invalidates an existing subscription after %s revocation', async (authorization) => {
  const connected = await Promise.all(ports.map((port) => open(port)));
  const captures = connected.map(observed);
  await Promise.all(connected.map((socket) =>
    expect(subscribe(socket, actor.scope)).resolves.toEqual({ ok: true })));

  if (authorization === 'membership') {
    const setStatus = (status: string) => migrator.$executeRaw`
      UPDATE saas.tenant_memberships SET status = ${status}
      WHERE (tenant_id, id) = (${actor.scope.tenantId}::uuid, ${actor.memberId}::uuid)
    `;
    await setStatus('revoked');
    try {
      await atMost(Promise.all(captures.map(({ ended }) => ended)), 3500);
    } finally {
      await setStatus('active');
    }
  } else {
    const removed = await migrator.$queryRaw<{ role_id: string }[]>`
      DELETE FROM saas.role_permissions
      WHERE tenant_id = ${actor.scope.tenantId}::uuid AND permission_slug = 'communications.history.read'
      RETURNING role_id
    `;
    expect(removed.length).toBeGreaterThan(0);
    try {
      await atMost(Promise.all(captures.map(({ ended }) => ended)), 3500);
    } finally {
      for (const { role_id } of removed) {
        await migrator.$executeRaw`
          INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
          VALUES (${actor.scope.tenantId}::uuid, ${role_id}::uuid, 'communications.history.read')
        `;
      }
    }
  }
  expect(captures.map(({ changes }) => changes)).toEqual([[], []]);
});

it('invalidates the connection when its database session expires', async () => {
  const connected = await Promise.all(ports.map((port) => open(port, foreign.token)));
  const captures = connected.map(observed);
  await Promise.all(connected.map((socket) =>
    expect(subscribe(socket, foreign.scope)).resolves.toEqual({ ok: true })));
  await migrator.$executeRaw`
    UPDATE saas.refresh_sessions SET expires_at = clock_timestamp() + interval '150 milliseconds'
    WHERE (user_id, id) = (${foreign.userId}::uuid, ${foreign.sessionId}::uuid)
  `;
  await atMost(Promise.all(captures.map(({ disconnected }) => disconnected)), 3500);
  expect(captures.map(({ changes }) => changes)).toEqual([[], []]);
});

it('propagates logout and prevents reconnecting the revoked session across instances', async () => {
  const connected = await Promise.all(ports.map((port) => open(port)));
  const captures = connected.map(observed);
  await Promise.all(connected.map((socket) =>
    expect(subscribe(socket, actor.scope)).resolves.toEqual({ ok: true })));
  await identity.logout({ get: () => 'Bearer ' + actor.token } as unknown as Request);
  await migrator.$transaction(record);
  await atMost(Promise.all(captures.map(({ disconnected }) => disconnected)), 3500);
  expect(captures.map(({ changes }) => changes)).toEqual([[], []]);
  await Promise.all(ports.map((port) => expect(open(port)).rejects.toThrow('unauthorized')));
});
