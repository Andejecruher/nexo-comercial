import { PrismaClient } from '@prisma/client';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createEmulatedWhatsAppWakeups } from '../../saas/whatsapp-events/emulated-wakeups';
import { createPilotTelemetry } from '../../saas/whatsapp-events/pilot-telemetry';
import { createSimulatedWhatsAppProfile } from '../../saas/whatsapp-events/simulation';
import {
  createSimulatedWhatsAppSendRunner,
  type SimulatedSendOutcome,
  type SimulatedWhatsAppSend,
} from '../../saas/whatsapp-events/send';
import { runInTenant } from '../../saas/context';

import type { InboundEvent } from '../../saas/whatsapp-events/ingress';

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

const migrator = disposable('SAAS_TEST_MIGRATOR_DATABASE_URL', 'nexo_migrator');
const runtime = disposable('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime');
const worker = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker');
const phone = '529622224466';
type Message = Extract<InboundEvent, { kind: 'message' }>;

let events: Message[];

function firstId(rows: { id: string }[]) {
  const id = rows[0]?.id;
  if (!id) throw new Error('Missing fixture row');
  return id;
}

async function fixture(i: number): Promise<Message[]> {
  const code = String(randomInt(1_000_000, 999_999_999)) + i;
  const ownerId = firstId(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.users (email, password_hash)
    VALUES (${'wa-sim-' + code + '@example.test'}, saas.crypt('phase04-fixture-only', saas.gen_salt('bf', 4))) RETURNING id
  `,
  );
  const tenantId = firstId(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT saas.provision_tenant((SELECT user_id FROM saas.platform_admins WHERE active LIMIT 1),
      ${'wa-sim-' + code}, 'Simulation fixture', ${ownerId}::uuid, 'pro', gen_random_uuid()) AS id
  `,
  );
  const metaAppId = code + '1';
  const metaWabaId = code + '2';
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('app', ${metaAppId}, ${tenantId}::uuid, NULL, NULL),
      ('waba', ${metaWabaId}, ${tenantId}::uuid, 'app', ${metaAppId})
  `;
  const integrationId = firstId(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
    VALUES (${tenantId}::uuid, ${metaAppId}, 'Simulation only') RETURNING id
  `,
  );
  const wabaId = firstId(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, ${metaAppId}, ${metaWabaId}) RETURNING id
  `,
  );
  const lines = [];
  for (const j of [1, 2]) {
    const phoneNumberId = code + '3' + j;
    await migrator.$executeRaw`
      INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
      VALUES ('phone', ${phoneNumberId}, ${tenantId}::uuid, 'waba', ${metaWabaId})
    `;
    const lineId = firstId(
      await migrator.$queryRaw<{ id: string }[]>`
      INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
      VALUES (${tenantId}::uuid, ${wabaId}::uuid, ${metaWabaId}, ${phoneNumberId}, 'Fixture line') RETURNING id
    `,
    );
    lines.push({
      kind: 'message',
      tenantId,
      integrationId,
      metaAppId,
      wabaId,
      metaWabaId,
      lineId,
      phoneNumberId,
      externalId: 'wamid.same-four-lines',
      phone,
      occurredAt: '2026-11-15T15:00:00.000Z',
      messageType: 'text',
      body: 'fixture',
    } satisfies Message);
  }
  return lines;
}

function ingest(items: InboundEvent[]) {
  return worker.$queryRaw<{ inserted: number }[]>`
    SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify(items)}::jsonb) AS inserted
  `;
}

beforeAll(async () => {
  const rows = await migrator.$queryRaw<{ cluster: string; role: string }[]>`
    SELECT current_setting('cluster_name') AS cluster, current_user AS role
  `;
  expect(rows).toEqual([
    { cluster: expect.stringMatching(/^nexo-phase01-/), role: 'nexo_migrator' },
  ]);
  events = [...(await fixture(1)), ...(await fixture(2))];
});
afterAll(async () =>
  Promise.all([migrator.$disconnect(), runtime.$disconnect(), worker.$disconnect()]),
);

it('requires an explicit simulation gate and prevents a runtime writer by default', async () => {
  await expect(ingest([events[0]!])).rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(
    runtime.$queryRaw`SELECT saas.accept_simulated_whatsapp_delivery('[]'::jsonb)`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });
});

it('persists one delivery for each line and tenant with no duplicate or partial writes', async () => {
  for (const event of [events[0]!, events[2]!]) {
    await migrator.$executeRaw`
      INSERT INTO saas.whatsapp_simulation_gates (tenant_id, integration_id, receive, batches)
      VALUES (${event.tenantId}::uuid, ${event.integrationId}::uuid, true, true)
    `;
  }
  const wrongLine = { ...events[2]!, tenantId: events[0]!.tenantId };
  await expect(ingest([events[0]!, wrongLine])).rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(ingest(events)).resolves.toEqual([{ inserted: 4 }]);
  await expect(ingest(events)).resolves.toEqual([{ inserted: 0 }]);
  await expect(worker.$queryRaw`SELECT payload FROM saas.whatsapp_inbox`).rejects.toMatchObject({
    meta: { code: '42501' },
  });
  await expect(migrator.$queryRaw<{ total: number }[]>`
    SELECT count(*)::int AS total FROM saas.whatsapp_inbox WHERE external_id = 'wamid.same-four-lines'
      AND line_id::text = ANY(string_to_array(${events.map((item) => item.lineId).join(',')}, ','))
  `).resolves.toEqual([{ total: 4 }]);
});

type Window = { id: string; line_id: string; generation: bigint };
type Claim = { batch_id: string; token: string; generation: bigint };

async function enable(items: Message[]) {
  const sample = items[0]!;
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_simulation_gates (tenant_id, integration_id, receive, batches, batch_window_ms)
    VALUES (${sample.tenantId}::uuid, ${sample.integrationId}::uuid, true, true, 3000)
  `;
}
function windows(items: Message[]) {
  return migrator.$queryRaw<Window[]>`
    SELECT id, line_id, generation FROM saas.whatsapp_batches
    WHERE line_id::text = ANY(string_to_array(${items.map((item) => item.lineId).join(',')}, ','))
    ORDER BY generation, line_id
  `;
}
function ready(window: Window) {
  return migrator.$executeRaw`
    UPDATE saas.whatsapp_batches SET available_at = clock_timestamp()
    WHERE id = ${window.id}::uuid
  `;
}
function claim(id: string) {
  return worker.$queryRaw<Claim[]>`
    SELECT * FROM saas.claim_simulated_whatsapp_batch(${id}::uuid, 30)
  `;
}
function renew(candidate: Claim) {
  return worker.$queryRaw<{ ok: boolean }[]>`
    SELECT saas.renew_simulated_whatsapp_batch(${candidate.batch_id}::uuid, ${candidate.token}::uuid, 30) AS ok
  `;
}

it('leases four isolated windows, fences takeover and blocks the successor of a leased generation', async () => {
  const a = await fixture(3);
  const b = await fixture(4);
  await Promise.all([enable(a), enable(b)]);
  const scoped = [...a, ...b];
  await ingest(scoped);
  const first = await windows(scoped);
  expect(first.map((item) => item.generation)).toEqual([1n, 1n, 1n, 1n]);
  await Promise.all(first.map(ready));
  const claims = (await Promise.all(first.map((item) => claim(item.id)))).flat();
  expect(claims).toHaveLength(4);
  expect(new Set(claims.map((item) => item.token)).size).toBe(4);
  const leased = claims[0]!;
  await expect(claim(leased.batch_id)).resolves.toEqual([]);

  const line = scoped.find((item) => item.lineId === first[0]?.line_id)!;
  await ingest([{ ...line, externalId: 'wamid.successor' }]);
  const successor = (await windows([line])).at(-1)!;
  expect(successor.generation).toBe(2n);
  await ready(successor);
  await expect(claim(successor.id)).resolves.toEqual([]);

  await migrator.$executeRaw`
    UPDATE saas.whatsapp_batches SET lease_until = clock_timestamp() - interval '1 second'
    WHERE id = ${leased.batch_id}::uuid
  `;
  await expect(renew(leased)).resolves.toEqual([{ ok: false }]);
  const taken = (await claim(leased.batch_id))[0]!;
  expect(taken.token).not.toBe(leased.token);
  await expect(renew(leased)).resolves.toEqual([{ ok: false }]);
  await expect(renew(taken)).resolves.toEqual([{ ok: true }]);
});

it('caps a drain at 128 signed records and cancels retained generations on line deactivation', async () => {
  const items = await fixture(9);
  await enable(items);
  const line = items[0]!;
  await ingest(
    Array.from({ length: 128 }, (_, index) => ({ ...line, externalId: 'wamid.cap-' + index })),
  );
  await ingest([{ ...line, externalId: 'wamid.next-window' }]);
  const jobs = await windows([line]);
  expect(jobs.map(({ generation }) => generation)).toEqual([1n, 2n]);
  await expect(migrator.$queryRaw`
    SELECT generation, count(*)::int AS count FROM saas.whatsapp_batch_items
    WHERE line_id = ${line.lineId}::uuid GROUP BY generation ORDER BY generation
  `).resolves.toEqual([
    { generation: 1n, count: 128 },
    { generation: 2n, count: 1 },
  ]);
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_lines SET enabled = false WHERE id = ${line.lineId}::uuid
  `;
  await expect(ingest([{ ...line, externalId: 'wamid.disabled' }])).rejects.toMatchObject({
    meta: { code: '42501' },
  });
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_lines SET enabled = true WHERE id = ${line.lineId}::uuid
  `;
  await expect(migrator.$queryRaw`
    SELECT state FROM saas.whatsapp_batches WHERE line_id = ${line.lineId}::uuid
  `).resolves.toEqual([{ state: 'cancelled' }, { state: 'cancelled' }]);
  await expect(migrator.$queryRaw`
    SELECT count(*)::int AS count FROM saas.whatsapp_inbox WHERE line_id = ${line.lineId}::uuid
  `).resolves.toEqual([{ count: 129 }]);
});

function processBatch(candidate: Claim) {
  return worker.$queryRaw<{ result: string }[]>`
    SELECT saas.process_simulated_whatsapp_batch(${candidate.batch_id}::uuid, ${candidate.token}::uuid) AS result
  `;
}

it('persists the conversation, messages, ticket links and realtime versions atomically under the current claim', async () => {
  const items = await fixture(5);
  await enable(items);
  const line = items[0]!;
  const earlier = {
    ...line,
    externalId: 'wamid.earlier',
    occurredAt: '2026-11-15T14:59:00.000Z',
    body: 'first',
  };
  await ingest([{ ...line, body: 'second' }, earlier, earlier]);
  const batches = await windows([line]);
  expect(batches).toHaveLength(1);
  const work = batches[0]!;
  await ready(work);
  const stale = (await claim(work.id))[0]!;
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_batches SET lease_until = clock_timestamp() - interval '1 second'
    WHERE id = ${stale.batch_id}::uuid
  `;
  const current = (await claim(work.id))[0]!;
  await expect(processBatch(stale)).resolves.toEqual([{ result: 'stale' }]);

  const history = () => migrator.$queryRaw<
    {
      body: string;
      conversation_id: string;
      ticket_id: string;
      version: number;
      bot: boolean;
    }[]
  >`
    SELECT m.body, m.conversation_id, tm.ticket_id, c.realtime_version AS version, c.bot_enabled AS bot
    FROM saas.messages m JOIN saas.conversations c ON (c.tenant_id, c.line_id, c.id) = (m.tenant_id, m.line_id, m.conversation_id)
    JOIN saas.ticket_messages tm ON (tm.tenant_id, tm.line_id, tm.conversation_id, tm.message_id) =
      (m.tenant_id, m.line_id, m.conversation_id, m.id)
    WHERE m.line_id = ${line.lineId}::uuid ORDER BY m.created_at, m.id
  `;
  await expect(history()).resolves.toEqual([]);
  await expect(processBatch(current)).resolves.toEqual([{ result: 'completed' }]);
  await expect(processBatch(current)).resolves.toEqual([{ result: 'stale' }]);
  const messages = await history();
  expect(messages.map((item) => [item.body, item.version, item.bot])).toEqual([
    ['first', 2, false],
    ['second', 2, false],
  ]);
  expect(new Set(messages.map((item) => item.conversation_id)).size).toBe(1);
  expect(new Set(messages.map((item) => item.ticket_id)).size).toBe(1);
  await expect(migrator.$queryRaw`
    SELECT version FROM saas.whatsapp_realtime_events WHERE line_id = ${line.lineId}::uuid ORDER BY version
  `).resolves.toEqual([{ version: 1 }, { version: 2 }]);
});

it('queues human text idempotently and never retries an ambiguous simulated dispatch', async () => {
  const items = await fixture(6);
  await enable(items);
  const line = items[0]!;
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_simulation_gates SET send = true
    WHERE (tenant_id, integration_id) = (${line.tenantId}::uuid, ${line.integrationId}::uuid)
  `;
  await ingest([{ ...line, occurredAt: new Date().toISOString() }]);
  const batch = (await windows([line]))[0]!;
  await ready(batch);
  await processBatch((await claim(batch.id))[0]!);
  const conversationId = firstId(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT id FROM saas.conversations WHERE line_id = ${line.lineId}::uuid
  `,
  );
  const [actor] = await migrator.$queryRaw<
    { userId: string; membershipId: string; sessionId: string }[]
  >`
    WITH member AS (SELECT id, user_id FROM saas.tenant_memberships WHERE tenant_id = ${line.tenantId}::uuid),
    session AS (
      INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
      SELECT user_id, decode(replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''), 'hex'),
        1, now() + interval '1 day' FROM member RETURNING id, user_id
    )
    SELECT session.user_id AS "userId", session.id AS "sessionId", member.id AS "membershipId"
    FROM member JOIN session USING (user_id)
  `;
  if (!actor) throw new Error('Missing dispatch actor');
  await migrator.$executeRaw`
    INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
    VALUES (${line.tenantId}::uuid, ${line.lineId}::uuid, ${actor.membershipId}::uuid)
  `;
  const queue = (body = 'hello from support', id = line.lineId, key = 'fixture-key') =>
    runInTenant(
      runtime,
      actor,
      line.tenantId,
      randomUUID(),
      undefined,
      (tx) => tx.$queryRaw<{ id: string }[]>`
      SELECT saas.queue_simulated_whatsapp_text(${line.tenantId}::uuid, ${id}::uuid,
        ${conversationId}::uuid, ${key}, ${body}) AS id
    `,
    );
  const jobId = firstId(await queue());
  await expect(queue()).resolves.toEqual([{ id: jobId }]);
  await expect(queue('different request')).rejects.toMatchObject({ meta: { code: '23514' } });
  await expect(queue('hello from support', items[1]!.lineId)).rejects.toMatchObject({
    meta: { code: '42501' },
  });

  const claimSend = (id = jobId) => worker.$queryRaw<{ token: string }[]>`
    SELECT token FROM saas.claim_simulated_whatsapp_send(${id}::uuid)
  `;
  const token = (await claimSend())[0]!.token;
  await expect(worker.$queryRaw`
    SELECT phone_number_id, normalized_phone, body FROM saas.begin_simulated_whatsapp_send(${jobId}::uuid, ${token}::uuid)
  `).resolves.toEqual([
    { phone_number_id: line.phoneNumberId, normalized_phone: phone, body: 'hello from support' },
  ]);
  const finish = (id: string, fence: string, outcome: string) => worker.$queryRaw`
    SELECT saas.finish_simulated_whatsapp_send(${id}::uuid, ${fence}::uuid, ${outcome}, NULL) AS state
  `;
  await expect(finish(jobId, token, 'retryable')).resolves.toEqual([{ state: 'retryable' }]);
  await expect(claimSend()).resolves.toEqual([]);
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_sends SET available_at = clock_timestamp() WHERE id = ${jobId}::uuid
  `;
  const retry = (await claimSend())[0]!.token;
  await worker.$queryRaw`SELECT * FROM saas.begin_simulated_whatsapp_send(${jobId}::uuid, ${retry}::uuid)`;
  await expect(finish(jobId, token, 'rejected')).resolves.toEqual([{ state: 'stale' }]);
  await expect(finish(jobId, retry, 'unknown')).resolves.toEqual([{ state: 'unknown' }]);
  await expect(claimSend()).resolves.toEqual([]);

  const rejected = firstId(await queue('reject this fixture', line.lineId, 'rejected'));
  const rejectedToken = (await claimSend(rejected))[0]!.token;
  await worker.$queryRaw`SELECT * FROM saas.begin_simulated_whatsapp_send(${rejected}::uuid, ${rejectedToken}::uuid)`;
  await expect(finish(rejected, rejectedToken, 'rejected')).resolves.toEqual([
    { state: 'rejected' },
  ]);
  await expect(claimSend(rejected)).resolves.toEqual([]);

  const timedOut = firstId(await queue('no provider response', line.lineId, 'timeout'));
  let acceptLate!: (result: SimulatedSendOutcome) => void;
  const providerResult = new Promise<SimulatedSendOutcome>((resolve) => {
    acceptLate = resolve;
  });
  const send = jest.fn(() => providerResult);
  const runner = createSimulatedWhatsAppSendRunner(worker, { mode: 'simulation', send });
  await expect(runner.tick(timedOut)).resolves.toBe('unknown');
  acceptLate({ kind: 'accepted', externalId: 'sim-late-timeout' });
  await expect(runner.tick(timedOut)).resolves.toBe('idle');
  expect(send).toHaveBeenCalledTimes(1);
  await expect(migrator.$queryRaw`
    SELECT w.state, w.attempts, w.lease_token, w.lease_until, m.external_message_id
    FROM saas.whatsapp_sends w JOIN saas.messages m ON (m.tenant_id, m.line_id, m.conversation_id, m.id) =
      (w.tenant_id, w.line_id, w.conversation_id, w.message_id)
    WHERE w.id = ${timedOut}::uuid
  `).resolves.toEqual([
    {
      state: 'unknown',
      attempts: 1,
      lease_token: null,
      lease_until: null,
      external_message_id: null,
    },
  ]);

  const cancelled = firstId(await queue('cancel on logout', line.lineId, 'cancelled'));
  const cancelledToken = (await claimSend(cancelled))[0]!.token;
  await migrator.$executeRaw`
    UPDATE saas.refresh_sessions SET revoked_at = now() WHERE id = ${actor.sessionId}::uuid
  `;
  await expect(worker.$queryRaw`
    SELECT * FROM saas.begin_simulated_whatsapp_send(${cancelled}::uuid, ${cancelledToken}::uuid)
  `).resolves.toEqual([]);
  await expect(claimSend(cancelled)).resolves.toEqual([]);

  // A distinct session makes the new refusal depend on role revocation.
  const activeSession = firstId(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
    SELECT id, decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'),
      authz_version, now() + interval '1 day' FROM saas.users WHERE id = ${actor.userId}::uuid
    RETURNING id
  `,
  );
  // The owner invariant must be satisfied independently of the contested actor.
  await migrator.$executeRaw`
    WITH person AS (
      INSERT INTO saas.users (email, password_hash)
      VALUES (${'backup-owner-' + randomUUID() + '@example.test'}, 'simulation-no-login') RETURNING id
    ), member AS (
      INSERT INTO saas.tenant_memberships (tenant_id, user_id)
      SELECT ${line.tenantId}::uuid, id FROM person RETURNING tenant_id, id
    )
    INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
    SELECT m.tenant_id, m.id, r.id FROM member m JOIN saas.roles r
      ON r.tenant_id = m.tenant_id AND r.slug = 'owner'
  `;
  const revokedKey = 'concurrent-role-revocation';
  let pendingQueue: Promise<string> | undefined;
  await migrator.$transaction(async (revoker) => {
    const [locker] = await revoker.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    if (!locker) throw new Error('Missing role revocation connection');
    expect(
      await revoker.$executeRaw`
      DELETE FROM saas.tenant_member_roles WHERE tenant_id = ${line.tenantId}::uuid
        AND membership_id = ${actor.membershipId}::uuid
    `,
    ).toBeGreaterThan(0);
    let recordPid: (pid: number) => void = () => undefined;
    const writerPid = new Promise<number>((resolve) => {
      recordPid = resolve;
    });
    pendingQueue = runInTenant(
      runtime,
      { userId: actor.userId, sessionId: activeSession },
      line.tenantId,
      randomUUID(),
      undefined,
      async (tx) => {
        const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        if (!row) throw new Error('Missing queue connection');
        recordPid(row.pid);
        await tx.$queryRaw`
          SELECT saas.queue_simulated_whatsapp_text(${line.tenantId}::uuid, ${line.lineId}::uuid,
            ${conversationId}::uuid, ${revokedKey}, 'must not be queued')
        `;
        return 'committed';
      },
    ).catch((error: { meta?: { code?: string } }) => error.meta?.code ?? 'failed');
    const pid = await Promise.race([writerPid, pendingQueue]);
    expect(typeof pid).toBe('number');
    let blocked = false;
    for (let attempt = 0; attempt < 40 && !blocked; attempt++) {
      const [row] = await revoker.$queryRaw<{ blocked: boolean }[]>`
        SELECT ${locker.pid}::int = ANY(pg_blocking_pids(${pid}::int)) AS blocked
      `;
      blocked = row?.blocked === true;
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(blocked).toBe(true);
  });
  await expect(pendingQueue).resolves.toBe('42501');
  await expect(migrator.$queryRaw`
    SELECT count(*)::int AS sends FROM saas.whatsapp_sends
    WHERE line_id = ${line.lineId}::uuid AND request_key = ${revokedKey}
  `).resolves.toEqual([{ sends: 0 }]);
}, 15_000);

it('orders assignee role revocation ahead of a concurrent assignment and preserves history after prior assignments', async () => {
  const items = await fixture(7);
  await enable(items);
  const line = items[0]!;
  await ingest([line]);
  const batch = (await windows([line]))[0]!;
  await ready(batch);
  await processBatch((await claim(batch.id))[0]!);
  const conversation = firstId(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT id FROM saas.conversations WHERE line_id = ${line.lineId}::uuid
  `,
  );
  const [assignee] = await migrator.$queryRaw<{ member: string; role: string }[]>`
    WITH person AS (
      INSERT INTO saas.users (email, password_hash)
      VALUES (${'assign-' + randomUUID() + '@example.test'}, 'simulation-no-login') RETURNING id
    ), member AS (
      INSERT INTO saas.tenant_memberships (tenant_id, user_id)
      SELECT ${line.tenantId}::uuid, id FROM person RETURNING tenant_id,id
    ), role AS (
      INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
      SELECT m.tenant_id, m.id, r.id FROM member m JOIN saas.roles r ON r.tenant_id = m.tenant_id AND r.slug = 'admin'
      RETURNING membership_id, role_id
    ), line_grant AS (
      INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
      SELECT tenant_id, ${line.lineId}::uuid, id FROM member
    )
    SELECT membership_id AS member, role_id AS role FROM role
  `;
  if (!assignee) throw new Error('Missing assignee');
  const runAssignment = () => migrator.$executeRaw`
    INSERT INTO saas.conversation_assignments (tenant_id, line_id, conversation_id, membership_id)
    VALUES (${line.tenantId}::uuid, ${line.lineId}::uuid, ${conversation}::uuid, ${assignee.member}::uuid)
  `;
  await runAssignment();
  await migrator.$executeRaw`
    UPDATE saas.conversation_assignments SET ended_at = clock_timestamp()
    WHERE line_id = ${line.lineId}::uuid AND ended_at IS NULL
  `;

  let result: Promise<string> | undefined;
  await migrator.$transaction(async (revoker) => {
    const [locker] = await revoker.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    if (!locker) throw new Error('Missing lock owner');
    await revoker.$executeRaw`
      DELETE FROM saas.tenant_member_roles WHERE (tenant_id, membership_id, role_id) =
        (${line.tenantId}::uuid, ${assignee.member}::uuid, ${assignee.role}::uuid)
    `;
    let getWorkerPid: (pid: number) => void = () => undefined;
    const waitingPid = new Promise<number>((resolve) => {
      getWorkerPid = resolve;
    });
    result = migrator
      .$transaction(async (writer) => {
        const [connection] = await writer.$queryRaw<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid`;
        if (!connection) throw new Error('Missing assignment connection');
        getWorkerPid(connection.pid);
        await writer.$executeRaw`
        INSERT INTO saas.conversation_assignments (tenant_id, line_id, conversation_id, membership_id)
        VALUES (${line.tenantId}::uuid, ${line.lineId}::uuid, ${conversation}::uuid, ${assignee.member}::uuid)
      `;
        return 'committed';
      })
      .catch((error: { meta?: { code?: string } }) => error.meta?.code ?? 'failed');
    const pid = await waitingPid;
    let blocked = false;
    for (let i = 0; i < 30 && !blocked; i++) {
      const [row] = await revoker.$queryRaw<{ blocked: boolean }[]>`
        SELECT ${locker.pid}::int = ANY(pg_blocking_pids(${pid}::int)) AS blocked
      `;
      blocked = row?.blocked === true;
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    // A role observed from the old MVCC snapshot must not authorize an insert.
    expect(blocked).toBe(true);
  });
  await expect(result).resolves.toBe('23514');
  await expect(migrator.$queryRaw`
    SELECT count(*)::int AS historical, count(*) FILTER (WHERE ended_at IS NULL)::int AS active
    FROM saas.conversation_assignments WHERE line_id = ${line.lineId}::uuid
  `).resolves.toEqual([{ historical: 1, active: 0 }]);
});

it('recovers a signed multi-line delivery, dispatch and receipt by polling after loss of the Pub/Sub topic', async () => {
  const items = await fixture(8);
  const line = items[0]!;
  const [owner] = await migrator.$queryRaw<{ id: string; email: string }[]>`
    SELECT m.id, u.email FROM saas.tenant_memberships m JOIN saas.users u ON u.id = m.user_id
    WHERE m.tenant_id = ${line.tenantId}::uuid
  `;
  if (!owner) throw new Error('Missing fixture owner');
  await enable(items);
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_simulation_gates SET send = true, realtime = true, assignments = true
    WHERE (tenant_id, integration_id) = (${line.tenantId}::uuid, ${line.integrationId}::uuid)
  `;
  for (const item of items) {
    await migrator.$executeRaw`
      INSERT INTO saas.communication_line_memberships (tenant_id,line_id,membership_id)
      VALUES (${line.tenantId}::uuid,${item.lineId}::uuid,${owner.id}::uuid)
    `;
  }
  const relay = await createEmulatedWhatsAppWakeups('e2e-' + randomUUID());
  const publishFailure = jest.fn();
  const meter = createPilotTelemetry();
  let relayClosed = false;
  const sent: SimulatedWhatsAppSend[] = [];
  const signing = 'simulation-only-e2e-signature';
  const authority = {
    tenantId: line.tenantId,
    integrationId: line.integrationId,
    metaAppId: line.metaAppId,
    callbackId: 'sim-e2e',
    tenantStatus: 'active',
    integrationStatus: 'active',
    appSecret: signing,
  };
  const profile = await createSimulatedWhatsAppProfile({
    runtime,
    worker,
    telemetry: meter,
    jwtSecret: 'local-e2e-simulation-token-signing-key',
    webOrigin: 'http://127.0.0.1:3000',
    wakeups: {
      async publish() {
        try {
          await relay.wakeups.publish();
        } catch (error) {
          publishFailure();
          throw error;
        }
      },
      listen: (run) => relay.wakeups.listen(run),
    },
    provider: {
      mode: 'simulation',
      async send(job) {
        sent.push(job);
        return { kind: 'accepted', externalId: 'sim-e2e-' + job.jobId };
      },
    },
    directory: {
      findAuthorities: (id) => (id === authority.callbackId ? [authority] : []),
      findWabas: () => [
        { ...authority, wabaId: line.wabaId, metaWabaId: line.metaWabaId, status: 'active' },
      ],
      findLines: ({ phoneNumberId }) =>
        items
          .filter((item) => item.phoneNumberId === phoneNumberId)
          .map((item) => ({ ...item, status: 'active' })),
    },
  });
  const server = profile.server.listen(0, '127.0.0.1');
  const http = request(server);
  const workerFailures: unknown[] = [];
  let stopWorkers: (() => Promise<void>) | undefined;
  const timestamp = () => String(Math.trunc(Date.now() / 1000));
  const signed = (changes: object[]) => {
    const raw = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ id: line.metaWabaId, changes }],
    });
    const signature = 'sha256=' + createHmac('sha256', signing).update(raw).digest('hex');
    return http
      .post('/api/saas/simulation/webhooks/whatsapp/sim-e2e')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signature)
      .send(raw);
  };
  const payload = (item: Message, events: object) => ({
    field: 'messages',
    value: {
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: item.phoneNumberId },
      ...events,
    },
  });
  async function until<T>(read: () => Promise<T | undefined>) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const found = await read();
      if (found !== undefined) return found;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('Simulation did not reach the expected durable state');
  }

  try {
    const onWake = jest.fn();
    const stopListening = relay.wakeups.listen(onWake);
    await relay.wakeups.publish();
    await until(async () => (onWake.mock.calls.length ? true : undefined));
    stopListening();
    await relay.close();
    relayClosed = true;
    await signed(
      items.map((item) =>
        payload(item, {
          messages: [
            {
              id: 'wamid.sim-e2e',
              from: item.phone,
              timestamp: timestamp(),
              type: 'text',
              text: { body: item.lineId },
            },
          ],
        }),
      ),
    ).expect(204);
    await until(async () => (publishFailure.mock.calls.length ? true : undefined));
    await expect(migrator.$queryRaw`
      SELECT count(*)::int AS accepted FROM saas.whatsapp_inbox WHERE external_id = 'wamid.sim-e2e'
        AND tenant_id = ${line.tenantId}::uuid
    `).resolves.toEqual([{ accepted: 2 }]);
    stopWorkers = profile.startWorkers(() => workerFailures.push('work failed'));
    const conversation = await until(async () => {
      const rows = await migrator.$queryRaw<{ id: string; line_id: string }[]>`
        SELECT id,line_id FROM saas.conversations WHERE tenant_id = ${line.tenantId}::uuid
      `;
      const selected = rows.find((row) => row.line_id === line.lineId);
      return rows.length === 2 ? selected?.id : undefined;
    });
    const login = await http
      .post('/api/saas/auth/login')
      .send({ email: owner.email, password: 'phase04-fixture-only' })
      .expect(200);
    const headers = {
      'X-Tenant-Id': line.tenantId,
      Authorization: 'Bearer ' + String(login.body.accessToken),
    };
    const path = '/api/saas/communications/lines/' + line.lineId + '/conversations/' + conversation;
    await http
      .get(path + '/simulation')
      .set(headers)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({ mode: 'simulation', send: true, assign: true }),
      );
    const assignment = await http
      .put(path + '/simulation/assignment')
      .set(headers)
      .send({ membershipId: owner.id })
      .expect(200);
    await http
      .put(path + '/simulation/assignment')
      .set(headers)
      .send({ membershipId: owner.id })
      .expect(200, { id: assignment.body.id });
    await http
      .post(path + '/simulation/read')
      .set(headers)
      .expect(204);
    await http
      .get(path)
      .set(headers)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ attendanceMode: 'human', unreadCount: '0' });
      });
    const queued = await http
      .post(path + '/simulation/messages')
      .set(headers)
      .set('Idempotency-Key', 'e2e-request')
      .send({ body: 'Respuesta de simulación' })
      .expect(202);
    expect(queued.body.mode).toBe('simulation');
    const job = await until(async () => sent.find((item) => item.jobId === queued.body.id));
    expect(job.lineId).toBe(line.lineId);
    expect(job.phoneNumberId).toBe(line.phoneNumberId);
    const providerId = 'sim-e2e-' + job.jobId;
    await signed([
      payload(line, {
        statuses: [
          {
            id: providerId,
            recipient_id: line.phone,
            timestamp: timestamp(),
            status: 'read',
            event_id: 'sim-e2e-read',
          },
        ],
      }),
    ]).expect(204);

    const history = await until(async () => {
      const response = await http
        .get(path + '/messages')
        .set(headers)
        .expect(200);
      const outbound = (
        response.body.items as { direction: string; statuses: { status: string }[] }[]
      ).find((message) => message.direction === 'outbound');
      return outbound?.statuses.some(({ status }) => status === 'read') ? response.body : undefined;
    });
    expect(history.items).toHaveLength(2);
    expect(sent.filter((item) => item.jobId === job.jobId)).toHaveLength(1);
    expect(workerFailures).toEqual([]);
    const metrics = meter.snapshot();
    expect(metrics.admission).toEqual({ committed: 2 });
    expect(metrics.stages['dispatch:accepted']).toBeGreaterThanOrEqual(1);
    expect(metrics.stages['receipts:applied']).toBeGreaterThanOrEqual(1);
    expect(metrics.progressFromPoll.batches).toBeGreaterThanOrEqual(2);
    expect(metrics.progressFromPoll.receipts).toBeGreaterThanOrEqual(1);
  } finally {
    await stopWorkers?.();
    await profile.io.close();
    if (!relayClosed) await relay.close();
  }
}, 25_000);
