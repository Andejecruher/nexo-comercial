import { PrismaClient } from '@prisma/client';
import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { runInTenant } from '../../saas/context';
import { createSimulatedWhatsAppBatchRunner } from '../../saas/whatsapp-events/batches';
import { createSimulatedWhatsAppProfile } from '../../saas/whatsapp-events/simulation';
import type { InboundEvent } from '../../saas/whatsapp-events/ingress';
import {
  createSimulatedWhatsAppSendRunner,
  queueSimulatedWhatsAppText,
  type SimulatedSendOutcome,
} from '../../saas/whatsapp-events/send';
import { createSimulatedWhatsAppWorkerQuery } from '../../saas/whatsapp-events/worker-db';

function disposable(setting: string, role: string, oneConnection = false) {
  const url = new URL(process.env[setting] ?? 'invalid-disposable-url');
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/nexo_phase01_saas_test' ||
    url.username !== role
  ) {
    throw new Error('Expected disposable SaaS database and role');
  }
  if (oneConnection) {
    url.searchParams.set('connection_limit', '1');
    url.searchParams.set('pool_timeout', '0');
  }
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

const migrator = disposable('SAAS_TEST_MIGRATOR_DATABASE_URL', 'nexo_migrator');
const runtime = disposable('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime');
const worker = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker');
const single = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker', true);
const workerClients = [worker, single];
type Message = Extract<InboundEvent, { kind: 'message' }>;
type Actor = { userId: string; membershipId: string; sessionId: string };
type Claim = { token: string };

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function only<T>(rows: T[]) {
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function seed() {
  const code = String(randomInt(100_000_000, 999_999_999));
  const { id: userId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.users (email, password_hash) VALUES (${'wa-recovery-' + randomUUID() + '@example.test'}, 'fixture-only')
    RETURNING id
  `,
  );
  const { id: tenantId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT saas.provision_tenant((SELECT user_id FROM saas.platform_admins WHERE active LIMIT 1),
      ${'wa-recovery-' + code}, 'Dispatch recovery fixture', ${userId}::uuid, 'pro', gen_random_uuid()) AS id
  `,
  );
  const metaAppId = code + '1';
  const metaWabaId = code + '2';
  const phoneNumberId = code + '3';
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('app', ${metaAppId}, ${tenantId}::uuid, NULL, NULL),
      ('waba', ${metaWabaId}, ${tenantId}::uuid, 'app', ${metaAppId}),
      ('phone', ${phoneNumberId}, ${tenantId}::uuid, 'waba', ${metaWabaId})
  `;
  const { id: integrationId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
    VALUES (${tenantId}::uuid, ${metaAppId}, 'Simulation fixture') RETURNING id
  `,
  );
  const { id: wabaId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, ${metaAppId}, ${metaWabaId}) RETURNING id
  `,
  );
  const { id: lineId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
    VALUES (${tenantId}::uuid, ${wabaId}::uuid, ${metaWabaId}, ${phoneNumberId}, 'Fixture line')
    RETURNING id
  `,
  );
  const actor = only(
    await migrator.$queryRaw<Actor[]>`
    WITH session AS (
      INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
      SELECT id, saas.digest(gen_random_uuid()::text, 'sha256'), authz_version, now() + interval '1 day'
      FROM saas.users WHERE id = ${userId}::uuid RETURNING id, user_id
    )
    SELECT session.user_id AS "userId", m.id AS "membershipId", session.id AS "sessionId"
    FROM session JOIN saas.tenant_memberships m ON (m.tenant_id, m.user_id) = (${tenantId}::uuid, session.user_id)
  `,
  );
  await migrator.$executeRaw`
    INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
    VALUES (${tenantId}::uuid, ${lineId}::uuid, ${actor.membershipId}::uuid)
  `;
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_simulation_gates (tenant_id, integration_id, receive, batches, send)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, true, true, true)
  `;
  const event: Message = {
    kind: 'message',
    tenantId,
    lineId,
    integrationId,
    metaAppId,
    wabaId,
    metaWabaId,
    phoneNumberId,
    phone: '529622224466',
    externalId: 'fixture-inbound',
    occurredAt: new Date().toISOString(),
    messageType: 'text',
    body: 'fixture',
  };
  await worker.$queryRaw`SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify([event])}::jsonb)`;
  const { id: batchId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    UPDATE saas.whatsapp_batches SET available_at = clock_timestamp()
    WHERE line_id = ${lineId}::uuid RETURNING id
  `,
  );
  return { actor, tenantId, integrationId, lineId, batchId };
}

async function fixture() {
  const { actor, tenantId, integrationId, lineId, batchId } = await seed();
  expect(await createSimulatedWhatsAppBatchRunner(worker).tick(batchId)).toBe('completed');
  const { id: conversation } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT id FROM saas.conversations WHERE line_id = ${lineId}::uuid
  `,
  );
  const queue = async (key = 'dispatch-recovery') =>
    (
      await runInTenant(runtime, actor, tenantId, randomUUID(), undefined, (tx, scope) =>
        queueSimulatedWhatsAppText(tx, scope, lineId, conversation, key, { body: 'fixture reply' }),
      )
    ).id;
  const thread = (line = lineId, selectedConversation = conversation) =>
    runInTenant(
      runtime,
      actor,
      tenantId,
      randomUUID(),
      undefined,
      (tx) => tx.$queryRaw`
      SELECT saas.simulated_whatsapp_thread(${tenantId}::uuid, ${line}::uuid, ${selectedConversation}::uuid) AS thread
    `,
    );
  return { actor, tenantId, integrationId, lineId, conversation, queue, thread };
}

function state(id: string) {
  return migrator.$queryRaw`
    SELECT s.state, s.attempts, s.lease_token, s.lease_until, m.external_message_id,
      (SELECT count(*)::int FROM saas.message_statuses AS ms
        WHERE (ms.tenant_id, ms.line_id, ms.conversation_id, ms.message_id) =
          (s.tenant_id, s.line_id, s.conversation_id, s.message_id)) AS statuses
    FROM saas.whatsapp_sends s JOIN saas.messages m ON (m.tenant_id, m.line_id, m.conversation_id, m.id) = (s.tenant_id, s.line_id, s.conversation_id, s.message_id)
    WHERE s.id = ${id}::uuid
  `;
}

function expire(id: string) {
  return migrator.$executeRaw`
    UPDATE saas.whatsapp_sends SET lease_until = clock_timestamp() - interval '1 second' WHERE id = ${id}::uuid
  `;
}

function claim(id: string) {
  return worker.$queryRaw<Claim[]>`
    SELECT token FROM saas.claim_simulated_whatsapp_send(${id}::uuid)
  `;
}

function finish(id: string, token: string) {
  return worker.$queryRaw`
    SELECT saas.finish_simulated_whatsapp_send(${id}::uuid, ${token}::uuid, 'accepted', 'sim-late') AS state
  `;
}

function begin(id: string, token: string) {
  return worker.$queryRaw`
    SELECT * FROM saas.begin_simulated_whatsapp_send(${id}::uuid, ${token}::uuid)
  `;
}

function watch<T>(promise: Promise<T>) {
  return promise.then(
    (result) => ({ result }),
    (error: unknown) => ({ error }),
  );
}

async function before<T>(result: Promise<T>, limit = 2_200): Promise<T> {
  const controller = new AbortController();
  try {
    return await Promise.race([
      result,
      delay(limit, undefined, { signal: controller.signal }).then(() => {
        throw new Error('Worker did not settle while the blocker was still held');
      }),
    ]);
  } finally {
    controller.abort();
  }
}

function idleState(value: string, attempts = 1) {
  return [
    {
      state: value,
      attempts,
      lease_token: null,
      lease_until: null,
      external_message_id: null,
      statuses: 0,
    },
  ];
}

beforeAll(async () => {
  for (const [client, role] of [
    [migrator, 'nexo_migrator'],
    [runtime, 'nexo_runtime'],
    ...workerClients.map((db) => [db, 'nexo_worker'] as const),
  ] as const) {
    expect(
      await client.$queryRaw`
      SELECT current_setting('cluster_name') AS cluster, current_user AS role
    `,
    ).toEqual([{ cluster: expect.stringMatching(/^nexo-phase01-/), role }]);
  }
});
afterAll(async () => {
  await Promise.all([migrator, runtime, ...workerClients].map((db) => db.$disconnect()));
});

it('cancels the blocked finalization in PostgreSQL, rolls back delivery, and reaps without another provider call', async () => {
  const { conversation, queue, thread } = await fixture();
  const independent = await seed();
  const id = await queue();
  const providerStarted = defer<void>();
  const providerResponse = defer<SimulatedSendOutcome>();
  const send = jest.fn(() => {
    providerStarted.resolve();
    return providerResponse.promise;
  });
  const runner = createSimulatedWhatsAppSendRunner(worker, { mode: 'simulation', send });
  const pending = watch(runner.tick(id));
  await before(providerStarted.promise);

  // The finish writes delivery data first, then blocks on the conversation row when
  // recording its invalidation. A PostgreSQL error must roll back the whole statement.
  const release = defer<void>();
  const locked = defer<number>();
  const blocker = watch(
    migrator.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM saas.conversations WHERE id = ${conversation}::uuid FOR UPDATE`;
        locked.resolve(
          only(await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`).pid,
        );
        await release.promise;
      },
      { timeout: 7_000 },
    ),
  );
  try {
    const pid = await before(locked.promise);
    providerResponse.resolve({ kind: 'accepted', externalId: 'sim-accepted-before-db-lock' });
    const reachedLock = async () => {
      for (let attempt = 0; attempt < 20; attempt++) {
        const [probe] = await migrator.$queryRaw<{ waiting: boolean }[]>`
          SELECT EXISTS (SELECT FROM pg_stat_activity AS a WHERE ${pid}::int = ANY(pg_blocking_pids(a.pid))) AS waiting
        `;
        if (probe?.waiting) return true;
        await delay(15);
      }
      return false;
    };
    expect(await reachedLock()).toBe(true);
    expect(await before(pending)).toMatchObject({ error: { meta: { code: '55P03' } } });
    await expect(state(id)).resolves.toEqual([
      {
        ...idleState('sending')[0],
        lease_token: expect.any(String),
        lease_until: expect.any(Date),
      },
    ]);
    await expect(
      createSimulatedWhatsAppBatchRunner(worker).tick(independent.batchId),
    ).resolves.toBe('completed');
  } finally {
    release.resolve();
    providerResponse.resolve({ kind: 'unknown' });
    await Promise.all([pending, blocker]);
  }

  const { lease_token: lostToken } = only(
    await migrator.$queryRaw<{ lease_token: string }[]>`
    SELECT lease_token FROM saas.whatsapp_sends WHERE id = ${id}::uuid
  `,
  );
  await expire(id);
  await expect(runner.tick(id)).resolves.toBe('idle');
  await expect(finish(id, lostToken)).resolves.toEqual([{ state: 'stale' }]);
  await expect(state(id)).resolves.toEqual(idleState('unknown'));
  await expect(thread()).resolves.toEqual([
    { thread: expect.objectContaining({ sends: [expect.objectContaining({ state: 'unknown' })] }) },
  ]);
  await expect(thread(independent.lineId)).rejects.toMatchObject({ meta: { code: 'P0002' } });
  expect(send).toHaveBeenCalledTimes(1);
});

it('bounds acquisition on a saturated worker pool and does not execute the timed-out request after release', async () => {
  const { queue } = await fixture();
  const id = await queue();
  const release = defer<void>();
  const held = defer<void>();
  const holder = watch(
    single.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1`;
        held.resolve();
        await release.promise;
      },
      { timeout: 7_000 },
    ),
  );
  await before(held.promise);
  const send = jest.fn(
    async (): Promise<SimulatedSendOutcome> => ({
      kind: 'accepted',
      externalId: 'sim-after-pool-recovery',
    }),
  );
  const runner = createSimulatedWhatsAppSendRunner(single, { mode: 'simulation', send });
  const requesting = watch(runner.tick(id));
  try {
    expect(await before(requesting)).toMatchObject({ error: { code: 'P2028' } });
    await expect(state(id)).resolves.toEqual(idleState('queued', 0));
    expect(send).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await Promise.all([holder, requesting]);
  }
  await expect(runner.tick(id)).resolves.toBe('accepted');
  await expect(runner.tick(id)).resolves.toBe('idle');
  expect(send).toHaveBeenCalledTimes(1);
});

it('reclaims a worker interrupted before dispatch and fences its old begin and finish', async () => {
  const id = await (await fixture()).queue();
  const lost = only(await claim(id)).token;
  await expire(id);
  const current = only(await claim(id)).token;
  expect(current).not.toBe(lost);
  await expect(begin(id, lost)).resolves.toEqual([]);
  expect(await begin(id, current)).toHaveLength(1);
  await expect(finish(id, lost)).resolves.toEqual([{ state: 'stale' }]);
  await expect(finish(id, current)).resolves.toEqual([{ state: 'accepted' }]);
  await expect(claim(id)).resolves.toEqual([]);
});

it('distinguishes confirmed rejection from retry exhaustion, including expiration of a final pre-dispatch lease', async () => {
  const { queue, thread } = await fixture();
  const rejectedId = await queue('rejected');
  const exhaustedId = await queue('exhausted');
  const interruptedId = await queue('interrupted');
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_sends SET attempts = 4 WHERE id IN (${exhaustedId}::uuid, ${interruptedId}::uuid)
  `;
  const provider = jest.fn(
    async ({ jobId }: { jobId: string }): Promise<SimulatedSendOutcome> => ({
      kind: jobId === rejectedId ? 'rejected' : 'retryable',
    }),
  );
  const runner = createSimulatedWhatsAppSendRunner(worker, { mode: 'simulation', send: provider });
  await expect(runner.tick(rejectedId)).resolves.toBe('rejected');
  await expect(runner.tick(exhaustedId)).resolves.toBe('retry_exhausted');
  const { token } = only(await claim(interruptedId));
  await expire(interruptedId);
  await expect(runner.tick(interruptedId)).resolves.toBe('idle');
  await expect(begin(interruptedId, token)).resolves.toEqual([]);
  await expect(finish(interruptedId, token)).resolves.toEqual([{ state: 'stale' }]);
  for (const id of [rejectedId, exhaustedId, interruptedId]) {
    await expect(runner.tick(id)).resolves.toBe('idle');
  }
  await expect(state(rejectedId)).resolves.toEqual(idleState('rejected'));
  await expect(state(exhaustedId)).resolves.toEqual(idleState('retry_exhausted', 5));
  await expect(state(interruptedId)).resolves.toEqual(idleState('retry_exhausted', 5));
  expect(provider).toHaveBeenCalledTimes(2);
  await expect(thread()).resolves.toEqual([
    {
      thread: expect.objectContaining({
        sends: [
          expect.objectContaining({ state: 'retry_exhausted' }),
          expect.objectContaining({ state: 'retry_exhausted' }),
          expect.objectContaining({ state: 'rejected' }),
        ],
      }),
    },
  ]);
});

it('does not resend when the finish committed but its acknowledgement is lost to the caller', async () => {
  const id = await (await fixture()).queue();
  const lost = new Error('Fixture dropped finish acknowledgement after commit');
  let transactions = 0;
  const client = new Proxy(worker, {
    get(target, key, receiver) {
      if (key !== '$transaction') return Reflect.get(target, key, receiver);
      return async (...args: unknown[]) => {
        const isFinish = ++transactions === 3; // Claim, begin, and finish have separate commits.
        const result: unknown = await Reflect.apply(target.$transaction.bind(target), target, args);
        if (isFinish) throw lost;
        return result;
      };
    },
  });
  const send = jest.fn(
    async (): Promise<SimulatedSendOutcome> => ({
      kind: 'accepted',
      externalId: 'sim-loss-after-commit',
    }),
  );
  const interrupted = createSimulatedWhatsAppSendRunner(client, { mode: 'simulation', send });
  await expect(interrupted.tick(id)).rejects.toBe(lost);
  const recovered = createSimulatedWhatsAppSendRunner(worker, { mode: 'simulation', send });
  await expect(recovered.tick(id)).resolves.toBe('idle');
  await expect(state(id)).resolves.toEqual([
    {
      ...idleState('accepted')[0],
      external_message_id: 'sim-loss-after-commit',
      statuses: 1,
    },
  ]);
  expect(send).toHaveBeenCalledTimes(1);
});

it('does not use an acceptance returned after a sending lease expires and another worker reaps it', async () => {
  const id = await (await fixture()).queue();
  const providerStarted = defer<void>();
  const providerResponse = defer<SimulatedSendOutcome>();
  const send = jest.fn(() => {
    providerStarted.resolve();
    return providerResponse.promise;
  });
  const first = createSimulatedWhatsAppSendRunner(worker, { mode: 'simulation', send });
  const second = createSimulatedWhatsAppSendRunner(single, { mode: 'simulation', send });
  const pending = watch(first.tick(id));
  try {
    await before(providerStarted.promise);
    await expire(id);
    await expect(second.tick(id)).resolves.toBe('idle');
    providerResponse.resolve({ kind: 'accepted', externalId: 'sim-after-expiry' });
    await expect(pending).resolves.toEqual({ result: 'stale' });
    await expect(state(id)).resolves.toEqual(idleState('unknown'));
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    providerResponse.resolve({ kind: 'unknown' });
    await pending;
  }
});

it('drains the five-second provider wait without a resend or a late receipt and keeps a sibling batch moving', async () => {
  const id = await (await fixture()).queue();
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_sends SET available_at = '-infinity'::timestamptz WHERE id = ${id}::uuid
  `;
  const providerStarted = defer<AbortSignal>();
  const providerResponse = defer<SimulatedSendOutcome>();
  const send = jest.fn(
    (job: { jobId: string }, signal: AbortSignal): Promise<SimulatedSendOutcome> => {
      if (job.jobId !== id) return Promise.resolve({ kind: 'unknown' });
      providerStarted.resolve(signal);
      return providerResponse.promise;
    },
  );
  const profile = await createSimulatedWhatsAppProfile({
    runtime,
    worker,
    webOrigin: 'http://127.0.0.1:3000',
    jwtSecret: 'local-dispatch-recovery-test-signing-key',
    directory: { findAuthorities: () => [], findWabas: () => [], findLines: () => [] },
    provider: { mode: 'simulation', send },
  });
  const failure = jest.fn();
  const stop = profile.startWorkers(failure);
  try {
    const signal = await before(providerStarted.promise);
    const { batchId } = await seed();
    const didComplete = async () => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const [batch] = await migrator.$queryRaw<{ state: string }[]>`
          SELECT state FROM saas.whatsapp_batches WHERE id = ${batchId}::uuid
        `;
        if (batch?.state === 'completed') return true;
        await delay(30);
      }
      return false;
    };
    expect(await didComplete()).toBe(true);
    expect(signal.aborted).toBe(false);
    await before(stop(), 6_000);
    expect(signal.aborted).toBe(true);
    providerResponse.resolve({ kind: 'accepted', externalId: 'sim-after-stop' });
    const fresh = createSimulatedWhatsAppSendRunner(worker, { mode: 'simulation', send });
    await expect(fresh.tick(id)).resolves.toBe('idle');
    await expect(state(id)).resolves.toEqual(idleState('unknown'));
    expect(send.mock.calls.filter(([job]) => job.jobId === id)).toHaveLength(1);
    expect(failure).not.toHaveBeenCalled();
  } finally {
    providerResponse.resolve({ kind: 'unknown' });
    await stop();
    await profile.io.close();
  }
}, 12_000);

it('enforces the PostgreSQL statement timeout and restores the session defaults on the same pooled connection', async () => {
  const query = createSimulatedWhatsAppWorkerQuery(single);
  const getSettings = () => single.$queryRaw<{ pid: number; statement: string; lock: string }[]>`
    SELECT pg_backend_pid() AS pid, current_setting('statement_timeout') AS statement,
      current_setting('lock_timeout') AS lock
  `;
  const [beforeTimeout] = await getSettings();
  await expect(before(watch(query`SELECT 1 FROM pg_sleep(10)`))).resolves.toMatchObject({
    error: { meta: { code: '57014' } },
  });
  await expect(getSettings()).resolves.toEqual([beforeTimeout]);
});

it('lets only the authorized thread read a cancelled send when its simulation gate is revoked', async () => {
  const { actor, tenantId, integrationId, lineId, queue, thread } = await fixture();
  const id = await queue();
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_simulation_gates SET send = false
    WHERE (tenant_id, integration_id) = (${tenantId}::uuid, ${integrationId}::uuid)
  `;
  const send = jest.fn();
  const runner = createSimulatedWhatsAppSendRunner(worker, { mode: 'simulation', send });
  await expect(runner.tick(id)).resolves.toBe('blocked');
  await expect(runner.tick(id)).resolves.toBe('idle');
  await expect(state(id)).resolves.toEqual(idleState('cancelled'));
  await expect(thread()).resolves.toEqual([
    {
      thread: expect.objectContaining({
        send: false,
        sends: [expect.objectContaining({ state: 'cancelled' })],
      }),
    },
  ]);
  expect(send).not.toHaveBeenCalled();
  await migrator.$executeRaw`
    UPDATE saas.communication_line_memberships SET revoked_at = clock_timestamp()
    WHERE (tenant_id, line_id, membership_id) = (${tenantId}::uuid, ${lineId}::uuid, ${actor.membershipId}::uuid)
  `;
  await expect(thread()).rejects.toMatchObject({ meta: { code: 'P0002' } });
});
