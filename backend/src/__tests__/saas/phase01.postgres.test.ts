import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';

import { createSaasApp } from '../../saas/app';
import { runInTenant } from '../../saas/context';

function localTestUrl(setting: string): string {
  const url = new URL(process.env[setting] ?? 'invalid-disposable-url');
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/nexo_phase01_saas_test') {
    throw new Error('SaaS integration requires the named loopback disposable test database');
  }
  return url.toString();
}

const runtime = new PrismaClient({
  datasources: { db: { url: localTestUrl('SAAS_RUNTIME_DATABASE_URL') } },
});
const platform = new PrismaClient({
  datasources: { db: { url: localTestUrl('SAAS_PLATFORM_DATABASE_URL') } },
});
const owner = new PrismaClient({
  datasources: { db: { url: localTestUrl('SAAS_TEST_MIGRATOR_DATABASE_URL') } },
});
const app = createSaasApp({
  prisma: runtime,
  platform,
  webOrigin: 'http://127.0.0.1:3000',
  jwtSecret: 'disposable-fixture-secret-not-for-deployment',
  secureCookies: false,
});
const api = '/api/saas';
const fixturePassword = 'nexo-local-fixture-only';
const fixtureA = '10000000-0000-4000-8000-000000000002';
const fixtureShared = '10000000-0000-4000-8000-000000000004';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',
  'base64',
);

async function login(email: string) {
  const result = await request(app)
    .post(api + '/auth/login')
    .send({ email, password: fixturePassword })
    .expect(200);
  return {
    bearer: 'Bearer ' + String(result.body.accessToken),
    cookie: String(result.headers['set-cookie']?.[0]).split(';')[0],
  };
}

let shared: Awaited<ReturnType<typeof login>>;
let restricted: Awaited<ReturnType<typeof login>>;
let ownerA: Awaited<ReturnType<typeof login>>;
let a: string;
let b: string;
const headers = (auth: typeof shared, tenant: string) => ({
  Authorization: auth.bearer,
  'X-Tenant-Id': tenant,
});

beforeAll(async () => {
  const [identity] = await owner.$queryRaw<{ db: string; role: string; cluster: string }[]>`
    SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster
  `;
  expect(identity).toEqual({
    db: 'nexo_phase01_saas_test',
    role: 'nexo_migrator',
    cluster: expect.stringMatching(/^nexo-phase01-/),
  });
  [shared, restricted, ownerA] = await Promise.all([
    login('shared@example.test'),
    login('restricted@example.test'),
    login('owner-a@example.test'),
  ]);
  const companies = await request(app)
    .get(api + '/tenants')
    .set('Authorization', shared.bearer)
    .expect(200);
  expect(companies.body.map((company: { slug: string }) => company.slug)).toEqual([
    'company-a',
    'company-b',
  ]);
  [a, b] = companies.body.map((company: { id: string }) => company.id);
}, 20000);

afterAll(async () => {
  await Promise.all([runtime.$disconnect(), platform.$disconnect(), owner.$disconnect()]);
});

test('selects tenants per request, rejects forged headers, and leaves legacy ingress absent', async () => {
  await request(app)
    .get(api + '/contacts')
    .set('Authorization', shared.bearer)
    .expect(400);
  await request(app)
    .get(api + '/contacts')
    .set(headers(shared, 'invalid'))
    .expect(400);
  await request(app)
    .get(api + '/contacts')
    .set(headers(restricted, b))
    .expect(403);
  const [first, second] = await Promise.all([
    request(app)
      .get(api + '/tenant')
      .set(headers(shared, a))
      .expect(200),
    request(app)
      .get(api + '/tenant')
      .set(headers(shared, b))
      .expect(200),
  ]);
  expect([first.body.id, second.body.id]).toEqual([a, b]);
  expect(first.body.modules.find((item: { slug: string }) => item.slug === 'whatsapp')).toEqual({
    slug: 'whatsapp',
    contracted: true,
    available: false,
  });
  expect(first.body.modules.find((item: { slug: string }) => item.slug === 'ai_agents')).toEqual({
    slug: 'ai_agents',
    contracted: false,
    available: false,
  });
  await request(app).post('/webhook/whatsapp').expect(404);
  await request(app).post('/pubsub/realtime').expect(404);
  await request(app).post('/tasks/batch').expect(404);
  await request(app).get('/socket.io').expect(404);
});

test('rotates refresh tokens and revokes the session on logout', async () => {
  const original = await login('shared@example.test');
  const rotated = await request(app)
    .post(api + '/auth/refresh')
    .set('Cookie', original.cookie)
    .expect(200);
  const cookie = String(rotated.headers['set-cookie']?.[0]).split(';')[0];
  const bearer = 'Bearer ' + String(rotated.body.accessToken);
  await request(app)
    .post(api + '/auth/refresh')
    .set('Cookie', original.cookie)
    .expect(401);
  await request(app)
    .post(api + '/auth/logout')
    .set('Authorization', original.bearer)
    .set('Cookie', cookie)
    .expect(204);
  await request(app)
    .get(api + '/tenants')
    .set('Authorization', bearer)
    .expect(401);
  await request(app)
    .post(api + '/auth/refresh')
    .set('Cookie', cookie)
    .expect(401);
});

test('isolates contacts, phone uniqueness, tags, assignments, writes and pooled reads', async () => {
  const first = await request(app)
    .post(api + '/contacts')
    .set(headers(shared, a))
    .send({ phone: '+521 961 123 4400', name: 'A isolated' })
    .expect(201);
  const second = await request(app)
    .post(api + '/contacts')
    .set(headers(shared, b))
    .send({ phone: '+52 961 123 4400', name: 'B isolated' })
    .expect(201);
  expect(first.body.phone).toBe(second.body.phone);
  await request(app)
    .post(api + '/contacts')
    .set(headers(shared, a))
    .send({ phone: '529611234400' })
    .expect(409);
  await request(app)
    .put(api + '/contacts/' + second.body.id)
    .set(headers(shared, a))
    .send({ name: 'wrong tenant', phone: '529611234402' })
    .expect(404);
  await request(app)
    .delete(api + '/contacts/' + second.body.id)
    .set(headers(shared, a))
    .expect(404);
  await request(app)
    .post(api + '/contacts')
    .set(headers(restricted, a))
    .send({ phone: '529611234403' })
    .expect(403);

  const tagA = await request(app)
    .post(api + '/tags')
    .set(headers(shared, a))
    .send({ name: 'Isolated' })
    .expect(201);
  const tagB = await request(app)
    .post(api + '/tags')
    .set(headers(shared, b))
    .send({ name: 'Isolated' })
    .expect(201);
  await request(app)
    .put(api + '/contacts/' + first.body.id + '/tags/' + tagB.body.id)
    .set(headers(shared, a))
    .expect(404);
  await request(app)
    .put(api + '/contacts/' + first.body.id + '/tags/' + tagA.body.id)
    .set(headers(shared, a))
    .expect(204);

  const onlyA = await request(app)
    .get(api + '/contacts')
    .set(headers(shared, a))
    .expect(200);
  expect(onlyA.body.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: first.body.id,
        tags: [expect.objectContaining({ id: tagA.body.id })],
      }),
    ]),
  );
  expect(onlyA.body.items).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ id: second.body.id })]),
  );
  expect(await runtime.$queryRaw`SELECT id FROM saas.citizens`).toEqual([]);
});

test('blocks suspended tenants, revoked memberships and disabled technical modules', async () => {
  try {
    await owner.$executeRaw`UPDATE saas.tenants SET status = 'suspended' WHERE id = ${b}::uuid`;
    await request(app)
      .get(api + '/tenant')
      .set(headers(shared, b))
      .expect(403);
    await owner.$executeRaw`UPDATE saas.tenant_memberships SET status = 'revoked' WHERE tenant_id = ${a}::uuid AND user_id = ${fixtureShared}::uuid`;
    await request(app)
      .get(api + '/tenant')
      .set(headers(shared, a))
      .expect(403);
    await owner.$executeRaw`UPDATE saas.modules SET technically_available = false WHERE slug = 'crm'`;
    await request(app)
      .get(api + '/contacts')
      .set(headers(ownerA, a))
      .expect(403);
  } finally {
    await owner.$executeRaw`UPDATE saas.tenants SET status = 'active' WHERE id = ${b}::uuid`;
    await owner.$executeRaw`UPDATE saas.tenant_memberships SET status = 'active' WHERE tenant_id = ${a}::uuid AND user_id = ${fixtureShared}::uuid`;
    await owner.$executeRaw`UPDATE saas.modules SET technically_available = true WHERE slug = 'crm'`;
  }
});

test('publishes only public branding and sanitizes images', async () => {
  const publicA = await request(app)
    .get(api + '/public/branding/company-a')
    .expect(200);
  const publicB = await request(app)
    .get(api + '/public/branding/company-b')
    .expect(200);
  expect(publicA.body.appName).toBe('Company A');
  expect(publicB.body.appName).toBe('Company B');
  expect(publicA.body).not.toHaveProperty('tenantId');
  expect(publicA.body).not.toHaveProperty('supportEmail');
  await request(app)
    .get(api + '/public/branding/no-such-company')
    .expect(404);
  const assetRoute = api + '/tenant/branding/assets/logo-light';
  await request(app)
    .put(assetRoute)
    .set(headers(ownerA, a))
    .set('If-Match', publicA.body.version)
    .set('Content-Type', 'image/png')
    .send(Buffer.from('<svg onload="alert(1)">'))
    .expect(400);
  const stored = await request(app)
    .put(assetRoute)
    .set(headers(ownerA, a))
    .set('If-Match', publicA.body.version)
    .set('Content-Type', 'image/png')
    .send(png)
    .expect(200);
  expect(Number(stored.body.version)).toBe(Number(publicA.body.version) + 1);
  await request(app)
    .get(api + '/public/branding/company-a/assets/logo-light')
    .expect('Content-Type', /image\/png/)
    .expect(200);
  await request(app)
    .get(api + '/public/branding/company-b/assets/logo-light')
    .expect(404);
  await request(app).get(assetRoute).set(headers(restricted, b)).expect(403);
});

test('restricts platform provisioning and admits a verified existing identity once', async () => {
  const body = {
    slug: 'invitation-test-co',
    name: 'Invitation Test Co',
    ownerId: fixtureA,
    plan: 'starter',
  };
  await request(app)
    .post(api + '/platform/tenants')
    .set('Authorization', ownerA.bearer)
    .send(body)
    .expect(403);
  const admin = await login('platform@example.test');
  const created = await request(app)
    .post(api + '/platform/tenants')
    .set('Authorization', admin.bearer)
    .send(body)
    .expect(201);
  const invitation = await request(app)
    .post(api + '/tenant/invitations')
    .set(headers(ownerA, created.body.id))
    .send({ email: 'restricted@example.test', role: 'member' })
    .expect(201);
  await request(app)
    .post(api + '/auth/invitations/accept')
    .set('Authorization', restricted.bearer)
    .send({ token: invitation.body.token })
    .expect(404);
  await owner.$executeRaw`UPDATE saas.users SET verified_email = email WHERE email = 'restricted@example.test'`;
  try {
    await request(app)
      .post(api + '/auth/invitations/accept')
      .set('Authorization', restricted.bearer)
      .send({ token: invitation.body.token, email: 'wrong@example.test' })
      .expect(400);
    const accepted = await request(app)
      .post(api + '/auth/invitations/accept')
      .set('Authorization', restricted.bearer)
      .send({ token: invitation.body.token })
      .expect(200);
    expect(accepted.body).toEqual({ tenantId: created.body.id });
    await request(app)
      .post(api + '/auth/invitations/accept')
      .set('Authorization', restricted.bearer)
      .send({ token: invitation.body.token })
      .expect(404);
  } finally {
    await owner.$executeRaw`UPDATE saas.users SET verified_email = NULL WHERE email = 'restricted@example.test'`;
  }
});

test('concurrent owner revocations cannot remove the last active owner', async () => {
  const members = await request(app)
    .get(api + '/tenant/members')
    .set(headers(ownerA, a))
    .expect(200);
  const mainId = members.body.find(
    (member: { email: string }) => member.email === 'owner-a@example.test',
  ).id as string;
  const peerId = members.body.find(
    (member: { email: string }) => member.email === 'shared@example.test',
  ).id as string;
  const roles = await request(app)
    .get(api + '/tenant/roles')
    .set(headers(ownerA, a))
    .expect(200);
  const ownerRole = roles.body.find((role: { slug: string }) => role.slug === 'owner').id as string;
  await request(app)
    .put(api + '/tenant/members/' + peerId + '/roles/' + ownerRole)
    .set(headers(ownerA, a))
    .send({ grant: true })
    .expect(204);
  try {
    const result = await Promise.all([
      request(app)
        .put(api + '/tenant/members/' + mainId + '/status')
        .set(headers(ownerA, a))
        .send({ status: 'revoked' }),
      request(app)
        .put(api + '/tenant/members/' + peerId + '/status')
        .set(headers(shared, a))
        .send({ status: 'revoked' }),
    ]);
    expect(result.map((response) => response.status).sort()).toEqual([204, 409]);
    const [count] = await owner.$queryRaw<{ active: number }[]>`
      SELECT count(*)::integer AS active FROM saas.tenant_memberships m JOIN saas.tenant_member_roles mr
        ON (m.tenant_id, m.id) = (mr.tenant_id, mr.membership_id)
      WHERE m.tenant_id = ${a}::uuid AND mr.role_id = ${ownerRole}::uuid AND m.status = 'active'
    `;
    expect(count?.active).toBe(1);
  } finally {
    await owner.$executeRaw`UPDATE saas.tenant_memberships SET status = 'active' WHERE id IN (${mainId}::uuid, ${peerId}::uuid)`;
    await owner.$executeRaw`DELETE FROM saas.tenant_member_roles WHERE tenant_id = ${a}::uuid AND membership_id = ${peerId}::uuid AND role_id = ${ownerRole}::uuid`;
  }
});

test('filters contacts, paginates and counts without revealing foreign IDs or metadata', async () => {
  const own = await request(app)
    .get(api + '/contacts')
    .set(headers(shared, a))
    .query({ q: 'Company A contact', limit: 1 })
    .expect(200);
  const other = await request(app)
    .get(api + '/contacts')
    .set(headers(shared, b))
    .query({ q: 'Company B contact', limit: 1 })
    .expect(200);
  const foreignId = String(other.body.items[0]?.id);
  expect(own.body).toEqual({
    items: [expect.objectContaining({ name: 'Company A contact' })],
    total: 1,
  });
  expect(other.body.total).toBe(1);
  await request(app)
    .get(api + '/contacts/' + own.body.items[0]?.id)
    .set(headers(shared, a))
    .expect(200);
  await request(app)
    .get(api + '/contacts/' + foreignId)
    .set(headers(shared, a))
    .expect(404);
  const foreignTag = String(other.body.items[0]?.tags[0]?.id);
  const filtered = await request(app)
    .get(api + '/contacts')
    .set(headers(shared, a))
    .query({ tagId: foreignTag })
    .expect(200);
  expect(filtered.body).toEqual({ items: [], total: 0 });
  const noMatch = await request(app)
    .get(api + '/contacts')
    .set(headers(shared, a))
    .query({ q: 'Company B contact' })
    .expect(200);
  expect(noMatch.body).toEqual({ items: [], total: 0 });
  const page = await request(app)
    .get(api + '/contacts')
    .set(headers(shared, a))
    .query({ limit: 1 })
    .expect(200);
  if (page.body.nextCursor) {
    const next = await request(app)
      .get(api + '/contacts')
      .set(headers(shared, a))
      .query({ limit: 1, cursor: page.body.nextCursor })
      .expect(200);
    expect(next.body.total).toBe(page.body.total);
    expect(next.body.items[0]?.id).not.toBe(page.body.items[0]?.id);
  }
});

test('rolls back an interrupted tenant unit and leaves reused runtime connections restrictive', async () => {
  const [session] = await runtime.$queryRaw<{ session_id: string; user_id: string }[]>`
    SELECT * FROM saas.open_session('shared@example.test', ${fixturePassword},
      decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex'), now() + interval '1 day')
  `;
  if (!session) throw new Error('Missing fixture session');
  const phone = '529611234444';
  await expect(
    runInTenant(
      runtime,
      { userId: session.user_id, sessionId: session.session_id },
      a,
      randomUUID(),
      'contacts.write',
      async (tx) => {
        await tx.$executeRaw`INSERT INTO saas.citizens (tenant_id,phone) VALUES (${a}::uuid,${phone})`;
        throw new Error('fixture abort');
      },
    ),
  ).rejects.toThrow('fixture abort');
  const after = await request(app)
    .get(api + '/contacts')
    .set(headers(shared, a))
    .query({ q: phone })
    .expect(200);
  expect(after.body.total).toBe(0);
  const probes = await Promise.all([
    runtime.$queryRaw`SELECT id FROM saas.citizens`,
    runtime.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('nexo.tenant_id','invalid',true)`;
      return tx.$queryRaw`SELECT id FROM saas.citizens`;
    }),
  ]);
  expect(probes).toEqual([[], []]);
});

test('does not allow concurrent contact creation to exceed the contracted limit', async () => {
  const [quota] = await owner.$queryRaw<{ planId: string; value: bigint; used: bigint }[]>`
    SELECT l.plan_id AS "planId", l.value,
      (SELECT count(*) FROM saas.citizens c WHERE c.tenant_id = ${a}::uuid) AS used
    FROM saas.subscriptions s JOIN saas.plan_limits l ON l.plan_id=s.plan_id
    WHERE s.tenant_id = ${a}::uuid AND l.limit_key = 'contacts'
  `;
  if (!quota) throw new Error('Missing fixture quota');
  try {
    await owner.$executeRaw`UPDATE saas.plan_limits SET value = ${quota.used + 1n}
      WHERE plan_id = ${quota.planId}::uuid AND limit_key = 'contacts'`;
    const responses = await Promise.all(
      ['529611234441', '529611234442'].map((phone) =>
        request(app)
          .post(api + '/contacts')
          .set(headers(shared, a))
          .send({ phone }),
      ),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
  } finally {
    await owner.$executeRaw`UPDATE saas.plan_limits SET value = ${quota.value}
      WHERE plan_id = ${quota.planId}::uuid AND limit_key = 'contacts'`;
  }
});

test('rejects expired, revoked, misaddressed and concurrently replayed invitations', async () => {
  const first = await request(app)
    .post(api + '/tenant/invitations')
    .set(headers(ownerA, b))
    .send({ email: 'another@example.test', role: 'member' })
    .expect(403);
  expect(first.body).not.toHaveProperty('token');
  const ownerB = await login('owner-b@example.test');
  await owner.$executeRaw`UPDATE saas.users SET verified_email = email WHERE email = 'owner-a@example.test'`;
  try {
    for (const status of ['expired', 'revoked'] as const) {
      const invitation = await request(app)
        .post(api + '/tenant/invitations')
        .set(headers(ownerB, b))
        .send({ email: 'owner-a@example.test', role: 'member' })
        .expect(201);
      if (status === 'expired') {
        await owner.$executeRaw`UPDATE saas.tenant_invitations SET expires_at = now() - interval '1 second'
        WHERE id = ${String(invitation.body.id)}::uuid`;
      } else {
        await owner.$executeRaw`UPDATE saas.tenant_invitations SET status='revoked' WHERE id = ${String(invitation.body.id)}::uuid`;
      }
      await request(app)
        .post(api + '/auth/invitations/accept')
        .set('Authorization', ownerA.bearer)
        .send({ token: invitation.body.token })
        .expect(404);
      await owner.$executeRaw`UPDATE saas.tenant_invitations SET status='revoked' WHERE id = ${String(invitation.body.id)}::uuid`;
    }
    const invitation = await request(app)
      .post(api + '/tenant/invitations')
      .set(headers(ownerB, b))
      .send({ email: 'owner-a@example.test', role: 'member' })
      .expect(201);
    const [stored] = await owner.$queryRaw<{ token: string }[]>`
    SELECT encode(token_hash,'hex') AS token FROM saas.tenant_invitations WHERE id = ${String(invitation.body.id)}::uuid
  `;
    expect(stored?.token).toBe(
      createHash('sha256').update(String(invitation.body.token)).digest('hex'),
    );
    await request(app)
      .post(api + '/auth/invitations/accept')
      .set('Authorization', shared.bearer)
      .send({ token: invitation.body.token })
      .expect(404);
    const results = await Promise.all(
      Array.from({ length: 2 }, () =>
        request(app)
          .post(api + '/auth/invitations/accept')
          .set('Authorization', ownerA.bearer)
          .send({ token: invitation.body.token }),
      ),
    );
    expect(results.filter((response) => response.status === 200)).toHaveLength(1);
    expect(results.filter((response) => [404, 409].includes(response.status))).toHaveLength(1);
    await request(app)
      .post(api + '/auth/invitations/accept')
      .set('Authorization', ownerA.bearer)
      .send({ token: invitation.body.token })
      .expect(404);
  } finally {
    await owner.$executeRaw`UPDATE saas.users SET verified_email = NULL WHERE email = 'owner-a@example.test'`;
  }
});
