const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const launcher = path.join(__dirname, 'simulation.cjs');
const runtimeUrl = 'postgresql://nexo_runtime:fixture@postgres:5432/nexo_phase01_saas_dev?schema=saas';
const env = {
  NODE_ENV: 'development',
  PUBSUB_EMULATOR_HOST: '127.0.0.1:8680',
  SAAS_JWT_SECRET: 'fixture-only-jwt-secret-never-use-outside-test',
  SAAS_RUNTIME_DATABASE_URL: runtimeUrl,
  SAAS_WORKER_DATABASE_URL: runtimeUrl.replace('nexo_runtime', 'nexo_worker'),
};

test('rejects nonlocal startup settings before loading backend modules or opening connections', () => {
  const cases = [
    [{ NODE_ENV: 'production' }, 'NODE_ENV must be development'],
    [{ NODE_ENV: '' }, 'NODE_ENV must be development'],
    [{ PUBSUB_EMULATOR_HOST: 'localhost:8680' }, 'PUBSUB_EMULATOR_HOST must be 127.0.0.1:8680'],
    [{ PUBSUB_EMULATOR_HOST: '127.0.0.1:8681' }, 'PUBSUB_EMULATOR_HOST must be 127.0.0.1:8680'],
    [{ SAAS_WEB_ORIGIN: 'http://localhost:13000' }, 'SAAS_WEB_ORIGIN must be http://127.0.0.1:13000'],
    [{ SAAS_JWT_SECRET: '' }, 'SAAS_JWT_SECRET must contain at least 32 characters'],
    ...['', runtimeUrl.replace('@postgres:', '@localhost:'), runtimeUrl.replace(':5432/', ':6432/'),
      runtimeUrl.replace('saas_dev', 'saas_test'), runtimeUrl.replace('postgresql:', 'prisma:'),
      `${runtimeUrl}&host=localhost`, runtimeUrl.replace('schema=saas', 'schema=public')]
      .map((url) => [{ SAAS_RUNTIME_DATABASE_URL: url }, 'SAAS_RUNTIME_DATABASE_URL must target the pinned local database as nexo_runtime']),
    [{ SAAS_WORKER_DATABASE_URL: runtimeUrl }, 'SAAS_WORKER_DATABASE_URL must target the pinned local database as nexo_worker'],
  ];
  for (const [overrides, message] of cases) {
    const result = spawnSync(process.execPath, [launcher], {
      env: { ...env, ...overrides }, encoding: 'utf8', timeout: 2000,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, `SaaS simulation: ${message}\n`);
  }
});

const id = (n) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const starter = {
  tenant_slug: 'company-a', tenant_id: id(1), integration_id: id(2), account_id: id(3), line_id: id(4),
  meta_app_id: '99000101', meta_waba_id: '99000102', phone_number_id: '99000103',
};
const pro = {
  tenant_slug: 'company-b', tenant_id: id(5), integration_id: id(6), account_id: id(7), line_id: id(8),
  meta_app_id: '99000201', meta_waba_id: '99000202', phone_number_id: '99000203',
};
const proSecond = { ...pro, line_id: id(9), phone_number_id: '99000204' };

test('routes only fixed callback, account and line scopes for every active fixture subset', async (t) => {
  const { createFixtureDirectory } = require(launcher);
  const subsets = [[starter, pro, proSecond], [starter, pro], [starter, proSecond],
    [pro, proSecond], [starter], [pro], [proSecond], []];
  for (const activeRows of subsets) {
    const phones = activeRows.map(({ phone_number_id }) => phone_number_id).join(', ');
    await t.test(phones || 'no active lines', () => {
      const directory = createFixtureDirectory(activeRows);
      assert.deepEqual(directory.findAuthorities('unknown'), []);
      for (const rows of [[starter], [pro, proSecond]]) {
        const [{ tenant_slug, tenant_id, integration_id, meta_app_id, meta_waba_id, account_id }] = rows;
        const owner = { tenantId: tenant_id, integrationId: integration_id, metaAppId: meta_app_id };
        const waba = { ...owner, metaWabaId: meta_waba_id };
        const callbackId = `local-sim-${tenant_slug}`;
        const active = rows.some((row) => activeRows.includes(row));
        assert.deepEqual(directory.findAuthorities(callbackId), active ? [{
          ...owner, callbackId, tenantStatus: 'active', integrationStatus: 'active',
          appSecret: `nexo-local-fixture-only-${tenant_slug}`,
        }] : []);
        assert.deepEqual(directory.findWabas(waba), active ? [{ ...waba, wabaId: account_id, status: 'active' }] : []);
        assert.deepEqual(directory.findWabas({ ...waba, tenantId: id(0) }), []);
        for (const row of rows) {
          const line = { ...waba, wabaId: account_id, phoneNumberId: row.phone_number_id };
          assert.deepEqual(directory.findLines(line), activeRows.includes(row) ? [{
            ...owner, wabaId: account_id, lineId: row.line_id, phoneNumberId: row.phone_number_id, status: 'active',
          }] : []);
          assert.deepEqual(directory.findLines({ ...line, metaWabaId: '99000000' }), []);
          assert.deepEqual(directory.findLines({ ...line, wabaId: id(0) }), []);
        }
        assert.deepEqual(directory.findLines({ ...waba, wabaId: account_id, phoneNumberId: '99000000' }), []);
      }
    });
  }
});

test('rejects ambiguous or non-fixture directory rows before serving, including sparse data', () => {
  const { createFixtureDirectory } = require(launcher);
  for (const rows of [[starter, pro, pro], [proSecond, { ...proSecond, line_id: id(0) }],
    [starter, pro, { ...proSecond, account_id: id(0) }],
    [starter, { ...proSecond, tenant_id: starter.tenant_id }],
    [starter, { ...proSecond, integration_id: starter.integration_id }],
    [starter, { ...proSecond, account_id: starter.account_id }],
    [starter, { ...proSecond, line_id: starter.line_id }],
    [{ ...starter, phone_number_id: proSecond.phone_number_id }],
    [{ ...pro, meta_app_id: '42' }], [{ ...pro, meta_waba_id: starter.meta_waba_id }],
    [{ ...pro, line_id: 'not-a-uuid' }], [{ ...pro, tenant_slug: 'another-company' }]]) {
    assert.throws(() => createFixtureDirectory(rows), { message: 'Local simulation fixture directory rejected' });
  }
});
