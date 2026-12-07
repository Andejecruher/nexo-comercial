// Run `node /workspace/backend/saas-local/simulation.cjs` with this file mounted read-only.
// Use the builder image, internal Docker network and the loopback emulator namespace.
// Required: NODE_ENV=development, PUBSUB_EMULATOR_HOST=127.0.0.1:8680,
// SAAS_RUNTIME_DATABASE_URL, SAAS_WORKER_DATABASE_URL and a local-only SAAS_JWT_SECRET.
// The seed supplies saas.local_simulation_directory(), a no-argument function with
// tenant_slug, tenant_id, integration_id, account_id, line_id, meta_app_id, meta_waba_id,
// and phone_number_id columns. Grant only EXECUTE to nexo_runtime, not underlying reads.
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

const historicalOrigin = 'http://127.0.0.1:13000';
const database = 'nexo_phase01_saas_dev';
const cluster = 'nexo-saas-local';
const port = 8001;

function localDatabaseUrl(env, setting, role) {
  const error = () => new Error(`${setting} must target the pinned local database as ${role}`);
  let url;
  try {
    url = new URL(env[setting]);
  } catch {
    throw error();
  }
  if (url.protocol !== 'postgresql:' || url.hostname !== 'postgres' || url.port !== '5432' ||
      url.pathname !== `/${database}` || url.username !== role || !url.password || url.hash ||
      url.search !== '?schema=saas') {
    throw error();
  }
  // Reconstruct the DSN, allowing no alternate host, socket, schema or Prisma transport.
  return `postgresql://${role}:${url.password}@postgres:5432/${database}?schema=saas&connect_timeout=3&sslmode=disable`;
}

function settings(env) {
  if (env.NODE_ENV !== 'development') throw new Error('NODE_ENV must be development');
  if (env.PUBSUB_EMULATOR_HOST !== '127.0.0.1:8680') {
    throw new Error('PUBSUB_EMULATOR_HOST must be 127.0.0.1:8680');
  }
  const development = env.NEXO_DEV_ORIGIN !== undefined;
  const origin = new URL(env.NEXO_DEV_ORIGIN ?? historicalOrigin);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.pathname !== '/' ||
      origin.username || origin.password || origin.search || origin.hash) {
    throw new Error('The simulation requires an HTTP loopback origin');
  }
  const webOrigin = origin.origin;
  if (env.SAAS_WEB_ORIGIN !== undefined && env.SAAS_WEB_ORIGIN !== webOrigin) {
    throw new Error(`SAAS_WEB_ORIGIN must be ${webOrigin}`);
  }
  if (!env.SAAS_JWT_SECRET || env.SAAS_JWT_SECRET.length < 32) {
    throw new Error('SAAS_JWT_SECRET must contain at least 32 characters');
  }
  return {
    jwtSecret: env.SAAS_JWT_SECRET,
    development,
    webOrigin,
    platformUrl: development ? localDatabaseUrl(env, 'SAAS_PLATFORM_DATABASE_URL', 'nexo_platform') : undefined,
    runtimeUrl: localDatabaseUrl(env, 'SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime'),
    workerUrl: localDatabaseUrl(env, 'SAAS_WORKER_DATABASE_URL', 'nexo_worker'),
  };
}

// External IDs and callback signing keys are public, disposable fixture values.
// Internal UUIDs are resolved once from local seed data; PostgreSQL still authorizes every write.
const fixtures = {
  'company-a': { app: '99000101', waba: '99000102', phones: ['99000103'] },
  'company-b': { app: '99000201', waba: '99000202', phones: ['99000203', '99000204'] },
};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function createFixtureDirectory(rows) {
  const reject = () => { throw new Error('Local simulation fixture directory rejected'); };
  const tenants = new Map();
  const lineIds = new Set();
  for (const row of rows) {
    const { tenant_slug, tenant_id, integration_id, account_id, line_id,
      meta_app_id, meta_waba_id, phone_number_id } = row;
    const fixture = Object.hasOwn(fixtures, tenant_slug) ? fixtures[tenant_slug] : undefined;
    if (!fixture || fixture.app !== meta_app_id || fixture.waba !== meta_waba_id ||
        !fixture.phones.includes(phone_number_id) || lineIds.has(line_id) ||
        ![tenant_id, integration_id, account_id, line_id].every((value) => uuid.test(value))) reject();
    lineIds.add(line_id);
    const owner = { tenantId: tenant_id, integrationId: integration_id, metaAppId: meta_app_id };
    const waba = { ...owner, wabaId: account_id, metaWabaId: meta_waba_id, status: 'active' };
    const callbackId = `local-sim-${tenant_slug}`;
    const entry = tenants.get(tenant_slug) ?? {
      authority: { ...owner, callbackId, tenantStatus: 'active', integrationStatus: 'active',
        appSecret: `nexo-local-fixture-only-${tenant_slug}` },
      waba,
      lines: new Map(),
    };
    if (entry.waba.tenantId !== tenant_id || entry.waba.integrationId !== integration_id ||
        entry.waba.wabaId !== account_id || entry.lines.has(phone_number_id)) reject();
    entry.lines.set(phone_number_id, { ...owner, wabaId: account_id, lineId: line_id,
      phoneNumberId: phone_number_id, status: 'active' });
    tenants.set(tenant_slug, entry);
  }

  // The database directory only returns active lines. Deactivation must not
  // prevent the remaining tenants, or the core API with no lines, from starting.
  const entries = [...tenants.values()];
  if (['tenantId', 'integrationId', 'wabaId'].some((key) =>
    new Set(entries.map(({ waba }) => waba[key])).size !== entries.length)) reject();

  const matchesWaba = (waba, scope) => waba.tenantId === scope.tenantId &&
    waba.integrationId === scope.integrationId && waba.metaAppId === scope.metaAppId &&
    waba.metaWabaId === scope.metaWabaId;
  return {
    findAuthorities: (id) => entries.filter(({ authority }) => authority.callbackId === id)
      .map(({ authority }) => authority),
    findWabas: (scope) => entries.filter(({ waba }) => matchesWaba(waba, scope)).map(({ waba }) => waba),
    findLines: (scope) => entries.flatMap(({ waba, lines }) => {
      const line = matchesWaba(waba, scope) && waba.wabaId === scope.wabaId && lines.get(scope.phoneNumberId);
      return line ? [line] : [];
    }),
  };
}

async function assertLocalIdentity(query, role) {
  const [result] = await query`
    SELECT current_database() = ${database}
      AND current_setting('cluster_name') = ${cluster}
      AND current_setting('server_version_num')::integer BETWEEN 160000 AND 169999
      AND current_user::text = ${role} AND session_user::text = ${role}
      AND rolcanlogin AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
      AND NOT EXISTS (SELECT FROM pg_database WHERE datname = current_database() AND datdba = r.oid)
      AND NOT has_database_privilege(current_user, current_database(), 'CREATE')
      AND NOT has_schema_privilege(current_user, 'saas', 'CREATE')
      AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
      AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspowner = r.oid)
      AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'saas' AND c.relowner = r.oid)
      AND NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'saas' AND p.proowner = r.oid)
      AND NOT has_table_privilege(current_user, 'saas.users', 'SELECT') AS safe
    FROM pg_roles r WHERE r.rolname = current_user
  `;
  if (result?.safe !== true) throw new Error('Local database identity rejected');
}

async function closeHttp(profile) {
  // Socket.IO closes its clients and the attached HTTP server. Bound incomplete HTTP requests.
  const timer = setTimeout(() => profile.server.closeAllConnections(), 6000);
  timer.unref();
  try {
    await profile.io.close();
  } finally {
    clearTimeout(timer);
  }
}

async function run({ runtimeUrl, workerUrl, platformUrl, jwtSecret, webOrigin, development }) {
  let phase = 'loading checkpoint modules';
  let runtime;
  let worker;
  let platform;
  let relay;
  let profile;
  let stopWorkers;
  let stopping = false;
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  const stop = () => {
    stopping = true;
    finish();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const { PrismaClient } = require('@prisma/client');
    const modules = development ? '../src/saas/whatsapp-events' : '../dist/saas/whatsapp-events';
    const { createSimulatedWhatsAppProfile } = require(modules + '/simulation');
    const { simulatedWhatsAppProvider } = require(modules + '/send');
    const { createEmulatedWhatsAppWakeups } = require(modules + '/emulated-wakeups');
    const { createSimulatedWhatsAppWorkerQuery } = require(modules + '/worker-db');
    phase = 'checking local PostgreSQL 16 runtime identity';
    runtime = new PrismaClient({ datasources: { db: { url: runtimeUrl } } });
    const runtimeQuery = createSimulatedWhatsAppWorkerQuery(runtime);
    await assertLocalIdentity(runtimeQuery, 'nexo_runtime');
    if (stopping) return;
    phase = 'checking local PostgreSQL 16 worker identity';
    worker = new PrismaClient({ datasources: { db: { url: workerUrl } } });
    await assertLocalIdentity(createSimulatedWhatsAppWorkerQuery(worker), 'nexo_worker');
    if (platformUrl) {
      phase = 'checking local PostgreSQL 16 platform identity';
      platform = new PrismaClient({ datasources: { db: { url: platformUrl } } });
      await assertLocalIdentity(createSimulatedWhatsAppWorkerQuery(platform), 'nexo_platform');
    }
    if (stopping) return;
    phase = 'reading saas.local_simulation_directory()';
    const directory = createFixtureDirectory(await runtimeQuery`
      SELECT tenant_slug, tenant_id, integration_id, account_id, line_id,
        meta_app_id, meta_waba_id, phone_number_id
      FROM saas.local_simulation_directory() LIMIT 4
    `);
    if (stopping) return;
    phase = 'setting up loopback Pub/Sub wakeups';
    relay = await createEmulatedWhatsAppWakeups(`local-${randomUUID()}`);
    if (stopping) return;
    phase = 'creating the simulated WhatsApp profile';
    profile = await createSimulatedWhatsAppProfile({
      runtime, worker, platform, directory, jwtSecret, webOrigin, wakeups: relay.wakeups,
      provider: simulatedWhatsAppProvider,
      campaigns: development ? true : undefined,
    });
    if (stopping) return;
    phase = 'opening HTTP port 8001';
    // Docker must publish this internal listener only on the host loopback interface.
    const listening = once(profile.server, 'listening');
    profile.server.listen(port, '0.0.0.0');
    await listening;
    profile.server.on('error', () => {
      console.error('SaaS simulation: HTTP listener failed');
      process.exitCode = 1;
      stop();
    });
    if (stopping) return;
    phase = 'starting simulated workers';
    let warned = false;
    stopWorkers = profile.startWorkers(() => {
      if (warned || stopping) return;
      warned = true;
      console.error('SaaS simulation: a worker tick failed; polling continues');
    });
    console.log(`SaaS simulation listening on port ${port}`);
    await finished;
  } catch {
    // Driver errors may contain credentials, so report only the phase, never the exception.
    console.error(`SaaS simulation: startup failed while ${phase}`);
    process.exitCode = 1;
  } finally {
    const cleanup = async (label, close) => {
      try {
        await close();
      } catch {
        console.error(`SaaS simulation: cleanup failed (${label})`);
        process.exitCode = 1;
      }
    };
    if (profile) await cleanup('HTTP and realtime', () => closeHttp(profile));
    if (stopWorkers) await cleanup('workers', stopWorkers);
    if (relay) await cleanup('Pub/Sub', () => relay.close());
    await Promise.all([
      cleanup('runtime database', () => runtime?.$disconnect()),
      cleanup('worker database', () => worker?.$disconnect()),
      cleanup('platform database', () => platform?.$disconnect()),
    ]);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

if (require.main === module) {
  try {
    void run(settings(process.env));
  } catch (error) {
    console.error(`SaaS simulation: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { createFixtureDirectory };
