import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import request from 'supertest';

import { createSaasApp } from '../../saas/app';

function testUrl(setting: string): string {
  const url = new URL(process.env[setting] ?? 'invalid-test-url');
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/nexo_phase01_saas_test') {
    throw new Error('Security probes require the isolated loopback SaaS test database');
  }
  return url.toString();
}

const runtime = new PrismaClient({
  datasources: { db: { url: testUrl('SAAS_RUNTIME_DATABASE_URL') } },
});
const migrator = new PrismaClient({
  datasources: { db: { url: testUrl('SAAS_TEST_MIGRATOR_DATABASE_URL') } },
});
const app = createSaasApp({
  prisma: runtime,
  webOrigin: 'http://127.0.0.1:3000',
  jwtSecret: 'disposable-security-probe-signing-key-only',
  secureCookies: false,
});
const prefix = '/api/saas';
const fixturePassword = 'nexo-local-fixture-only';
const ownerBEmail = 'owner-b@example.test';
const sharedEmail = 'shared@example.test';
const recipientEmail = 'restricted@example.test';

function cookie(headers: Record<string, unknown>): string {
  const values = headers['set-cookie'];
  if (!Array.isArray(values) || typeof values[0] !== 'string')
    throw new Error('Missing test cookie');
  return values[0].split(';')[0];
}

async function login(email: string) {
  const response = await request(app)
    .post(prefix + '/auth/login')
    .send({ email, password: fixturePassword })
    .expect(200);
  return {
    bearer: 'Bearer ' + String(response.body.accessToken),
    cookie: cookie(response.headers),
    userId: String(response.body.userId),
    sessionId: String(response.body.sessionId),
  };
}

async function invite(issuer: string, tenantId: string, email: string, role = 'member') {
  const response = await request(app)
    .post(prefix + '/tenant/invitations')
    .set('Authorization', issuer)
    .set('X-Tenant-Id', tenantId)
    .send({ email, role })
    .expect(201);
  return { id: String(response.body.id), token: String(response.body.token) };
}

const accept = (bearer: string, token: string) =>
  request(app)
    .post(prefix + '/auth/invitations/accept')
    .set('Authorization', bearer)
    .send({ token });

const register = (token: string) =>
  request(app)
    .post(prefix + '/auth/invitations/register')
    .send({ token, password: 'untrusted-fixture-password' });

let companyB: string;
beforeAll(async () => {
  const [identity] = await migrator.$queryRaw<{ role: string; db: string; cluster: string }[]>`
    SELECT current_user AS role, current_database() AS db, current_setting('cluster_name') AS cluster`;
  expect(identity).toEqual({
    role: 'nexo_migrator',
    db: 'nexo_phase01_saas_test',
    cluster: expect.stringMatching(/^nexo-phase01-/),
  });
  const companies = await migrator.$queryRaw<{ id: string; slug: string }[]>`
    SELECT id, slug FROM saas.tenants WHERE slug IN ('company-a','company-b')`;
  companyB = companies.find((item) => item.slug === 'company-b')?.id ?? '';
}, 20000);

afterAll(async () => Promise.all([runtime.$disconnect(), migrator.$disconnect()]));

test('H1 refuses invitation enrollment and leaves global identity and tenant membership unchanged', async () => {
  const issuer = await login(ownerBEmail);
  const email = 'remediation-enrollment@example.test';
  const invitation = await invite(issuer.bearer, companyB, email);
  const response = await register(invitation.token);
  const [state] = await migrator.$queryRaw<{ users: number; members: number; status: string }[]>`
    SELECT (SELECT count(*)::int FROM saas.users WHERE email = ${email}) AS users,
       (SELECT count(*)::int FROM saas.tenant_memberships m JOIN saas.users u ON u.id=m.user_id
        WHERE u.email = ${email}) AS members, status
    FROM saas.tenant_invitations WHERE id=${invitation.id}::uuid`;
  expect({ status: response.status, state }).toEqual({
    status: 403,
    state: { users: 0, members: 0, status: 'pending' },
  });
  expect(response.body).toEqual({ error: 'invitation_registration_unavailable' });
});

function signal() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function blockedBy(pid: number): Promise<void> {
  const deadline = Date.now() + 7000;
  do {
    const [row] = await migrator.$queryRaw<{ observed: boolean }[]>`
      SELECT EXISTS (SELECT FROM pg_stat_activity AS a
       WHERE a.usename='nexo_runtime' AND ${pid}::int = ANY(pg_blocking_pids(a.pid))) AS observed`;
    if (row?.observed) return;
  } while (Date.now() < deadline);
  throw new Error('The acceptance transaction did not reach the observed lock');
}

test.each(['membership', 'assignment', 'permission'] as const)(
  'H2 rejects conflicting invite acceptance and rechecks %s revocation after commit',
  async (target) => {
    const issuer = await login(sharedEmail);
    const recipient = await login(recipientEmail);
    await migrator.$executeRaw`UPDATE saas.users SET verified_email=email WHERE email=${recipientEmail}`;
    const invitation = await invite(issuer.bearer, companyB, recipientEmail);
    const release = signal();
    const entered = signal();
    const writer = migrator.$transaction(
      async (tx) => {
        if (target === 'membership') {
          await tx.$executeRaw`
          UPDATE saas.tenant_memberships SET status='suspended'
          WHERE tenant_id=${companyB}::uuid AND user_id=${issuer.userId}::uuid`;
        } else if (target === 'assignment') {
          await tx.$executeRaw`
          DELETE FROM saas.tenant_member_roles mr USING saas.tenant_memberships m, saas.roles r
          WHERE (mr.tenant_id, mr.membership_id) = (m.tenant_id, m.id)
            AND (mr.tenant_id, mr.role_id) = (r.tenant_id, r.id)
            AND m.tenant_id = ${companyB}::uuid AND m.user_id=${issuer.userId}::uuid AND r.slug='admin'`;
        } else {
          await tx.$executeRaw`
          DELETE FROM saas.role_permissions rp USING saas.roles r
          WHERE r.tenant_id=${companyB}::uuid AND r.slug='admin'
            AND rp.tenant_id=r.tenant_id AND rp.role_id=r.id AND rp.permission_slug='members.invite'`;
        }
        entered.resolve();
        await release.promise;
      },
      { timeout: 12000 },
    );
    try {
      try {
        await entered.promise;
        await accept(recipient.bearer, invitation.token).expect(409);
      } finally {
        release.resolve();
        await writer;
      }
      await accept(recipient.bearer, invitation.token).expect(404);
      const [state] = await migrator.$queryRaw<{ status: string; members: number }[]>`
        SELECT status, (
          SELECT count(*)::int FROM saas.tenant_memberships
          WHERE tenant_id=${companyB}::uuid AND user_id=${recipient.userId}::uuid
        ) AS members FROM saas.tenant_invitations WHERE id=${invitation.id}::uuid`;
      expect(state).toEqual({ status: 'pending', members: 0 });
    } finally {
      await migrator.$executeRaw`
        UPDATE saas.tenant_invitations SET status='revoked' WHERE id=${invitation.id}::uuid`;
      await migrator.$executeRaw`UPDATE saas.users SET verified_email=NULL WHERE email=${recipientEmail}`;
      if (target === 'membership') {
        await migrator.$executeRaw`
          UPDATE saas.tenant_memberships SET status='active'
          WHERE tenant_id=${companyB}::uuid AND user_id=${issuer.userId}::uuid`;
      } else if (target === 'assignment') {
        await migrator.$executeRaw`
          INSERT INTO saas.tenant_member_roles(tenant_id,membership_id,role_id)
          SELECT m.tenant_id,m.id,r.id FROM saas.tenant_memberships m
          JOIN saas.roles r ON r.tenant_id=m.tenant_id
          WHERE m.tenant_id=${companyB}::uuid AND m.user_id=${issuer.userId}::uuid AND r.slug='admin'
          ON CONFLICT DO NOTHING`;
      } else {
        await migrator.$executeRaw`
          INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
          SELECT tenant_id, id, 'members.invite' FROM saas.roles WHERE tenant_id=${companyB}::uuid AND slug='admin'
          ON CONFLICT DO NOTHING`;
      }
    }
  },
  18000,
);

test('H3 revokes the same logical session even after its refresh cookie has rotated', async () => {
  const original = await login(ownerBEmail);
  const independent = await login(ownerBEmail);
  const rotated = await request(app)
    .post(prefix + '/auth/refresh')
    .set('Cookie', original.cookie)
    .expect(200);
  await request(app)
    .post(prefix + '/auth/logout')
    .set('Authorization', original.bearer)
    .set('Cookie', original.cookie)
    .expect(204);
  const response = await request(app)
    .get(prefix + '/tenants')
    .set('Authorization', 'Bearer ' + String(rotated.body.accessToken));
  expect(response.status).toBe(401);
  await request(app)
    .post(prefix + '/auth/refresh')
    .set('Cookie', cookie(rotated.headers))
    .expect(401);
  await request(app)
    .get(prefix + '/tenants')
    .set('Authorization', independent.bearer)
    .expect(200);
});

test.each(['refresh', 'logout'] as const)(
  'H3 orders %s before the overlapping request on the same logical session',
  async (first) => {
    const session = await login(ownerBEmail);
    const other = await login(ownerBEmail);
    const next = randomBytes(32).toString('hex');
    const hash = (value: string) => createHash('sha256').update(value).digest();
    const previous = session.cookie.slice(session.cookie.indexOf('=') + 1);
    const release = signal();
    const entered = signal();
    let blockerPid = 0;
    const writer = migrator.$transaction(
      async (tx) => {
        const [pid] = await tx.$queryRaw<{ id: number }[]>`SELECT pg_backend_pid() AS id`;
        blockerPid = pid?.id ?? 0;
        if (first === 'refresh') {
          const rotated = await tx.$queryRaw<{ session_id: string }[]>`
        SELECT * FROM saas.rotate_session(${hash(previous)}, ${hash(next)}, ${session.userId}::uuid, ${session.sessionId}::uuid)`;
          expect(rotated).toEqual([expect.objectContaining({ session_id: session.sessionId })]);
        } else {
          await tx.$queryRaw`
        SELECT saas.close_session(${session.userId}::uuid,${session.sessionId}::uuid)::text`;
        }
        entered.resolve();
        await release.promise;
      },
      { timeout: 12000 },
    );
    const competing = entered.promise.then(() =>
      request(app)
        .post(prefix + (first === 'refresh' ? '/auth/logout' : '/auth/refresh'))
        .set('Authorization', session.bearer)
        .set('Cookie', session.cookie),
    );
    try {
      await entered.promise;
      await blockedBy(blockerPid);
    } finally {
      release.resolve();
      await writer;
    }
    expect((await competing).status).toBe(first === 'refresh' ? 204 : 401);
    const logoutAgain = await request(app)
      .post(prefix + '/auth/logout')
      .set('Authorization', session.bearer)
      .set('Cookie', other.cookie)
      .expect(204);
    expect(logoutAgain.headers).not.toHaveProperty('set-cookie');
    await request(app)
      .get(prefix + '/tenants')
      .set('Authorization', session.bearer)
      .expect(401);
    await request(app)
      .get(prefix + '/tenants')
      .set('Authorization', other.bearer)
      .expect(200);
    await request(app)
      .post(prefix + '/auth/refresh')
      .set('Cookie', first === 'refresh' ? 'nexo_saas_refresh=' + next : session.cookie)
      .expect(401);
  },
  18000,
);

test('H4 a bound refresh does not change an independent cookie or its session', async () => {
  const first = await login(ownerBEmail);
  const independent = await login(sharedEmail);
  const rejected = await request(app)
    .post(prefix + '/auth/refresh')
    .set('Authorization', first.bearer)
    .set('Cookie', independent.cookie)
    .expect(401);
  expect(rejected.body).toEqual({ error: 'session_changed' });
  expect(rejected.headers).not.toHaveProperty('set-cookie');
  const refreshed = await request(app)
    .post(prefix + '/auth/refresh')
    .set('Authorization', independent.bearer)
    .set('Cookie', independent.cookie)
    .expect(200);
  expect(refreshed.body).toMatchObject({
    userId: independent.userId,
    sessionId: independent.sessionId,
  });
});

test('H3 retry uses path-scoped proof and revokes only the original session after rotation', async () => {
  const response = await request(app)
    .post(prefix + '/auth/login')
    .send({ email: sharedEmail, password: fixturePassword })
    .expect(200);
  const sessionId = String(response.body.sessionId);
  const path = prefix + '/auth/logout/' + sessionId;
  const proof = (
    Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'] : []
  ).find(
    (value: unknown): value is string =>
      typeof value === 'string' && value.startsWith('nexo_saas_logout='),
  );
  if (!proof) throw new Error('Missing logout proof cookie');
  expect(proof).toContain('Path=' + path);
  expect(proof).toContain('HttpOnly');
  expect(proof).toContain('SameSite=Strict');
  const receipt = proof.split(';')[0];
  const independent = await login(sharedEmail);

  const newer = await request(app)
    .post(prefix + '/auth/refresh')
    .set('Cookie', cookie(response.headers))
    .expect(200);
  const renewedBearer = 'Bearer ' + String(newer.body.accessToken);

  await request(app).post(path).set('Cookie', independent.cookie).expect(401);
  await request(app)
    .post(prefix + '/auth/logout/' + independent.sessionId)
    .set('Cookie', receipt)
    .expect(401);
  await request(app)
    .post(path)
    .set('Origin', 'https://untrusted.example.test')
    .set('Cookie', receipt)
    .expect(403);
  await request(app)
    .post(prefix + '/auth/refresh')
    .set('Cookie', receipt)
    .expect(401);
  await request(app)
    .get(prefix + '/tenants')
    .set('Authorization', 'Bearer ' + receipt.slice(receipt.indexOf('=') + 1))
    .expect(401);

  // Never consume the proof just because the server responded: delivery may be lost.
  for (let i = 0; i < 2; i++) {
    const result = await request(app)
      .post(path)
      .set('Cookie', receipt + '; ' + independent.cookie)
      .expect(204);
    expect(result.headers).not.toHaveProperty('set-cookie');
  }
  await request(app)
    .get(prefix + '/tenants')
    .set('Authorization', renewedBearer)
    .expect(401);
  await request(app)
    .post(prefix + '/auth/refresh')
    .set('Cookie', cookie(newer.headers))
    .expect(401);
  await request(app)
    .get(prefix + '/tenants')
    .set('Authorization', independent.bearer)
    .expect(200);
});
