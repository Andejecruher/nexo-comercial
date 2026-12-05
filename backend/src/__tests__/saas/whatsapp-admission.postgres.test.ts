import { PrismaClient, type Prisma } from '@prisma/client';
import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import request from 'supertest';

import { handleSaasError } from '../../saas/errors';
import { createSimulatedWhatsAppBatchRunner } from '../../saas/whatsapp-events/batches';
import { createSimulatedWhatsAppInbox } from '../../saas/whatsapp-events/inbox';
import { mountSimulatedWhatsAppIngress } from '../../saas/whatsapp-events/ingress';
import { createPilotTelemetry } from '../../saas/whatsapp-events/pilot-telemetry';

function disposable(setting: string, role: string, limit = 2) {
  const url = new URL(process.env[setting] ?? 'invalid-disposable-url');
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/nexo_phase01_saas_test' ||
    url.username !== role
  ) {
    throw new Error('Expected disposable SaaS database and role');
  }
  url.searchParams.set('connection_limit', String(limit));
  url.searchParams.set('pool_timeout', '0');
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

const migrator = disposable('SAAS_TEST_MIGRATOR_DATABASE_URL', 'nexo_migrator');
const worker = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker', 1);
const secret = 'local-phase-043-admission-fixture';
const identifier = () =>
  randomUUID()
    .replaceAll('-', '')
    .split('')
    .map((hex) => String(parseInt(hex, 16) % 10))
    .join('');
function only<T>(rows: T[]): T {
  if (rows.length !== 1 || rows[0] === undefined) throw new Error('Expected one fixture row');
  return rows[0];
}

async function fixture() {
  const stem = '8' + identifier().slice(0, 11);
  const [metaAppId, metaWabaId, phoneNumberId, secondNumberId] = ['1', '2', '3', '4'].map(
    (digit) => stem + digit,
  ) as [string, string, string, string];
  const { id: owner } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.users (email, password_hash)
    VALUES (${'admission-' + stem + '@example.test'}, 'local-admission-not-a-login') RETURNING id
  `,
  );
  const { id: tenantId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT saas.provision_tenant((SELECT user_id FROM saas.platform_admins WHERE active LIMIT 1),
      ${'admission-' + stem}, 'Local admission fixture', ${owner}::uuid, 'pro', gen_random_uuid()) AS id
  `,
  );
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('app', ${metaAppId}, ${tenantId}::uuid, NULL, NULL),
      ('waba', ${metaWabaId}, ${tenantId}::uuid, 'app', ${metaAppId}),
      ('phone', ${phoneNumberId}, ${tenantId}::uuid, 'waba', ${metaWabaId}),
      ('phone', ${secondNumberId}, ${tenantId}::uuid, 'waba', ${metaWabaId})
  `;
  const { id: integrationId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
    VALUES (${tenantId}::uuid, ${metaAppId}, 'Local admission only') RETURNING id
  `,
  );
  const { id: wabaId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, ${metaAppId}, ${metaWabaId}) RETURNING id
  `,
  );
  const lines = await migrator.$queryRaw<{ lineId: string; phoneNumberId: string }[]>`
    INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
    VALUES (${tenantId}::uuid, ${wabaId}::uuid, ${metaWabaId}, ${phoneNumberId}, 'Local line A'),
      (${tenantId}::uuid, ${wabaId}::uuid, ${metaWabaId}, ${secondNumberId}, 'Local line B')
    RETURNING id AS "lineId", phone_number_id AS "phoneNumberId"
  `;
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_simulation_gates (tenant_id, integration_id, receive, batches, batch_window_ms)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, true, true, 0)
  `;
  const authority = {
    tenantId,
    integrationId,
    metaAppId,
    callbackId: 'fixture-' + stem,
    tenantStatus: 'active',
    integrationStatus: 'active',
    appSecret: secret,
  };
  const waba = { tenantId, integrationId, metaAppId, wabaId, metaWabaId, status: 'active' };
  const directory = {
    findAuthorities: (callbackId: string) =>
      callbackId === authority.callbackId ? [authority] : [],
    findWabas: () => [waba],
    findLines: ({ phoneNumberId: phone }: { phoneNumberId: string }) =>
      lines.filter((l) => l.phoneNumberId === phone).map((l) => ({ ...l, ...waba })),
  };
  const [first, second] = lines;
  if (!first || !second) throw new Error('Expected two lines');
  function body(id: string, events = [first]) {
    return JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: metaWabaId,
          changes: events.map((line) => ({
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: line.phoneNumberId },
              messages: [
                {
                  id,
                  from: '529622224466',
                  timestamp: '1760000000',
                  type: 'text',
                  text: { body: id },
                },
              ],
            },
          })),
        },
      ],
    });
  }
  return { tenantId, first, second, body, directory, callbackId: authority.callbackId };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function server(
  scope: Fixture,
  client = worker,
  wake?: () => Promise<void>,
  telemetry?: ReturnType<typeof createPilotTelemetry>,
) {
  const app = express();
  mountSimulatedWhatsAppIngress(app, {
    directory: scope.directory,
    persist: await createSimulatedWhatsAppInbox(client, telemetry),
    wake,
    telemetry,
  });
  app.use(handleSaasError);
  return app;
}

function post(
  app: express.Express,
  scope: Fixture,
  id: string,
  lines?: Fixture['first'][],
  key = secret,
  callback = scope.callbackId,
) {
  const raw = scope.body(id, lines);
  return request(app)
    .post('/api/saas/simulation/webhooks/whatsapp/' + callback)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', 'sha256=' + createHmac('sha256', key).update(raw).digest('hex'))
    .send(raw);
}

async function count(scope: Fixture, id: string) {
  return only(
    await migrator.$queryRaw<{ value: number }[]>`
    SELECT count(*)::int AS value FROM saas.whatsapp_inbox
    WHERE tenant_id = ${scope.tenantId}::uuid AND external_id = ${id}
  `,
  ).value;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function whileHeld<T>(promise: Promise<T>, ms = 2_200) {
  const controller = new AbortController();
  try {
    return await Promise.race([
      promise,
      delay(ms, undefined, { signal: controller.signal }).then(() => {
        throw new Error('Admission failed to settle while the database blocker remained held');
      }),
    ]);
  } finally {
    controller.abort();
  }
}

beforeAll(async () => {
  const row = only(
    await migrator.$queryRaw<
      { cluster: string }[]
    >`SELECT current_setting('cluster_name') AS cluster`,
  );
  expect(row.cluster).toMatch(/^nexo-phase01-/);
});

afterAll(async () => Promise.all([migrator.$disconnect(), worker.$disconnect()]));

it('cancels a blocked authorized line admission in PostgreSQL before releasing the row lock', async () => {
  const scope = await fixture();
  const telemetry = createPilotTelemetry();
  const app = await server(scope, worker, undefined, telemetry);
  const entered = deferred();
  const release = deferred();
  const hold = migrator.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM saas.whatsapp_lines WHERE id = ${scope.first.lineId}::uuid FOR UPDATE`;
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  const pending = post(app, scope, 'row-blocked').then((response) => response);
  try {
    expect((await whileHeld(pending)).status).toBe(503);
    expect(telemetry.snapshot().admission).toEqual({ lock_timeout: 1 });
    expect(await count(scope, 'row-blocked')).toBe(0);
    // This uses the same one-connection worker while the row is still unavailable.
    const probe = only(await whileHeld(worker.$queryRaw<{ value: number }[]>`SELECT 1 AS value`));
    expect(probe.value).toBe(1);
  } finally {
    release.resolve();
    await hold;
    await pending;
  }
  await post(app, scope, 'row-blocked').expect(204);
  expect(await count(scope, 'row-blocked')).toBe(1);
}, 10_000);

it('bounds checkout of a saturated one-connection worker and never admits from its stale queue', async () => {
  const scope = await fixture();
  const telemetry = createPilotTelemetry();
  const app = await server(scope, worker, undefined, telemetry);
  const entered = deferred();
  const release = deferred();
  const hold = worker.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1`;
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  const pending = post(app, scope, 'pool-blocked').then((response) => response);
  try {
    expect((await whileHeld(pending)).status).toBe(503);
    expect(telemetry.snapshot().admission).toEqual({ checkout_timeout: 1 });
    expect(await count(scope, 'pool-blocked')).toBe(0);
  } finally {
    release.resolve();
    await hold;
    await pending;
  }
  await post(app, scope, 'after-pool-recovery').expect(204);
  expect(await count(scope, 'pool-blocked')).toBe(0);
  expect(await count(scope, 'after-pool-recovery')).toBe(1);
}, 10_000);

// A fixture on the disposable database puts the real SQL statement into a
// slow executor, without depending on timing of a contended relation lock.
async function withSlowAdmission(run: () => Promise<void>) {
  await migrator.$executeRaw`
    CREATE FUNCTION saas.fixture_phase043_admission_pause() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.external_id IN ('fixture-timeout', 'fixture-cancel') THEN
        PERFORM pg_sleep(5);
      END IF;
      RETURN NEW;
    END
    $$
  `;
  try {
    await migrator.$executeRaw`
      CREATE TRIGGER fixture_phase043_admission_pause BEFORE INSERT ON saas.whatsapp_inbox
      FOR EACH ROW EXECUTE FUNCTION saas.fixture_phase043_admission_pause()
    `;
    await run();
  } finally {
    await migrator.$executeRaw`DROP TRIGGER IF EXISTS fixture_phase043_admission_pause ON saas.whatsapp_inbox`;
    await migrator.$executeRaw`DROP FUNCTION saas.fixture_phase043_admission_pause()`;
  }
}

it('server-side statement timeout rolls back slow SQL and restores defaults on the same connection', async () => {
  const scope = await fixture();
  const telemetry = createPilotTelemetry();
  const app = await server(scope, worker, undefined, telemetry);
  const defaults = () => worker.$queryRaw`
    SELECT pg_backend_pid() AS pid, current_setting('statement_timeout') AS statements,
      current_setting('lock_timeout') AS locks
  `;
  const starting = await defaults();
  await withSlowAdmission(async () => {
    const started = performance.now();
    const response = await whileHeld(post(app, scope, 'fixture-timeout').then((value) => value));
    expect(response.status).toBe(503);
    expect(performance.now() - started).toBeGreaterThanOrEqual(1_400);
    expect(telemetry.snapshot().admission).toEqual({ statement_timeout: 1 });
    expect(await count(scope, 'fixture-timeout')).toBe(0);
    expect(await defaults()).toEqual(starting);
  });
  await post(app, scope, 'after-statement-recovery').expect(204);
}, 10_000);

it('returns retryable HTTP failure when an active database statement is interrupted before commit', async () => {
  const scope = await fixture();
  const app = await server(scope);
  const peer = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker', 1);
  try {
    await withSlowAdmission(async () => {
      const { pid } = only(
        await worker.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`,
      );
      const pending = post(app, scope, 'fixture-cancel').then((response) => response);
      let active = false;
      for (let retry = 0; retry < 50; retry++) {
        const state = await peer.$queryRaw<{ wait_event: string }[]>`
          SELECT wait_event FROM pg_stat_activity WHERE pid = ${pid} AND state = 'active'
        `;
        if (state[0]?.wait_event === 'PgSleep') {
          active = true;
          break;
        }
        await delay(20);
      }
      try {
        expect(active).toBe(true);
        expect(await peer.$queryRaw`SELECT pg_cancel_backend(${pid}::int) AS canceled`).toEqual([
          { canceled: true },
        ]);
        expect((await whileHeld(pending)).status).toBe(503);
      } finally {
        await pending;
      }
      expect(await count(scope, 'fixture-cancel')).toBe(0);
    });
    await post(app, scope, 'after-cancel-recovery').expect(204);
  } finally {
    await peer.$disconnect();
  }
}, 10_000);

// Inject faults just before or just after a real PostgreSQL commit. The last
// case models loss of the commit acknowledgement, not a rollback.
function withCommitFault(
  client: PrismaClient,
  fault: { next: 'before' | 'after' | undefined },
): PrismaClient {
  const transaction = client.$transaction.bind(client);
  return new Proxy(client, {
    get(target, property, receiver) {
      if (property !== '$transaction') return Reflect.get(target, property, receiver);
      return async <T>(
        work: (tx: Prisma.TransactionClient) => Promise<T>,
        options?: { maxWait?: number; timeout?: number },
      ) => {
        const next = fault.next;
        fault.next = undefined;
        const result = await transaction(async (tx) => {
          const value = await work(tx);
          if (next === 'before') throw new Error('fixture fault before commit');
          return value;
        }, options);
        if (next === 'after') throw new Error('fixture commit acknowledgement lost');
        return result;
      };
    },
  });
}

it.each(['before', 'after'] as const)(
  'does not ACK an unconfirmed transaction (%s commit) and deduplicates retry',
  async (kind) => {
    const scope = await fixture();
    const fault: { next: typeof kind | undefined } = { next: undefined };
    const wake = jest.fn(async () => undefined);
    const app = await server(scope, withCommitFault(worker, fault), wake);
    fault.next = kind;
    await post(app, scope, 'commit-fault', [scope.first, scope.second]).expect(503);
    expect(wake).not.toHaveBeenCalled();
    expect(await count(scope, 'commit-fault')).toBe(kind === 'before' ? 0 : 2);
    await post(app, scope, 'commit-fault', [scope.first, scope.second]).expect(204);
    expect(await count(scope, 'commit-fault')).toBe(2);
  },
);

it('deduplicates a retry when a committed delivery loses its HTTP response', async () => {
  const scope = await fixture();
  const accepted = deferred();
  // Captures a response loss after the durable call but before an HTTP ACK.
  const app = express();
  const durable = await createSimulatedWhatsAppInbox(worker);
  let loseResponse = true;
  let disconnect: (() => void) | undefined;
  app.use((req, _res, next) => {
    disconnect = () => req.socket.destroy();
    next();
  });
  mountSimulatedWhatsAppIngress(app, {
    directory: scope.directory,
    async persist(events) {
      await durable(events);
      if (loseResponse) {
        loseResponse = false;
        disconnect?.();
        accepted.resolve();
      }
    },
  });
  app.use(handleSaasError);
  const lost = post(app, scope, 'lost-http', [scope.first, scope.second]).then(
    () => false,
    () => true,
  );
  await whileHeld(accepted.promise);
  expect(await lost).toBe(true);
  expect(await count(scope, 'lost-http')).toBe(2);
  await post(app, scope, 'lost-http', [scope.first, scope.second]).expect(204);
  expect(await count(scope, 'lost-http')).toBe(2);
});

it('rejects bad signature, unknown integration and disabled lines; rejects mixed batches atomically', async () => {
  const scope = await fixture();
  const telemetry = createPilotTelemetry();
  const app = await server(scope, worker, undefined, telemetry);
  await post(app, scope, 'unauthorized-signature', undefined, 'wrong-test-key').expect(401);
  await post(app, scope, 'unknown-callback', undefined, secret, 'unknown-integration').expect(401);
  const disallowed = scope.first.lineId < scope.second.lineId ? scope.second : scope.first;
  await migrator.$executeRaw`UPDATE saas.whatsapp_lines SET enabled = false WHERE id = ${disallowed.lineId}::uuid`;
  await post(app, scope, 'inactive-line', [disallowed]).expect(403);
  // Function orders by line UUID; the active event sorts first and is rolled back.
  await post(app, scope, 'partial-denied', [scope.first, scope.second]).expect(403);
  for (const external of [
    'unauthorized-signature',
    'unknown-callback',
    'inactive-line',
    'partial-denied',
  ]) {
    expect(await count(scope, external)).toBe(0);
  }
  expect(telemetry.snapshot().admission).toEqual({ denied: 4 });
  const allowed = disallowed === scope.first ? scope.second : scope.first;
  await post(app, scope, 'partial-denied', [allowed]).expect(204);
  expect(await count(scope, 'partial-denied')).toBe(1);
});

it('admits concurrent tenants and lines despite a failed post-commit hint, then polls durable work', async () => {
  const left = await fixture();
  const right = await fixture();
  const noBroker = jest.fn(async () => {
    throw new Error('fixture broker unavailable');
  });
  const one = await server(left, worker, noBroker);
  const two = await server(right, worker, noBroker);
  const external = 'same-tenant-independent';
  await Promise.all([
    post(one, left, external, [left.first, left.second]).expect(204),
    post(two, right, external, [right.first, right.second]).expect(204),
  ]);
  expect(noBroker).toHaveBeenCalledTimes(2);
  expect(await count(left, external)).toBe(2);
  expect(await count(right, external)).toBe(2);
  const runner = createSimulatedWhatsAppBatchRunner(worker);
  for (const scope of [left, right]) {
    const batches = await migrator.$queryRaw<{ id: string }[]>`
      SELECT id FROM saas.whatsapp_batches WHERE tenant_id = ${scope.tenantId}::uuid ORDER BY line_id
    `;
    expect(batches).toHaveLength(2);
    for (const batch of batches) expect(await runner.tick(batch.id)).toBe('completed');
    const counts = await migrator.$queryRaw`
      SELECT count(*)::int AS value, count(DISTINCT line_id)::int AS lines FROM saas.messages
      WHERE tenant_id = ${scope.tenantId}::uuid AND external_message_id = ${external}
    `;
    expect(counts).toEqual([{ value: 2, lines: 2 }]);
  }
});
