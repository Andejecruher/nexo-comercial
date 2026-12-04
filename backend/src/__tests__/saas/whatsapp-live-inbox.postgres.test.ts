import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { randomInt, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';

import { createSaasApp } from '../../saas/app';
import { createIdentity } from '../../saas/identity';
import {
  attachWhatsappRealtime,
  WHATSAPP_REALTIME_PATH,
} from '../../saas/whatsapp-events/realtime';

function disposable(setting: string, role: string) {
  const url = new URL(process.env[setting] ?? 'invalid-disposable-url');
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/nexo_phase01_saas_test' ||
    url.username !== role
  ) {
    throw new Error('Expected disposable SaaS database and role');
  }
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

const admin = disposable('SAAS_TEST_MIGRATOR_DATABASE_URL', 'nexo_migrator');
const runtime = disposable('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime');
const secret = 'unsigned-fixture-data-local-realtime-authentication-only';
const origin = 'https://workbench.example.test';
const app = createSaasApp({
  prisma: runtime,
  webOrigin: origin,
  jwtSecret: secret,
  secureCookies: false,
  simulatedWhatsAppActions: true,
});
const sockets: Socket[] = [];
const servers: ReturnType<typeof attachWhatsappRealtime>[] = [];

beforeAll(async () => {
  await expect(
    admin.$queryRaw`SELECT current_user AS role, current_setting('cluster_name') AS cluster`,
  ).resolves.toEqual([{ role: 'nexo_migrator', cluster: expect.stringMatching(/^nexo-phase01-/) }]);
});
afterAll(async () => {
  sockets.forEach((socket) => socket.disconnect());
  await Promise.all(servers.map((server) => server.close()));
  await Promise.all([admin.$disconnect(), runtime.$disconnect()]);
});

async function fixture() {
  const suffix = randomUUID();
  const external = String(randomInt(100_000_000, 900_000_000));
  const [{ userId }] = await admin.$queryRaw<{ userId: string }[]>`
    INSERT INTO saas.users (email, password_hash)
    VALUES (${'live-' + suffix + '@example.test'}, 'simulation-only') RETURNING id AS "userId"`;
  const [{ tenantId }] = await admin.$queryRaw<{ tenantId: string }[]>`
    SELECT saas.provision_tenant((SELECT user_id FROM saas.platform_admins WHERE active LIMIT 1),
      ${'live-' + suffix}, 'Live inbox fixture', ${userId}::uuid, 'pro', gen_random_uuid()) AS "tenantId"`;
  const [{ membershipId }] = await admin.$queryRaw<{ membershipId: string }[]>`
    SELECT id AS "membershipId" FROM saas.tenant_memberships WHERE tenant_id = ${tenantId}::uuid`;
  const [{ citizenId }] = await admin.$queryRaw<{ citizenId: string }[]>`
    INSERT INTO saas.citizens (tenant_id, name, phone)
    VALUES (${tenantId}::uuid, 'Synthetic contact', '529611112299') RETURNING id AS "citizenId"`;
  const [{ sessionId }] = await admin.$queryRaw<{ sessionId: string }[]>`
    INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
    VALUES (${userId}::uuid, decode(replace(${suffix} || gen_random_uuid()::text, '-', ''), 'hex'),
      1, now() + interval '1 day') RETURNING id AS "sessionId"`;
  const code = (digit: string) => external + digit;
  await admin.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
      VALUES ('app', ${code('1')}, ${tenantId}::uuid, NULL, NULL),
             ('waba', ${code('2')}, ${tenantId}::uuid, 'app', ${code('1')}),
             ('phone', ${code('3')}, ${tenantId}::uuid, 'waba', ${code('2')}),
             ('phone', ${code('4')}, ${tenantId}::uuid, 'waba', ${code('2')})`;
  const [{ integrationId }] = await admin.$queryRaw<{ integrationId: string }[]>`
    INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
      VALUES (${tenantId}::uuid, ${code('1')}, 'Fixture') RETURNING id AS "integrationId"`;
  const [{ accountId }] = await admin.$queryRaw<{ accountId: string }[]>`
    INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
      VALUES (${tenantId}::uuid, ${integrationId}::uuid, ${code('1')}, ${code('2')}) RETURNING id AS "accountId"`;
  const [{ id: lineId }, { id: otherLine }] = await admin.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
      VALUES (${tenantId}::uuid, ${accountId}::uuid, ${code('2')}, ${code('3')}, 'Visible'),
             (${tenantId}::uuid, ${accountId}::uuid, ${code('2')}, ${code('4')}, 'Other line') RETURNING id`;
  await admin.$executeRaw`
    INSERT INTO saas.whatsapp_simulation_gates (tenant_id, integration_id, realtime)
      VALUES (${tenantId}::uuid, ${integrationId}::uuid, true)`;
  await admin.$executeRaw`
    INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
      VALUES (${tenantId}::uuid, ${lineId}::uuid, ${membershipId}::uuid)`;
  const access = jwt.sign({ sid: sessionId, typ: 'access', sub: userId }, secret, {
    algorithm: 'HS256',
    audience: 'nexo-saas-api',
    issuer: 'nexo-saas',
    expiresIn: 900,
  });
  return {
    tenantId,
    lineId,
    otherLine,
    membershipId,
    integrationId,
    citizenId,
    userId,
    sessionId,
    access,
  };
}

async function client(accessToken: string) {
  const http = createServer();
  servers.push(
    attachWhatsappRealtime(http, {
      prisma: runtime,
      identity: createIdentity(runtime, secret, false),
      allowedOrigins: [origin],
      pollIntervalMs: 30,
    }),
  );
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const socket = io('http://127.0.0.1:' + (http.address() as AddressInfo).port, {
    path: WHATSAPP_REALTIME_PATH,
    auth: { accessToken },
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { Origin: origin },
  });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}

const subscribe = (socket: Socket, scope: { tenantId: string; lineId: string }) =>
  socket.timeout(1500).emitWithAck('whatsapp:subscribe-line', scope);
function nextEvent(socket: Socket, event: string) {
  return new Promise<unknown>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Missing expected event: ' + event)), 2000);
    socket.once(event, (data: unknown) => {
      clearTimeout(timeout);
      resolve(data);
    });
  });
}

function canonical(f: Awaited<ReturnType<typeof fixture>>, lineId = f.lineId) {
  return admin.$queryRaw<{ id: string }[]>`
    SELECT saas.ensure_canonical_conversation(${f.tenantId}::uuid, ${lineId}::uuid,
      ${f.citizenId}::uuid, 'citizen_recontact') AS id`;
}

it('refreshes an empty inbox across two instances, denies other scopes and stops after durable revocation', async () => {
  const f = await fixture();
  const other = await fixture();
  const a = await client(f.access);
  const b = await client(f.access);
  const denied = await client(other.access);
  const scope = { tenantId: f.tenantId, lineId: f.lineId };
  const unrelated = jest.fn();
  denied.on('whatsapp:line-changed', unrelated);
  await expect(a.timeout(1500).emitWithAck('whatsapp:subscribe', scope)).resolves.toEqual({
    ok: false,
  });
  await expect(subscribe(denied, scope)).resolves.toEqual({ ok: false });
  await expect(
    subscribe(denied, { tenantId: other.tenantId, lineId: other.lineId }),
  ).resolves.toEqual({ ok: true });
  await expect(subscribe(a, { ...scope, lineId: f.otherLine })).resolves.toEqual({ ok: false });
  await expect(subscribe(a, scope)).resolves.toEqual({ ok: true });
  await expect(subscribe(b, scope)).resolves.toEqual({ ok: true });
  const events = [a, b].map((socket) => nextEvent(socket, 'whatsapp:line-changed'));
  const [{ id }] = await canonical(f);
  await admin.$queryRaw`
    SELECT saas.record_simulated_whatsapp_change(${scope.tenantId}::uuid, ${scope.lineId}::uuid,
      ${id}::uuid, 'messages_changed') IS NULL AS ignored`;
  await expect(Promise.all(events)).resolves.toEqual([scope, scope]);

  const ends = [a, b].map((socket) => nextEvent(socket, 'whatsapp:subscription-ended'));
  const leaked = jest.fn();
  a.on('whatsapp:line-changed', leaked);
  await admin.$transaction(async (tx) => {
    const [{ pid: locker }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    await tx.$executeRaw`
      UPDATE saas.communication_line_memberships SET revoked_at = now()
      WHERE (tenant_id,line_id,membership_id) =
        (${f.tenantId}::uuid,${f.lineId}::uuid,${f.membershipId}::uuid)`;
    await tx.$queryRaw`
      SELECT saas.record_simulated_whatsapp_change(${scope.tenantId}::uuid, ${scope.lineId}::uuid,
        ${id}::uuid, 'messages_changed') IS NULL AS ignored`;
    let blocked = false;
    for (let n = 0; n < 25 && !blocked; n++) {
      const [{ queued }] = await admin.$queryRaw<{ queued: boolean }[]>`
        SELECT EXISTS(SELECT FROM pg_stat_activity
          WHERE usename = 'nexo_runtime' AND ${locker}::int = ANY(pg_blocking_pids(pid))) AS queued`;
      blocked = queued;
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(blocked).toBe(true);
  });
  await Promise.all(ends);
  expect(leaked).not.toHaveBeenCalled();
  expect(unrelated).not.toHaveBeenCalled();
  await expect(subscribe(a, scope)).resolves.toEqual({ ok: false });

  const disabled = nextEvent(denied, 'whatsapp:subscription-ended');
  await admin.$executeRaw`
    UPDATE saas.whatsapp_simulation_gates SET realtime = false
    WHERE (tenant_id, integration_id) = (${other.tenantId}::uuid, ${other.integrationId}::uuid)`;
  await disabled;
  await expect(
    subscribe(denied, { tenantId: other.tenantId, lineId: other.lineId }),
  ).resolves.toEqual({ ok: false });
  const lines = await request(app)
    .get('/api/saas/communications/lines')
    .set('Authorization', 'Bearer ' + other.access)
    .set('X-Tenant-Id', other.tenantId)
    .expect(200);
  expect(lines.body.items).toEqual([{ id: other.lineId, name: 'Visible' }]);
});

it('returns simulation dispatch state on the exact authorized history page after the latest 100', async () => {
  const f = await fixture();
  const [{ id: conversationId }] = await canonical(f);
  await admin.$executeRaw`
    WITH synthetic AS (
      INSERT INTO saas.messages (tenant_id, line_id, conversation_id, direction, body, idempotency_key, created_at)
      SELECT ${f.tenantId}::uuid,${f.lineId}::uuid,${conversationId}::uuid,'outbound','Synthetic history',
        gen_random_uuid()::text, now() - make_interval(secs => n)
      FROM generate_series(1,101) AS n RETURNING id, created_at
    )
    INSERT INTO saas.whatsapp_sends (tenant_id,line_id,conversation_id,message_id,integration_id,
      actor_member_id,actor_user_id,actor_session_id,request_key,dispatch_phone,state,created_at)
    SELECT ${f.tenantId}::uuid,${f.lineId}::uuid,${conversationId}::uuid,id,${f.integrationId}::uuid,
      ${f.membershipId}::uuid,${f.userId}::uuid,${f.sessionId}::uuid,gen_random_uuid()::text,
      '529611112299','unknown',created_at FROM synthetic`;
  const route = '/api/saas/communications/lines/' + f.lineId + '/conversations/' + conversationId;
  const get = (path: string) =>
    request(app)
      .get(route + path)
      .set('Authorization', 'Bearer ' + f.access)
      .set('X-Tenant-Id', f.tenantId);
  const newest = await get('/messages?limit=100').expect(200);
  expect(newest.body.items).toHaveLength(100);
  const oldest = await get('/messages?cursor=' + newest.body.nextCursor).expect(200);
  expect(oldest.body.items).toEqual([expect.objectContaining({ dispatchState: 'unknown' })]);
  expect(oldest.body.items[0]).not.toHaveProperty('dispatch_phone');
  const caps = await get('/simulation').expect(200);
  expect(caps.body.sends).toHaveLength(100);
  expect(
    caps.body.sends.some(
      (send: { messageId: string }) => send.messageId === oldest.body.items[0].id,
    ),
  ).toBe(false);

  const wrong = await request(app)
    .get(route + '/messages')
    .set('Authorization', 'Bearer ' + f.access)
    .set('X-Tenant-Id', (await fixture()).tenantId);
  expect(wrong.status).toBe(403);
});
