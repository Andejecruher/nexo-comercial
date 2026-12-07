const assert = require('node:assert/strict');
const { createHmac, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { createFixtureDirectory } = require('../saas-local/simulation.cjs');

const backend = resolve(__dirname, '../../backend');
process.chdir(backend);
const dependency = createRequire(resolve(backend, 'package.json'));
dependency('ts-node/register/transpile-only');
const { PrismaClient } = dependency('@prisma/client');
const { createSimulatedWhatsAppProfile } = dependency('./src/saas/whatsapp-events/simulation');

function localClient(setting, role) {
  const url = new URL(process.env[setting]);
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.username, role);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/nexo_phase01_saas_dev');
  assert.equal(url.searchParams.get('schema'), 'saas');
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

test('campaigns use tenant RLS, idempotency, the simulation worker and revocable sessions', async () => {
  const runtime = localClient('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime');
  const worker = localClient('SAAS_WORKER_DATABASE_URL', 'nexo_worker');
  const delivered = [];
  let profile;
  try {
    const [identity] = await runtime.$queryRaw`
      SELECT current_setting('cluster_name') = 'nexo-saas-local'
        AND current_user = 'nexo_runtime' AND NOT rolsuper AND NOT rolbypassrls AS safe
      FROM pg_roles WHERE rolname = current_user
    `;
    assert.equal(identity.safe, true);
    const [unscoped] = await runtime.$queryRaw`SELECT count(*)::int AS count FROM saas.whatsapp_campaigns`;
    assert.equal(unscoped.count, 0);
    const directory = createFixtureDirectory(await runtime.$queryRaw`
      SELECT * FROM saas.local_simulation_directory()
    `);
    profile = await createSimulatedWhatsAppProfile({
      runtime, worker, directory, campaigns: true,
      provider: { mode: 'simulation', async send({ jobId }) {
        delivered.push(jobId);
        return { kind: 'accepted', externalId: 'sim-' + jobId };
      } },
      jwtSecret: process.env.NEXO_LOCAL_JWT_SECRET, webOrigin: 'http://127.0.0.1:3000',
    });
    const listening = once(profile.server, 'listening');
    profile.server.listen(0, '127.0.0.1');
    await listening;
    const base = 'http://127.0.0.1:' + profile.server.address().port + '/api/saas';
    async function request(path, { auth, tenant, method, body, key, status = 200 } = {}) {
      const headers = new Headers();
      if (auth) headers.set('Authorization', 'Bearer ' + auth);
      if (tenant) headers.set('X-Tenant-Id', tenant);
      if (key) headers.set('Idempotency-Key', key);
      if (body) headers.set('Content-Type', 'application/json');
      const response = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
      const data = response.status === 204 ? undefined : await response.json();
      assert.equal(response.status, status, path + ' (' + (data?.error ?? 'unexpected status') + ')');
      return data;
    }
    const login = (email, password) => request('/auth/login', { method: 'POST', body: { email, password } });
    const owner = await login('owner-b@example.test', process.env.NEXO_LOCAL_FIXTURE_OWNER_B_PASSWORD);
    const other = await login('owner-a@example.test', process.env.NEXO_LOCAL_FIXTURE_OWNER_A_PASSWORD);
    const b = { auth: owner.accessToken };
    const a = { auth: other.accessToken };
    b.tenant = (await request('/tenants', b))[0].id;
    a.tenant = (await request('/tenants', a))[0].id;
    const [{ id: lineId }] = await request('/whatsapp/campaigns/lines', b);
    const template = await request('/whatsapp/templates', {
      ...b, method: 'POST', status: 201, body: {
        lineId, name: 'Smoke ' + randomUUID(), language: 'es_MX', status: 'approved', body: 'Hola {{name}}',
      },
    });
    assert((await request('/whatsapp/templates?lineId=' + lineId, b)).some(({ id }) => id === template.id));
    const { items: [contact] } = await request('/contacts', b);
    const payload = {
      name: 'Ensayo sintético', purpose: 'Confirmar despacho dentro de la empresa',
      lineId, templateId: template.id, consentConfirmed: true,
      mappings: { name: { mode: 'static', value: 'SaaS' } },
      audience: { source: 'contacts', ids: [contact.id, contact.id] },
    };
    const campaigns = '/whatsapp/campaigns';
    const options = { ...b, method: 'POST', key: randomUUID(), status: 202, body: payload };
    const campaign = await request(campaigns, options);
    assert.deepEqual(await request(campaigns, options), campaign);
    await request(campaigns, { ...options, status: 409, body: { ...payload, name: 'Otro nombre' } });
    const { items: [foreignContact] } = await request('/contacts', a);
    await request(campaigns, {
      ...options, key: randomUUID(), status: 404,
      body: { ...payload, audience: { source: 'contacts', ids: [foreignContact.id] } },
    });
    const path = campaigns + '/' + campaign.id;
    await request(path, { ...a, status: 403 });
    await request(path, { auth: b.auth, tenant: a.tenant, status: 403 });
    await request(path + '/transition', { ...a, method: 'POST', status: 403, body: { action: 'cancel' } });
    await request(path, { ...b, method: 'PUT', body: { ...payload, name: 'Borrador editado' } });
    const document = Buffer.from('%PDF-1.7\n% Local campaign fixture\n');
    async function upload({ auth, tenant }, bytes) {
      const response = await fetch(base + path + '/media', {
        method: 'PUT', body: bytes,
        headers: { Authorization: 'Bearer ' + auth, 'X-Tenant-Id': tenant,
          'Content-Type': 'application/pdf', 'X-File-Name': 'smoke.pdf' },
      });
      return response.status;
    }
    assert.equal(await upload(a, document), 403);
    assert.equal(await upload(b, Buffer.from('not a PDF')), 409);
    assert.equal(await upload(b, document), 204);
    assert.equal((await request(path, b)).media.name, 'smoke.pdf');
    const transition = (id, action, scheduledAt) => request(campaigns + '/' + id + '/transition', {
      ...b, method: 'POST', body: { action, scheduledAt },
    });
    await transition(campaign.id, 'schedule', new Date(Date.now() + 60_000).toISOString());
    await transition(campaign.id, 'pause');
    await profile.pump();
    assert.equal((await request(path, b)).items[0].status, 'pending');
    await transition(campaign.id, 'resume');
    for (let i = 0; i < 4; i++) await profile.pump();
    const result = await request(path, b);
    assert.equal(result.state, 'completed');
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].status, 'accepted');
    assert.equal(result.items[0].receipt, 'sent');
    assert.equal(delivered.length, 1);
    const signedReceipt = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ id: '99000202', changes: [{ field: 'messages', value: {
        messaging_product: 'whatsapp',
        metadata: { phone_number_id: '99000203' },
        statuses: [{ id: 'sim-' + delivered[0], recipient_id: contact.phone, status: 'read',
          timestamp: Math.floor(Date.now() / 1000).toString() }],
      } }] }],
    });
    const signature = 'sha256=' + createHmac('sha256', 'nexo-local-fixture-only-company-b').update(signedReceipt).digest('hex');
    for (let i = 0; i < 2; i++) {
      const receipt = await fetch(base + '/simulation/webhooks/whatsapp/local-sim-company-b', {
        method: 'POST', body: signedReceipt, headers: {
          'Content-Type': 'application/json', 'X-Hub-Signature-256': signature,
        },
      });
      assert.equal(receipt.status, 204);
      await profile.pump();
    }
    assert.equal((await request(path, b)).items[0].receipt, 'read');
    assert.equal(delivered.length, 1);

    const revoked = await request(campaigns, { ...options, key: randomUUID() });
    await transition(revoked.id, 'schedule');
    const loginAgain = await login('owner-b@example.test', process.env.NEXO_LOCAL_FIXTURE_OWNER_B_PASSWORD);
    await request('/auth/logout', { ...b, method: 'POST', status: 204 });
    await profile.pump();
    const cancelled = await request(campaigns + '/' + revoked.id, { ...b, auth: loginAgain.accessToken });
    assert.equal(cancelled.state, 'cancelled');
    assert.equal(cancelled.items[0].status, 'cancelled');
  } finally {
    await profile?.io.close();
    await Promise.all([runtime.$disconnect(), worker.$disconnect()]);
  }
});
