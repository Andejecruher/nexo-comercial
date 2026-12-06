import { Prisma, PrismaClient } from '@prisma/client';
import { randomInt, randomUUID } from 'node:crypto';

import { runInTenant } from '../../saas/context';
import { createSimulatedWhatsAppBatchRunner } from '../../saas/whatsapp-events/batches';
import type { InboundEvent } from '../../saas/whatsapp-events/ingress';
import {
  readDryPilotOperatorState,
  suspendDryPilot,
} from '../../saas/whatsapp-events/pilot-operator';
import { readPilotTelemetryState } from '../../saas/whatsapp-events/pilot-telemetry';
import { createSimulatedWhatsAppReceiptRunner } from '../../saas/whatsapp-events/receipts';
import {
  createSimulatedWhatsAppSendRunner,
  queueSimulatedWhatsAppText,
} from '../../saas/whatsapp-events/send';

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
const platform = disposable('SAAS_PLATFORM_DATABASE_URL', 'nexo_platform');
type Message = Extract<InboundEvent, { kind: 'message' }>;
type Actor = { userId: string; membershipId: string; sessionId: string };
type Claim = { token: string };
type DispatchState = {
  state: string;
  attempts: number;
  lease_token: string | null;
  lease_until: Date | null;
  external_message_id: string | null;
  statuses: number;
};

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
  return { actor, tenantId, integrationId, wabaId, lineId, batchId, event };
}

async function fixture() {
  const { actor, tenantId, integrationId, wabaId, lineId, batchId, event } = await seed();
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
  return { actor, tenantId, integrationId, wabaId, lineId, conversation, queue, event };
}

function state(id: string) {
  return migrator.$queryRaw<DispatchState[]>`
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

function claim(id: string, client = worker) {
  return client.$queryRaw<Claim[]>`
    SELECT token FROM saas.claim_simulated_whatsapp_send(${id}::uuid)
  `;
}

function finish(id: string, token: string) {
  return worker.$queryRaw`
    SELECT saas.finish_simulated_whatsapp_send(${id}::uuid, ${token}::uuid, 'accepted', 'sim-late') AS state
  `;
}

function begin(id: string, token: string) {
  return worker.$queryRaw<{ line_id: string }[]>`
    SELECT * FROM saas.begin_simulated_whatsapp_send(${id}::uuid, ${token}::uuid)
  `;
}

const allow = ['529622224466'];
const never = '529622224477';
let pilot: Awaited<ReturnType<typeof fixture>>;
let unrelated: Awaited<ReturnType<typeof fixture>>;
let operator: { user: string; session: string };

async function currentEpoch() {
  return only(
    await migrator.$queryRaw<{ epoch: bigint }[]>`
    SELECT epoch FROM saas.whatsapp_pilot_controls WHERE id = 1
  `,
  ).epoch;
}

async function control(action: string, job?: string, recipients?: string[]) {
  const version = await currentEpoch();
  return only(
    await platform.$queryRaw<{ epoch: bigint }[]>`
    SELECT saas.change_simulated_whatsapp_pilot(
      ${operator.user}::uuid, ${operator.session}::uuid, ${version}, ${action},
      ${recipients ?? []}::text[], NULLIF(${job ?? ''}, '')::uuid
    ) AS epoch
  `,
  ).epoch;
}

function install(f: Awaited<ReturnType<typeof fixture>>, tx: Prisma.TransactionClient = migrator) {
  return tx.$executeRaw`
    SELECT saas.initialize_simulated_whatsapp_pilot(${f.tenantId}::uuid,
      ${f.integrationId}::uuid, ${f.wabaId}::uuid, ${f.lineId}::uuid)
  `;
}

async function start(job: string, client = worker) {
  const lease = only(await claim(job, client));
  return { lease, started: await begin(job, lease.token) };
}

async function done(job: string, token: string, outcome: 'retryable' | 'unknown' | 'accepted') {
  return only(
    await worker.$queryRaw<{ state: string }[]>`
    SELECT saas.finish_simulated_whatsapp_send(${job}::uuid, ${token}::uuid, ${outcome},
      NULLIF(${outcome === 'accepted' ? 'sim-pilot-' + job : ''}, '')) AS state
  `,
  ).state;
}

async function stepMinute(job: string) {
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_pilot_attempts SET reserved_at = date_trunc('day', clock_timestamp(), 'UTC'),
      closed_at = date_trunc('day', clock_timestamp(), 'UTC') WHERE job_id = ${job}::uuid
  `;
}

beforeAll(async () => {
  await expect(migrator.$queryRaw`
    SELECT current_setting('cluster_name') AS cluster, current_user AS role
  `).resolves.toEqual([
    { cluster: expect.stringMatching(/^nexo-phase01-/), role: 'nexo_migrator' },
  ]);
  pilot = await fixture();
  unrelated = await fixture();
  operator = only(
    await migrator.$queryRaw<{ user: string; session: string }[]>`
    INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
    SELECT u.id, saas.digest(gen_random_uuid()::text, 'sha256'), u.authz_version, now() + interval '1 hour'
    FROM saas.users u JOIN saas.platform_admins a ON a.user_id = u.id WHERE a.active LIMIT 1
    RETURNING user_id AS "user", id AS session
  `,
  );
});
afterAll(async () =>
  Promise.all([
    migrator.$disconnect(),
    runtime.$disconnect(),
    platform.$disconnect(),
    worker.$disconnect(),
    single.$disconnect(),
  ]),
);

function gate<T>() {
  let open!: (value: T) => void;
  const wait = new Promise<T>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

function sqlstate(error: { meta?: { code?: string }; code?: string }) {
  return error.meta?.code ?? error.code ?? 'failed';
}

it('P43-R02 inverse: designation refuses stale snapshots and ordinary in-flight work', async () => {
  const locked = gate<void>();
  const proceed = gate<void>();
  const obsoleteDesignation = migrator
    .$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT oid FROM pg_roles WHERE rolname = current_user`;
        locked.open();
        await proceed.wait;
        await install(unrelated, tx);
        // A successful old implementation must not leave the singleton installed.
        throw new Error('obsolete_designation_accepted');
      },
      { isolationLevel: 'RepeatableRead', timeout: 8000 },
    )
    .catch((error: { message?: string; meta?: { code?: string }; code?: string }) =>
      error.message === 'obsolete_designation_accepted' ? error.message : sqlstate(error),
    );
  await locked.wait;
  const job = await unrelated.queue('ordinary-queued-before-designation');
  const { lease, started } = await start(job);
  expect(started).toHaveLength(1);
  try {
    await expect(install(unrelated)).rejects.toMatchObject({ meta: { code: '23514' } });
  } finally {
    proceed.open();
  }
  const result = await obsoleteDesignation;
  await expect(done(job, lease.token, 'accepted')).resolves.toBe('accepted');
  expect(only(await state(job))).toMatchObject({ state: 'accepted', attempts: 1 });
  expect(result).toBe('0A000');
});

async function otherLine(suffix: string) {
  const phoneNumberId = pilot.event.phoneNumberId + suffix;
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('phone', ${phoneNumberId}, ${pilot.tenantId}::uuid, 'waba', ${pilot.event.metaWabaId})
  `;
  const { id: lineId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
    VALUES (${pilot.tenantId}::uuid, ${pilot.wabaId}::uuid, ${pilot.event.metaWabaId},
      ${phoneNumberId}, 'Other simulation line') RETURNING id
  `,
  );
  return { ...pilot.event, lineId, phoneNumberId };
}

it('P43-R02: orders both pre-existing snapshots and admitted ingress against pilot designation', async () => {
  const second = await otherLine('8');
  const staleReady = gate<void>();
  const allowStale = gate<void>();
  const accept = async (tx: Prisma.TransactionClient, key: string) => {
    const [row] = await tx.$queryRaw<{ count: number }[]>`
      SELECT saas.accept_simulated_whatsapp_delivery(
        ${JSON.stringify([{ ...second, externalId: key, phone: key.startsWith('old') ? never : allow[0] }])}::jsonb) AS count
    `;
    return row?.count;
  };
  const stale = single
    .$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT oid FROM pg_roles WHERE rolname = current_user`;
        staleReady.open();
        await allowStale.wait;
        return accept(tx, 'old-snapshot-at-designation');
      },
      { isolationLevel: 'RepeatableRead', timeout: 8000 },
    )
    .catch(sqlstate);
  await staleReady.wait;
  let waiting: Promise<number | string | undefined> | undefined;
  const client = gate<number>();
  try {
    await migrator.$transaction(
      async (tx) => {
        const owner = only(await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`);
        await install(pilot, tx);
        waiting = worker
          .$transaction(
            async (other) => {
              const target = only(
                await other.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`,
              );
              client.open(target.pid);
              return accept(other, 'waiting-snapshot-at-designation');
            },
            { isolationLevel: 'ReadCommitted', timeout: 8000 },
          )
          .catch(sqlstate);
        const target = await client.wait;
        let blocked = false;
        for (let i = 0; i < 60 && !blocked; i++) {
          const [row] = await tx.$queryRaw<{ blocked: boolean }[]>`
          SELECT ${owner.pid}::int = ANY(pg_blocking_pids(${target}::int)) AS blocked
        `;
          blocked = row?.blocked === true;
          if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(blocked).toBe(true);
      },
      { timeout: 8000 },
    );
  } finally {
    allowStale.open();
  }
  const actual = [await stale, await waiting];
  const persisted = only(
    await migrator.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM saas.whatsapp_inbox WHERE line_id = ${second.lineId}::uuid
  `,
  );
  expect({ actual, persisted: persisted.count }).toEqual({
    actual: ['40001', '42501'],
    persisted: 0,
  });
}, 15000);

it('fails closed until an explicit arm; verifies bound actors, canonical recipients and no direct Outbox access', async () => {
  await expect(install(unrelated)).rejects.toMatchObject({ meta: { code: '23505' } });
  await expect(runtime.$queryRaw`SELECT * FROM saas.whatsapp_sends`).rejects.toMatchObject({
    meta: { code: '42501' },
  });
  await expect(
    worker.$executeRaw`UPDATE saas.whatsapp_sends SET state = 'sending'`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(pilot.queue('not-armed')).rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(control('recipients', undefined, ['+52 962 222 4466'])).rejects.toMatchObject({
    meta: { code: '23514' },
  });
  await expect(
    control('recipients', undefined, [...allow, never, '34901234567']),
  ).rejects.toMatchObject({ meta: { code: '23514' } });
  await control('recipients', undefined, [never]);
  await control('arm');
  await expect(pilot.queue('not-listed')).rejects.toMatchObject({ meta: { code: '42501' } });
  const unrelatedJob = await unrelated.queue('normal-simulation');
  const otherDispatch = await start(unrelatedJob);
  expect(otherDispatch.started).toHaveLength(1);
  await expect(done(unrelatedJob, otherDispatch.lease.token, 'accepted')).resolves.toBe('accepted');
  await control('recipients', undefined, allow);
  await control('arm');
});

it('serializes two workers at the reservation boundary; keeps one rolling-minute window through a restarted process', async () => {
  const [a, b] = await Promise.all([pilot.queue('a'), pilot.queue('b')]);
  const [aLease, bLease] = (await Promise.all([claim(a), claim(b, single)])).map(only);
  const [aStart, bStart] = await Promise.all([begin(a, aLease!.token), begin(b, bLease!.token)]);
  expect([aStart.length, bStart.length].sort()).toEqual([0, 1]);
  const inFlight = aStart.length ? a : b;
  const deferred = aStart.length ? b : a;
  const fence = aStart.length ? aLease!.token : bLease!.token;
  await expect(done(inFlight, fence, 'accepted')).resolves.toBe('accepted');
  const restarted = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker', true);
  try {
    await expect(claim(deferred, restarted)).resolves.toEqual([]);
    await expect(
      migrator.$queryRaw`SELECT count(*)::int AS count FROM saas.whatsapp_pilot_attempts`,
    ).resolves.toEqual([{ count: 1 }]);
  } finally {
    await restarted.$disconnect();
  }
  await stepMinute(inFlight);
});

it('uses a durable ten-attempt UTC window; failure remains terminal, and yesterday rolls out of quota', async () => {
  for (let index = 1; index < 10; index++) {
    const id = await pilot.queue('daily-' + index);
    const { lease, started } = await start(id);
    expect(started).toHaveLength(1);
    await expect(done(id, lease.token, 'retryable')).resolves.toBe('retry_exhausted');
    await expect(claim(id)).resolves.toEqual([]);
    await stepMinute(id);
  }
  const capped = await pilot.queue('capped');
  await expect(claim(capped)).resolves.toEqual([]);
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_pilot_attempts SET reserved_at = reserved_at - interval '1 day', closed_at = closed_at - interval '1 day'
    WHERE job_id = (SELECT job_id FROM saas.whatsapp_pilot_attempts ORDER BY job_id LIMIT 1)
  `;
  const { lease, started } = await start(capped);
  expect(started).toHaveLength(1);
  await expect(done(capped, lease.token, 'accepted')).resolves.toBe('accepted');
  await migrator.$executeRaw`UPDATE saas.whatsapp_pilot_attempts SET reserved_at = reserved_at - interval '1 day', closed_at = closed_at - interval '1 day'`;
});

it('fences pending work across removal and manual suspension and keeps an unresolved unknown latched', async () => {
  const pending = await pilot.queue('pending-removed');
  const pendingLease = only(await claim(pending));
  await control('recipients', undefined, [never]);
  await expect(begin(pending, pendingLease.token)).resolves.toEqual([]);
  expect(only(await state(pending))).toMatchObject({ state: 'cancelled' });
  await control('recipients', undefined, allow);
  await control('arm');
  const doomed = await pilot.queue('definitely-in-flight');
  const { lease, started } = await start(doomed);
  expect(started).toHaveLength(1);
  const blocked = await pilot.queue('waiting-at-suspension');
  await control('suspend');
  await expect(claim(blocked, single)).resolves.toEqual([]);
  await expect(control('arm')).rejects.toMatchObject({ meta: { code: '23514' } });
  await expect(done(doomed, lease.token, 'unknown')).resolves.toBe('unknown');
  await expect(control('arm')).rejects.toMatchObject({ meta: { code: '23514' } });
  await expect(finish(doomed, lease.token)).resolves.toEqual([{ state: 'stale' }]);
  await expect(claim(doomed)).resolves.toEqual([]);
  await control('reconcile', doomed);
  await control('arm');
  await expect(claim(blocked)).resolves.toEqual([]);
  expect(only(await state(doomed))).toMatchObject({ state: 'unknown', external_message_id: null });
  await stepMinute(doomed);
});

it('commits reaper suspension with the expired in-flight claim; late acknowledgements cannot reopen it', async () => {
  const id = await pilot.queue('abandoned');
  const { lease, started } = await start(id);
  expect(started).toHaveLength(1);
  await expire(id);
  const queued = await pilot.queue('other-while-in-flight');
  await expect(claim(queued, single)).resolves.toEqual([]);
  expect(only(await state(id))).toMatchObject({ state: 'unknown' });
  await expect(finish(id, lease.token)).resolves.toEqual([{ state: 'stale' }]);
  await expect(pilot.queue('still-off')).rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(migrator.$queryRaw`
    SELECT event FROM saas.whatsapp_pilot_audit WHERE event = 'unknown' ORDER BY id
  `).resolves.toEqual([{ event: 'unknown' }, { event: 'unknown' }]);
  const send = jest.fn(() => Promise.resolve({ kind: 'unknown' as const }));
  await expect(
    createSimulatedWhatsAppSendRunner(single, { mode: 'simulation', send }).tick(queued),
  ).resolves.toBe('idle');
  expect(send).not.toHaveBeenCalled();
});

it('denies another line in the bound WABA while ordinary simulation remains isolated', async () => {
  const phoneNumberId = pilot.event.phoneNumberId + '2';
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('phone', ${phoneNumberId}, ${pilot.tenantId}::uuid, 'waba', ${pilot.event.metaWabaId})
  `;
  const { id: lineId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
      INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
      VALUES (${pilot.tenantId}::uuid, ${pilot.wabaId}::uuid, ${pilot.event.metaWabaId},
        ${phoneNumberId}, 'Other simulation line') RETURNING id
    `,
  );
  const crossLine = { ...pilot.event, lineId, phoneNumberId, externalId: 'cross-line' };
  await expect(worker.$queryRaw`
    SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify([crossLine])}::jsonb)
  `).rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(migrator.$queryRaw`
    SELECT id FROM saas.whatsapp_inbox WHERE line_id = ${lineId}::uuid
  `).resolves.toEqual([]);
  await expect(readPilotTelemetryState(worker, pilot.tenantId, lineId)).resolves.toBeUndefined();
  await expect(
    readPilotTelemetryState(worker, unrelated.tenantId, unrelated.lineId),
  ).resolves.toBeUndefined();
  await expect(unrelated.queue('normal-simulation-during-pilot-stop')).resolves.toEqual(
    expect.any(String),
  );
});

it('latches a simulated provider unknown across workers and still applies an earlier accepted receipt', async () => {
  const { job_id: abandoned } = only(
    await migrator.$queryRaw<{ job_id: string }[]>`
      SELECT job_id FROM saas.whatsapp_pilot_attempts WHERE outcome = 'unknown' AND reconciled_at IS NULL
    `,
  );
  await control('reconcile', abandoned);
  await stepMinute(abandoned);
  await control('arm');
  await expect(
    readPilotTelemetryState(worker, pilot.tenantId, pilot.lineId),
  ).resolves.toMatchObject({
    suspended: false,
    in_flight: 0,
    unknown_attempts: 0,
  });

  const acceptedId = await pilot.queue('accepted-before-runner-stop');
  const acceptedExternal = 'sim-pilot-receipt-' + acceptedId;
  const accept = jest.fn(() =>
    Promise.resolve({ kind: 'accepted' as const, externalId: acceptedExternal }),
  );
  await expect(
    createSimulatedWhatsAppSendRunner(worker, { mode: 'simulation', send: accept }).tick(
      acceptedId,
    ),
  ).resolves.toBe('accepted');
  expect(accept).toHaveBeenCalledTimes(1);
  await stepMinute(acceptedId);

  const ambiguousId = await pilot.queue('runner-unknown');
  const queued = await pilot.queue('queued-before-runner-stop');
  const ambiguous = jest.fn(() => Promise.resolve({ kind: 'unknown' as const }));
  const runner = createSimulatedWhatsAppSendRunner(worker, { mode: 'simulation', send: ambiguous });
  await expect(runner.tick(ambiguousId)).resolves.toBe('unknown');
  expect(ambiguous).toHaveBeenCalledTimes(1);
  await expect(
    createSimulatedWhatsAppSendRunner(single, { mode: 'simulation', send: ambiguous }).tick(queued),
  ).resolves.toBe('idle');
  expect(ambiguous).toHaveBeenCalledTimes(1);
  await expect(
    readPilotTelemetryState(worker, pilot.tenantId, pilot.lineId),
  ).resolves.toMatchObject({
    suspended: true,
    in_flight: 0,
    unknown_attempts: 1,
  });

  const receipt: Extract<InboundEvent, { kind: 'receipt' }> = {
    ...pilot.event,
    kind: 'receipt',
    status: 'delivered',
    externalId: acceptedExternal,
    providerEventId: 'receipt-after-suspension',
    occurredAt: new Date().toISOString(),
  };
  await worker.$queryRaw`SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify([receipt])}::jsonb)`;
  const { id: receiptId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
      SELECT id FROM saas.whatsapp_inbox
      WHERE (tenant_id, line_id, external_id, kind) =
        (${pilot.tenantId}::uuid, ${pilot.lineId}::uuid, ${acceptedExternal}, 'receipt')
    `,
  );
  await expect(createSimulatedWhatsAppReceiptRunner(single).tick(receiptId)).resolves.toBe(
    'applied',
  );
  await expect(state(acceptedId)).resolves.toEqual([
    expect.objectContaining({ state: 'accepted', statuses: 2 }),
  ]);
  await expect(
    readPilotTelemetryState(single, pilot.tenantId, pilot.lineId),
  ).resolves.toMatchObject({
    suspended: true,
    unknown_attempts: 1,
  });
});

it('charges a dispatch that spans midnight conservatively and releases its rolling window only at 60 seconds', async () => {
  const { job_id: uncertain } = only(
    await migrator.$queryRaw<{ job_id: string }[]>`
      SELECT job_id FROM saas.whatsapp_pilot_attempts WHERE outcome = 'unknown' AND reconciled_at IS NULL
    `,
  );
  // Historical synthetic fixture; exercise the internal clock-aware predicate without changing the DB clock.
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_pilot_attempts
    SET reserved_at = '2025-01-01T23:59:58Z', closed_at = '2025-01-02T00:00:03Z'
    WHERE job_id = ${uncertain}::uuid
  `;
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_pilot_attempts
    SET reserved_at = '2025-01-01T12:00:00Z', closed_at = '2025-01-01T12:00:01Z'
    WHERE job_id <> ${uncertain}::uuid
  `;
  await expect(migrator.$queryRaw`
    SELECT saas.simulated_whatsapp_pilot_has_quota(1, '2025-01-02T00:01:02Z') AS before_60,
      saas.simulated_whatsapp_pilot_has_quota(1, '2025-01-02T00:01:03Z') AS at_60
  `).resolves.toEqual([{ before_60: false, at_60: true }]);
  await expect(migrator.$executeRaw`
    UPDATE saas.whatsapp_pilot_attempts SET reserved_at = '2025-01-02T00:02:00Z',
      closed_at = '2025-01-02T00:02:01Z'
    WHERE job_id IN (SELECT job_id FROM saas.whatsapp_pilot_attempts
      WHERE job_id <> ${uncertain}::uuid ORDER BY job_id LIMIT 9)
  `).resolves.toBe(9);
  await expect(migrator.$queryRaw`
    SELECT saas.simulated_whatsapp_pilot_has_quota(1, '2025-01-02T00:10:00Z') AS capped,
      saas.simulated_whatsapp_pilot_has_quota(1, '2025-01-03T00:00:00Z') AS next_utc_day
  `).resolves.toEqual([{ capped: false, next_utc_day: true }]);
});

it('P43-R01: denies a stale repeatable-read reservation after another attempt was closed', async () => {
  const { job_id: uncertain } = only(
    await migrator.$queryRaw<{ job_id: string }[]>`
    SELECT job_id FROM saas.whatsapp_pilot_attempts WHERE outcome = 'unknown' AND reconciled_at IS NULL
  `,
  );
  await control('reconcile', uncertain);
  await control('recipients', undefined, [...allow, never]);
  await control('arm');
  await worker.$queryRaw`SELECT saas.accept_simulated_whatsapp_delivery(
    ${JSON.stringify([{ ...pilot.event, phone: never, occurredAt: new Date().toISOString(), externalId: 'quota-second-contact' }])}::jsonb)`;
  const batch = only(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT id FROM saas.whatsapp_batches
    WHERE (tenant_id, line_id, normalized_phone) = (${pilot.tenantId}::uuid, ${pilot.lineId}::uuid, ${never})
  `,
  );
  expect(await createSimulatedWhatsAppBatchRunner(worker).tick(batch.id)).toBe('completed');
  const { id: conversation } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT c.id FROM saas.conversations c JOIN saas.citizens contact ON c.citizen_id = contact.id
    WHERE (c.tenant_id, c.line_id, contact.phone) = (${pilot.tenantId}::uuid, ${pilot.lineId}::uuid, ${never})
  `,
  );
  const [first, { id: second }] = await Promise.all([
    pilot.queue('quota-fresh'),
    runInTenant(runtime, pilot.actor, pilot.tenantId, randomUUID(), undefined, (tx, scope) =>
      queueSimulatedWhatsAppText(tx, scope, pilot.lineId, conversation, 'quota-stale', {
        body: 'second simulated contact',
      }),
    ),
  ]);
  const old = only(await claim(second));
  const started = gate<void>();
  const proceed = gate<void>();
  const stale = single
    .$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT oid FROM pg_roles WHERE rolname = current_user`;
        started.open();
        await proceed.wait;
        return tx.$queryRaw`
      SELECT line_id FROM saas.begin_simulated_whatsapp_send(${second}::uuid, ${old.token}::uuid)
    `;
      },
      { isolationLevel: 'RepeatableRead', timeout: 8000 },
    )
    .catch(sqlstate);
  await started.wait;
  try {
    const a = await start(first);
    expect(a.started).toHaveLength(1);
    await expect(done(first, a.lease.token, 'accepted')).resolves.toBe('accepted');
  } finally {
    proceed.open();
  }
  const observed = await stale;
  const booked = only(
    await migrator.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM saas.whatsapp_pilot_attempts
      WHERE job_id IN (${first}::uuid, ${second}::uuid)
  `,
  );
  expect({ observed, booked: booked.count }).toEqual({ observed: '40001', booked: 1 });
  await expect(begin(second, old.token)).resolves.toEqual([]);
});

function suspendAt(epoch: bigint) {
  return platform.$queryRaw<{ epoch: bigint }[]>`
    SELECT saas.change_simulated_whatsapp_pilot(
      ${operator.user}::uuid, ${operator.session}::uuid, ${epoch}, 'suspend', ARRAY[]::text[], NULL) AS epoch
  `;
}

it('P43-R03: an authenticated operator can stop with a stale version, and repeated stops do not mutate it', async () => {
  const stale = (await currentEpoch()) - 1n;
  const actor = { userId: operator.user, sessionId: operator.session };
  const old = await readDryPilotOperatorState(platform, actor);
  expect(old).toMatchObject({ epoch: stale + 1n, suspended: false, reason: 'armed' });
  const auditBefore = only(
    await migrator.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM saas.whatsapp_pilot_audit WHERE event = 'manual'
  `,
  ).count;
  const [first, second] = await Promise.all([suspendAt(stale), suspendDryPilot(platform, actor)]);
  const e = only(first).epoch;
  expect(second).toEqual({ status: 'suspended', epoch: e });
  expect(e).toBe(stale + 2n);
  await expect(suspendAt(e)).resolves.toEqual([{ epoch: e }]);
  await expect(readDryPilotOperatorState(platform, actor)).resolves.toEqual({
    epoch: e,
    suspended: true,
    reason: 'manual',
  });
  await expect(migrator.$queryRaw`
    SELECT count(*)::int AS count FROM saas.whatsapp_pilot_audit WHERE event = 'manual'
  `).resolves.toEqual([{ count: auditBefore + 1 }]);
  await expect(platform.$queryRaw`
    SELECT saas.change_simulated_whatsapp_pilot(
      ${operator.user}::uuid, ${operator.session}::uuid, ${e - 1n}, 'arm', ARRAY[]::text[], NULL)
  `).rejects.toMatchObject({ meta: { code: '40001' } });
  await expect(
    readPilotTelemetryState(worker, pilot.tenantId, pilot.lineId),
  ).resolves.toMatchObject({
    suspended: true,
  });
  // Hold the authority row on the real database while the bounded operator
  // connection attempts to stop. An error must not become a success response.
  await migrator.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM saas.whatsapp_pilot_controls WHERE id = 1 FOR UPDATE`;
    await expect(suspendDryPilot(platform, actor)).resolves.toEqual({
      status: 'unconfirmed',
      reason: 'database_unavailable',
    });
  });
  await expect(suspendDryPilot(platform, actor)).resolves.toEqual({
    status: 'suspended',
    epoch: e,
  });
  await expect(readDryPilotOperatorState(runtime, actor)).rejects.toMatchObject({
    meta: { code: '42501' },
  });
  await migrator.$executeRaw`
    UPDATE saas.refresh_sessions SET revoked_at = clock_timestamp() WHERE id = ${operator.session}::uuid
  `;
  await expect(suspendDryPilot(platform, actor)).resolves.toEqual({
    status: 'unconfirmed',
    reason: 'denied',
  });
  await expect(readDryPilotOperatorState(platform, actor)).rejects.toMatchObject({
    meta: { code: '42501' },
  });
});

it('applies emergency stop after a concurrent explicit arm and rejects subsequent queueing', async () => {
  const { user, session } = only(
    await migrator.$queryRaw<{ user: string; session: string }[]>`
    INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
    SELECT u.id, saas.digest(gen_random_uuid()::text, 'sha256'), u.authz_version, now() + interval '1 hour'
    FROM saas.users u JOIN saas.platform_admins a ON a.user_id = u.id WHERE a.active LIMIT 1
    RETURNING user_id AS "user", id AS session
  `,
  );
  const actor = { userId: user, sessionId: session };
  const armed = gate<void>();
  const commit = gate<void>();
  const epoch = (await readDryPilotOperatorState(platform, actor))!.epoch;
  const arming = platform.$transaction(
    async (tx) => {
      await tx.$queryRaw`
      SELECT saas.change_simulated_whatsapp_pilot(
        ${user}::uuid, ${session}::uuid, ${epoch}, 'arm', ARRAY[]::text[], NULL)
    `;
      armed.open();
      await commit.wait;
    },
    { timeout: 8000 },
  );
  await Promise.race([armed.wait, arming]);
  const successor = gate<number>();
  const stopping = platform.$transaction(
    async (tx) => {
      successor.open(
        only(await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`).pid,
      );
      return tx.$queryRaw<{ epoch: bigint }[]>`
      SELECT saas.change_simulated_whatsapp_pilot(
        ${user}::uuid, ${session}::uuid, ${epoch}, 'suspend', ARRAY[]::text[], NULL) AS epoch
    `;
    },
    { timeout: 8000 },
  );
  try {
    const pid = await successor.wait;
    let blocked = false;
    for (let i = 0; i < 60 && !blocked; i++) {
      const row = only(
        await migrator.$queryRaw<{ blocked: boolean }[]>`
        SELECT cardinality(pg_blocking_pids(${pid}::int)) > 0 AS blocked
      `,
      );
      blocked = row.blocked;
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(blocked).toBe(true);
  } finally {
    commit.open();
    await arming;
  }
  await expect(stopping).resolves.toEqual([{ epoch: epoch + 2n }]);
  await expect(readDryPilotOperatorState(platform, actor)).resolves.toMatchObject({
    suspended: true,
    reason: 'manual',
  });
  await expect(pilot.queue('not-authorized-after-racing-with-stop')).rejects.toMatchObject({
    meta: { code: '42501' },
  });
}, 15000);
