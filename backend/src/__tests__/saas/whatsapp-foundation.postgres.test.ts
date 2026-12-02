import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createSaasApp } from '../../saas/app';

function disposableUrl(setting: string, role: string) {
  const url = new URL(process.env[setting] ?? 'invalid-disposable-url');
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/nexo_phase01_saas_test' ||
    url.username !== role
  ) {
    throw new Error('Expected a named disposable SaaS fixture database and role');
  }
  return url.toString();
}

const prisma = new PrismaClient({
  datasources: { db: { url: disposableUrl('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime') } },
});
const migrator = new PrismaClient({
  datasources: { db: { url: disposableUrl('SAAS_TEST_MIGRATOR_DATABASE_URL', 'nexo_migrator') } },
});
const app = createSaasApp({
  prisma,
  webOrigin: 'http://127.0.0.1:3000',
  jwtSecret: 'whatsapp-foundation-fixture-not-for-deployment',
  secureCookies: false,
  whatsappCredentialKey: Buffer.alloc(32, 37),
});
const api = '/api/saas';
const base = api + '/whatsapp';
let tenantA: string;
let tenantB: string;
let bearer: string;
let restricted: string;
const headers = (tenant: string, auth = bearer) => ({
  Authorization: auth,
  'X-Tenant-Id': tenant,
});

async function signIn(email: string) {
  const { body } = await request(app)
    .post(api + '/auth/login')
    .send({ email, password: 'nexo-local-fixture-only' })
    .expect(200);
  return 'Bearer ' + String(body.accessToken);
}

beforeAll(async () => {
  const [db] = await migrator.$queryRaw<{ role: string; cluster: string }[]>`
    SELECT current_user AS role, current_setting('cluster_name') AS cluster
  `;
  expect(db).toEqual({ role: 'nexo_migrator', cluster: expect.stringMatching(/^nexo-phase01-/) });
  [bearer, restricted] = await Promise.all([
    signIn('shared@example.test'),
    signIn('restricted@example.test'),
  ]);
  const { body } = await request(app)
    .get(api + '/tenants')
    .set('Authorization', bearer)
    .expect(200);
  [tenantA, tenantB] = body.map(({ id }: { id: string }) => id);
}, 20000);

afterAll(async () => Promise.all([prisma.$disconnect(), migrator.$disconnect()]));

test('requires the underlying WhatsApp subscription even when the administrative plan entry is still enabled', async () => {
  const setContracted = (enabled: boolean) => migrator.$executeRaw`
    UPDATE saas.plan_modules SET enabled = ${enabled}
    WHERE module_slug = 'whatsapp' AND plan_id = (
      SELECT plan_id FROM saas.subscriptions WHERE tenant_id = ${tenantA}::uuid
        AND status IN ('active', 'trialing')
    )
  `;
  await request(app).get(base).set(headers(tenantA)).expect(200);
  expect(await setContracted(false)).toBe(1);
  try {
    await request(app).get(base).set(headers(tenantA)).expect(403);
    await request(app).get(base).set(headers(tenantB)).expect(200);
  } finally {
    expect(await setContracted(true)).toBe(1);
  }
});

test('isolates trusted multi-line ownership, serializes quota, and audits secret rotation', async () => {
  const before = await request(app).get(base).set(headers(tenantA)).expect(200);
  expect(before.body).toMatchObject({ operational: false, quota: { limit: '1', active: '0' } });
  await request(app).get(base).set('Authorization', bearer).expect(400);
  await request(app).get(base).set(headers(tenantA, restricted)).expect(403);
  await request(app).get(base).set(headers(tenantB, restricted)).expect(403);
  await request(app).get(base).set(headers(tenantA, '')).expect(401);

  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id) VALUES
      ('app', '91001', ${tenantA}::uuid), ('app', '92001', ${tenantB}::uuid)
  `;
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id) VALUES
      ('waba', '91002', ${tenantA}::uuid, 'app', '91001'),
      ('waba', '92002', ${tenantB}::uuid, 'app', '92001'),
      ('waba', '92003', ${tenantB}::uuid, 'app', '92001'),
      ('phone', '91100', ${tenantA}::uuid, 'waba', '91002'),
      ('phone', '91101', ${tenantA}::uuid, 'waba', '91002'),
      ('phone', '92100', ${tenantB}::uuid, 'waba', '92002'),
      ('phone', '92101', ${tenantB}::uuid, 'waba', '92002'),
      ('phone', '92102', ${tenantB}::uuid, 'waba', '92003')
  `;

  const integrate = (tenant: string, metaAppId: string) =>
    request(app)
      .post(base + '/integrations')
      .set(headers(tenant))
      .send({ metaAppId, name: 'Meta app' });
  await integrate(tenantB, '91001').expect(404); // foreign and unknown IDs have the same outcome
  await integrate(tenantB, '99999').expect(404);
  const a = (await integrate(tenantA, '91001').expect(201)).body.id as string;
  const b = (await integrate(tenantB, '92001').expect(201)).body.id as string;

  const account = (tenant: string, integrationId: string, wabaId: string) =>
    request(app)
      .post(base + '/accounts')
      .set(headers(tenant))
      .send({ integrationId, wabaId });
  await account(tenantA, b, '91002').expect(404);
  await account(tenantA, a, '92002').expect(404);
  const wa = (await account(tenantA, a, '91002').expect(201)).body.id as string;
  const wb = (await account(tenantB, b, '92002').expect(201)).body.id as string;
  const wc = (await account(tenantB, b, '92003').expect(201)).body.id as string;

  const register = (tenant: string, accountId: string, phoneNumberId: string) =>
    request(app)
      .post(base + '/lines')
      .set(headers(tenant))
      .send({ accountId, phoneNumberId, name: 'Front desk' });
  const edit = (tenant: string, id: string, fields: Record<string, unknown>) =>
    request(app)
      .patch(base + '/lines/' + id)
      .set(headers(tenant))
      .send(fields);
  await register(tenantB, wa, '92100').expect(404);
  await register(tenantB, wb, '91100').expect(404);
  await register(tenantB, wc, '92100').expect(404);
  const contested = await Promise.all([
    register(tenantA, wa, '91100'),
    register(tenantA, wa, '91101'),
  ]);
  expect(contested.map((result) => result.status).sort()).toEqual([201, 409]);
  const first = contested.find((result) => result.status === 201)?.body.id as string;
  await edit(tenantA, first, { isDefault: true }).expect(204);
  await edit(tenantA, first, { enabled: false }).expect(204);
  const secondNumber = contested[0]?.status === 201 ? '91101' : '91100';
  const second = (await register(tenantA, wa, secondNumber).expect(201)).body.id as string;
  await edit(tenantA, first, { enabled: true }).expect(409);
  await edit(tenantA, second, {
    name: 'Support',
    displayPhone: '+525511112222',
    isDefault: true,
  }).expect(204);
  await edit(tenantA, second, { tenantId: tenantB }).expect(400);

  const foreign = (await register(tenantB, wb, '92100').expect(201)).body.id as string;
  const other = (await register(tenantB, wb, '92101').expect(201)).body.id as string;
  await register(tenantB, wc, '92102').expect(201);
  await register(tenantB, wb, '92100').expect(409);
  await edit(tenantA, foreign, { name: 'Cross tenant' }).expect(404);
  await edit(tenantB, foreign, { isDefault: true }).expect(204);
  const defaults = await Promise.all([
    edit(tenantB, foreign, { isDefault: true }),
    edit(tenantB, other, { isDefault: true }),
  ]);
  expect(defaults.map((result) => result.status)).toEqual([204, 204]);

  const secrets = {
    appSecret: 'demo-app-secret',
    accessToken: 'demo-access-token',
    verifyToken: 'demo-verify-token',
  };
  const rotate = (tenant: string, integrationId: string, input = secrets) =>
    request(app)
      .put(base + '/integrations/' + integrationId + '/credentials')
      .set(headers(tenant))
      .send(input);
  await rotate(tenantB, a).expect(404);
  await rotate(tenantA, a).expect(204);
  const rotated = { ...secrets, appSecret: 'fixture-replaced-app-secret' };
  await rotate(tenantA, a, rotated).expect(204);
  const [ciphertext] = await migrator.$queryRaw<{ encrypted: Buffer }[]>`
    SELECT encrypted FROM saas.whatsapp_credentials WHERE integration_id = ${a}::uuid AND kind = 'app_secret'
  `;
  if (!ciphertext) throw new Error('Expected encrypted credential storage');
  expect(Buffer.from(ciphertext.encrypted).includes(Buffer.from(rotated.appSecret))).toBe(false);
  const [grants] = await prisma.$queryRaw<{ secret: boolean; table: boolean; lines: number }[]>`
    SELECT has_table_privilege(current_user,'saas.whatsapp_credentials','SELECT') AS secret,
      has_table_privilege(current_user,'saas.whatsapp_asset_claims','SELECT') AS "table",
      (SELECT count(*)::int FROM saas.whatsapp_lines) AS lines
  `;
  expect(grants).toEqual({ secret: false, table: false, lines: 0 });
  const [stateA, stateB] = await Promise.all([
    request(app).get(base).set(headers(tenantA)).expect(200),
    request(app).get(base).set(headers(tenantB)).expect(200),
  ]);
  expect(stateA.body.integrations).toEqual([
    expect.objectContaining({
      id: a,
      credentialsConfigured: true,
      providerValidation: 'not_verified',
    }),
  ]);
  for (const secret of [...Object.values(secrets), ...Object.values(rotated)]) {
    expect(stateA.text).not.toContain(secret);
  }
  expect(stateA.body.lines).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: first, enabled: false, isDefault: false }),
      expect.objectContaining({ id: second, enabled: true, isDefault: true, name: 'Support' }),
    ]),
  );
  expect(stateA.body.lines).toHaveLength(2);
  expect(stateB.body.lines).toHaveLength(3);
  expect(
    stateB.body.lines.filter(({ isDefault }: { isDefault: boolean }) => isDefault),
  ).toHaveLength(1);
  const [audit] = await migrator.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM saas.tenant_audit_events
    WHERE target_id = ${a}::uuid AND action = 'whatsapp.credentials.rotate' AND tenant_id = ${tenantA}::uuid
  `;
  expect(audit?.count).toBe(2);
  await request(app)
    .post(api + '/whatsapp/webhook')
    .expect(404);
  await request(app)
    .post(api + '/whatsapp/send')
    .set(headers(tenantA))
    .expect(404);
  await request(app)
    .get(api + '/conversations')
    .set(headers(tenantA))
    .expect(404);
}, 45000);
