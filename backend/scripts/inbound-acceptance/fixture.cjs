// Composes the existing receive-only Express routes, not the production SaaS bootstrap.
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const path = require('node:path');

const fixture = {
  callbackId: '00000000-0000-4000-8000-000000000001',
  errorId: '00000000-0000-4000-8000-000000000002',
  sender: '525512345678',
  metaWabaId: '202',
  phoneNumberId: '303',
  signedText: 'Texto local: ñ',
  appSecret: 'dry-local-signing-key-not-for-use',
  evidence: '/__fixture/evidence',
};
module.exports = fixture;

async function main() {
  const database = process.env.DRY_DB;
  assert.ok(database === 'postgresql://fixture:fixture_only@127.0.0.1:5432/nexo_inbound_dry?connection_limit=1');
  assert.ok(/^nexo-inbound-dry-pg-[a-f0-9]{16}$/.test(process.env.DRY_CLUSTER ?? ''));
  assert.ok(process.env.PUBSUB_EMULATOR_HOST === '127.0.0.1:8680' && process.env.NODE_ENV === 'test');
  const verifyToken = process.env.DRY_VERIFY_TOKEN;
  assert.ok(/^dry-verify-[a-f0-9]{32}\+:\/$/.test(verifyToken ?? ''));

  const workspace = path.resolve(__dirname, '..');
  const fromBackend = createRequire(path.join(workspace, 'package.json'));
  fromBackend('ts-node/register/transpile-only');
  const { PrismaClient } = fromBackend('@prisma/client');
  const { createSaasApp } = fromBackend('./src/saas/app');
  const { createEmulatedWhatsAppWakeups } = fromBackend('./src/saas/whatsapp-events/emulated-wakeups');
  const db = new PrismaClient({ datasources: { db: { url: database } } });
  let broker;
  try {
    const [identity] = await db.$queryRaw`SELECT current_setting('cluster_name') AS cluster,
      current_database() AS db, current_user AS role, host(inet_server_addr()) AS host`;
    assert.ok(identity.cluster === process.env.DRY_CLUSTER && identity.db === 'nexo_inbound_dry' &&
      identity.role === 'fixture' && identity.host === '127.0.0.1');
    // This one-session journal is not the SaaS schema. No migrations or grants run.
    await db.$executeRaw`CREATE TEMP TABLE dry_inbound_journal (external_id text PRIMARY KEY, body text NOT NULL)`;

    for (let attempt = 0; ; attempt++) {
      try {
        broker = await createEmulatedWhatsAppWakeups(process.env.DRY_CLUSTER.replace('nexo-inbound-dry-pg-', 'dry-'));
        break;
      } catch (error) {
        if (attempt === 29) throw error;
        await delay(500);
      }
    }
    let wakeups = 0;
    let wakeAttempts = 0;
    broker.wakeups.listen(() => { wakeups++; });

    const { callbackId, sender, metaWabaId, phoneNumberId, appSecret } = fixture;
    const owner = { tenantId: 'dry-tenant', integrationId: callbackId, metaAppId: '101' };
    const authority = { ...owner, callbackId, tenantStatus: 'active', integrationStatus: 'active', appSecret };
    const waba = { ...owner, wabaId: 'dry-waba', metaWabaId, status: 'active' };
    const line = { ...waba, lineId: 'dry-line', phoneNumberId };
    const ownerMatches = (scope) => Object.keys(owner).every((key) => scope[key] === owner[key]);
    const snapshot = {
      directory: {
        findAuthorities: (id) => id === callbackId ? [authority] : [],
        findWabas: (scope) => ownerMatches(scope) && scope.metaWabaId === metaWabaId ? [waba] : [],
        findLines: (scope) => ownerMatches(scope) && scope.wabaId === waba.wabaId &&
          scope.phoneNumberId === phoneNumberId ? [line] : [],
      },
      verifyToken, verificationEnabled: true, receptionConfigured: true,
      inboundSenders: [sender], ingressSuspended: false,
    };
    const app = createSaasApp({
      prisma: db, jwtSecret: 'fixture-only-dry-local-jwt-secret',
      webOrigin: 'https://127.0.0.1', secureCookies: true,
      receiveOnlyWhatsAppIngress: {
        async load(id) {
          if (id === fixture.errorId) {
            // An unexpected exception after lookup exercises the real 500 logger, including its
            // refusal to print error details. The error contains only this run's synthetic marker.
            return Object.defineProperty({ ...snapshot }, 'verifyToken', {
              get() { throw new Error(`fixture-only failure ${verifyToken}`); },
            });
          }
          return id === callbackId ? snapshot : undefined;
        },
        async persist(events) {
          await db.$transaction(async (tx) => {
            for (const event of events) {
              assert.ok(event.kind === 'message' && event.messageType === 'text');
              await tx.$executeRaw`INSERT INTO dry_inbound_journal (external_id, body) VALUES (${event.externalId}, ${event.body})`;
            }
          });
        },
        async wake() {
          wakeAttempts++;
          await broker.wakeups.publish();
        },
      },
    });
    let requests = 0;
    let unexpectedHeaders = 0;
    const server = http.createServer(async (req, res) => {
      if (req.method === 'GET' && req.url === fixture.evidence) {
        try {
          const rows = await db.$queryRaw`SELECT external_id AS id, body FROM dry_inbound_journal ORDER BY external_id`;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ rows, wakeAttempts, wakeups, requests, unexpectedHeaders }));
        } catch { res.writeHead(500).end(); }
        return;
      }
      if (req.url?.startsWith('/api/saas/webhooks/whatsapp/')) {
        requests++;
        if (['cookie', 'authorization', 'forwarded', 'x-forwarded-for', 'x-dry-extra', 'x-dry-hop']
          .some((name) => req.headers[name] !== undefined) || req.headers.host !== `127.0.0.1:${server.address().port}`) {
          unexpectedHeaders++;
        }
      }
      app(req, res);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    console.log('app fixture ready: receive-only handlers; PostgreSQL temp journal; Pub/Sub emulator');
    process.send({ port: server.address().port });
    await once(process, 'message');
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  } finally {
    try { await broker?.close(); } finally { await db.$disconnect(); }
    process.disconnect();
  }
}

if (require.main === module) main().catch(() => {
  console.error('app fixture startup or cleanup failed');
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
