import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { Router } from 'express';
import request from 'supertest';
import { authMiddleware } from '../../middlewares/auth.middleware';
import { requireActiveSession } from '../../middlewares/require-active-session.middleware';
import { evaluateAccessSession } from '../../services/auth/session-policy.service';
import {
  enqueueAuthorizationInvalidation,
  AuthorizationInvalidationRelay,
  type AuthorizationInvalidationTransport,
} from '../../services/authorization/authorization-invalidation.service';
import {
  AuthorizationInvalidationConsumer,
  AuthorizationInvalidationPoller,
} from '../../services/authorization/authorization-invalidation.consumer';
import { InboxParkedReactivationService } from '../../services/authorization/inbox-parked-reactivation.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import type { PrismaService } from '../../services/prisma.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

const admin = new PrismaClient();
const database = `nexo_invalidation_${randomUUID().replaceAll('-', '')}`;
let db: PrismaClient;

async function createUser(isActive = true) {
  return db.user.create({
    data: {
      email: `${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: 'Session User',
      isActive,
    },
  });
}

async function createSession(userId: string, overrides: { revokedAt?: Date; expiresAt?: Date } = {}) {
  return db.refreshSession.create({
    data: {
      userId,
      deviceId: `device-${randomUUID()}`,
      jti: randomUUID(),
      tokenHash: randomUUID().replace(/-/g, ''),
      expiresAt: overrides.expiresAt ?? new Date(Date.now() + 60_000),
      ...(overrides.revokedAt ? { revokedAt: overrides.revokedAt } : {}),
    },
  });
}

function bearer(userId: string, sessionJti: string | undefined, email = 'u@example.test') {
  return `Bearer ${signAccessToken(
    { id: userId, email, fullName: 'Session User', roles: [] },
    sessionJti,
  )}`;
}

beforeAll(async () => {
  // The relay consumes a database-wide batch, so its fixture needs its own queue.
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasourceUrl: url.toString() });
});

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

/** Express expects void handlers; the guard is async. */
function mountSessionGuard(router: Router): void {
  const guard = requireActiveSession(db as unknown as PrismaService, { requireToken: false });
  router.use((req, res, next) => {
    void guard(req, res, next);
  });
}

describe('HTTP session policy (SI-03) against PostgreSQL', () => {
  it('accepts an active session and rejects a revoked one on the next request', async () => {
    const user = await createUser();
    const session = await createSession(user.id);
    const app = createTestApp((_app, router) => {
      mountSessionGuard(router);
      router.get('/legacy', authMiddleware, (req, res) =>
        res.json({ userId: req.user?.id, sessionId: req.accessSession?.sessionId }),
      );
      router.get('/tenant', authMiddleware, (req, res) =>
        res.json({ userId: req.user?.id, sessionId: req.accessSession?.sessionId }),
      );
    });

    for (const path of ['/legacy', '/tenant']) {
      const allowed = await request(app)
        .get(path)
        .set('Authorization', bearer(user.id, session.jti));
      expect(allowed.status).toBe(200);
      expect(allowed.body).toMatchObject({ userId: user.id, sessionId: session.jti });
    }

    await db.refreshSession.delete({ where: { id: session.id } });

    for (const path of ['/legacy', '/tenant']) {
      const denied = await request(app)
        .get(path)
        .set('Authorization', bearer(user.id, session.jti));
      expect(denied.status).toBe(401);
      expect(denied.body.code).toBe('session_not_found');
    }
  });

  it('rejects historical tokens without sid and sessions of another user', async () => {
    const user = await createUser();
    const other = await createUser();
    const otherSession = await createSession(other.id);
    const app = createTestApp((_app, router) => {
      mountSessionGuard(router);
      router.get('/protected', authMiddleware, (_req, res) => res.json({ ok: true }));
    });

    const noSid = await request(app)
      .get('/protected')
      .set('Authorization', bearer(user.id, undefined));
    expect(noSid.status).toBe(401);
    expect(noSid.body.code).toBe('session_required');

    // The client cannot select another user's session by sending its jti.
    const foreign = await request(app)
      .get('/protected')
      .set('Authorization', bearer(user.id, otherSession.jti));
    expect(foreign.status).toBe(401);
    expect(foreign.body.code).toBe('session_not_found');
  });

  it('keeps independent sessions of the same user independent', async () => {
    const user = await createUser();
    const first = await createSession(user.id);
    const second = await createSession(user.id);
    const app = createTestApp((_app, router) => {
      mountSessionGuard(router);
      router.get('/protected', authMiddleware, (_req, res) => res.json({ ok: true }));
    });

    await db.refreshSession.delete({ where: { id: first.id } });

    const revoked = await request(app)
      .get('/protected')
      .set('Authorization', bearer(user.id, first.jti));
    const independent = await request(app)
      .get('/protected')
      .set('Authorization', bearer(user.id, second.jti));

    expect(revoked.status).toBe(401);
    expect(independent.status).toBe(200);
  });

  it('denies a suspended user even when the session row still exists', async () => {
    const user = await createUser();
    const session = await createSession(user.id);
    const app = createTestApp((_app, router) => {
      mountSessionGuard(router);
      router.get('/protected', authMiddleware, (_req, res) => res.json({ ok: true }));
    });

    await db.user.update({ where: { id: user.id }, data: { isActive: false } });
    const response = await request(app)
      .get('/protected')
      .set('Authorization', bearer(user.id, session.jti));
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('user_inactive');
  });

  it('the policy itself denies an expired session', async () => {
    const user = await createUser();
    const session = await createSession(user.id, { expiresAt: new Date(Date.now() - 1) });
    const result = await evaluateAccessSession(
      db as unknown as PrismaService,
      { sub: user.id, sid: session.jti, type: 'access', exp: Math.floor(Date.now() / 1000) + 60 },
      new Date(),
    );
    expect(result).toMatchObject({ ok: false, reason: 'session_expired', status: 401 });
  });
});

describe('durable invalidation publication', () => {
  it('writes the intent in the same transaction and a rollback leaves no event', async () => {
    const correlationId = randomUUID();
    await expect(
      db.$transaction(async (tx) => {
        await enqueueAuthorizationInvalidation(tx, {
          subject: 'session',
          subjectId: randomUUID(),
          correlationId,
          reason: 'session.revoked',
        });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await db.authorizationInvalidationEvent.count({ where: { correlationId } })).toBe(0);

    await db.$transaction(async (tx) => {
      await enqueueAuthorizationInvalidation(tx, {
        subject: 'session',
        subjectId: randomUUID(),
        correlationId,
        reason: 'session.revoked',
      });
    });
    expect(await db.authorizationInvalidationEvent.count({ where: { correlationId } })).toBe(1);
  });

  it('relays at least once, retries after a transport failure and never loses the row', async () => {
    const correlationId = randomUUID();
    const event = await enqueueAuthorizationInvalidation(db, {
      subject: 'line',
      subjectId: randomUUID(),
      correlationId,
      reason: 'line.changed',
    });

    const published: string[] = [];
    let fail = true;
    const transport: AuthorizationInvalidationTransport = {
      publish: async (message) => {
        if (fail) throw new Error('pubsub_down');
        published.push(message.eventId);
      },
    };
    const relay = new AuthorizationInvalidationRelay(
      db as unknown as PrismaService,
      transport,
      { retryDelaysSeconds: [0] },
    );

    await relay.runCycle();
    const failed = await db.authorizationInvalidationEvent.findUniqueOrThrow({
      where: { id: event.id },
    });
    expect(failed.status).toBe('failed');
    expect(published).toHaveLength(0);

    fail = false;
    await db.authorizationInvalidationEvent.update({
      where: { id: event.id },
      data: { nextRetryAt: new Date(Date.now() - 1) },
    });
    await relay.runCycle();
    expect(published).toContain(event.id);
    const sent = await db.authorizationInvalidationEvent.findUniqueOrThrow({
      where: { id: event.id },
    });
    expect(sent.status).toBe('published');

    // A second relay cycle cannot re-publish a terminal row.
    await relay.runCycle();
    expect(published.filter((id) => id === event.id)).toHaveLength(1);
  });

  it('every instance catches up from PostgreSQL (fan-out independent of Pub/Sub)', async () => {
    const observedA: string[] = [];
    const observedB: string[] = [];
    const makePoller = (observed: string[]) =>
      new AuthorizationInvalidationPoller(
        db as unknown as PrismaService,
        new AuthorizationInvalidationConsumer([
          { name: 'collect', handle: async (message) => void observed.push(message.eventId) },
        ]),
        { intervalMs: 60_000 },
      );

    const pollerA = makePoller(observedA);
    const pollerB = makePoller(observedB);
    await pollerA.start();
    await pollerB.start();

    const event = await enqueueAuthorizationInvalidation(db, {
      subject: 'capability',
      subjectId: randomUUID(),
      tenantId: randomUUID(),
      reason: 'capability.changed',
    });

    await pollerA.pollOnce();
    await pollerB.pollOnce();
    expect(observedA).toContain(event.id);
    expect(observedB).toContain(event.id);
    pollerA.stop();
    pollerB.stop();
  });
});

describe('bounded parked Inbox reactivation', () => {
  async function fixture(options: { capabilityEnabled: boolean; lineActive?: boolean }) {
    const suffix = randomUUID();
    const tenant = await db.tenant.create({
      data: {
        name: `Reactivation ${suffix}`,
        slug: `reactivation-${suffix}`,
        contactEmail: `${suffix}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
        status: 'active',
      },
    });
    const line = await db.communicationLine.create({
      data: {
        tenantId: tenant.id,
        channel: 'whatsapp',
        externalIdentifier: `wa-${suffix}`,
        displayName: `Line ${suffix}`,
        isActive: options.lineActive ?? true,
        whatsappPhoneNumberId: `pn-${suffix}`,
      },
    });
    if (options.capabilityEnabled) {
      const enabler = await createUser();
      await db.tenantCapability.create({
        data: {
          tenantId: tenant.id,
          capability: 'messaging_inbound',
          enabled: true,
          enabledAt: new Date(),
          enabledBy: enabler.id,
        },
      });
    }
    const event = await db.inboxEvent.create({
      data: {
        tenantId: tenant.id,
        communicationLineId: line.id,
        wamid: `wamid-${suffix}`,
        phone: '+529601000000',
        payload: {},
        status: 'pending',
        parkedUntil: new Date(Date.now() + 3_600_000),
        parkCount: 3,
      },
    });
    return { tenant, line, event };
  }

  const invalidation = (overrides: Record<string, unknown>) => ({
    eventId: randomUUID(),
    kind: 'authorization.invalidated' as const,
    subjectId: randomUUID(),
    correlationId: randomUUID(),
    occurredAt: new Date().toISOString(),
    ...overrides,
  });

  it('shortens parked_until only when the persisted decision is now allowed', async () => {
    const { tenant, line, event } = await fixture({ capabilityEnabled: true });
    const service = new InboxParkedReactivationService(
      db as unknown as PrismaService,
      new TenantCapabilityService(db as unknown as PrismaService),
      { jitterSeconds: 1 },
    );

    const reactivated = await service.reactivateForInvalidation(
      invalidation({ subject: 'capability', subjectId: `${tenant.id}:messaging_inbound`, tenantId: tenant.id }) as never,
    );
    expect(reactivated).toBe(1);
    const updated = await db.inboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(updated.parkedUntil!.getTime()).toBeLessThan(Date.now() + 10_000);
    // Ownership, payload and park accounting are preserved.
    expect(updated.tenantId).toBe(tenant.id);
    expect(updated.communicationLineId).toBe(line.id);
    expect(updated.parkCount).toBe(3);
    expect(updated.status).toBe('pending');
  });

  it('leaves the event parked when the capability is disabled or the line is inactive', async () => {
    const disabled = await fixture({ capabilityEnabled: false });
    const service = new InboxParkedReactivationService(
      db as unknown as PrismaService,
      new TenantCapabilityService(db as unknown as PrismaService),
    );
    expect(
      await service.reactivateForInvalidation(
        invalidation({ subject: 'capability', subjectId: `${disabled.tenant.id}:x`, tenantId: disabled.tenant.id }) as never,
      ),
    ).toBe(0);
    const stillParked = await db.inboxEvent.findUniqueOrThrow({ where: { id: disabled.event.id } });
    expect(stillParked.parkedUntil!.getTime()).toBeGreaterThan(Date.now() + 3_000_000);

    const inactiveLine = await fixture({ capabilityEnabled: true, lineActive: false });
    expect(
      await service.reactivateForInvalidation(
        invalidation({ subject: 'line', subjectId: inactiveLine.line.id }) as never,
      ),
    ).toBe(0);
    const lineParked = await db.inboxEvent.findUniqueOrThrow({ where: { id: inactiveLine.event.id } });
    expect(lineParked.parkedUntil!.getTime()).toBeGreaterThan(Date.now() + 3_000_000);
  });

  it('never reactivates an event owned by another tenant', async () => {
    const target = await fixture({ capabilityEnabled: true });
    const other = await fixture({ capabilityEnabled: true });
    const service = new InboxParkedReactivationService(
      db as unknown as PrismaService,
      new TenantCapabilityService(db as unknown as PrismaService),
    );
    await service.reactivateForInvalidation(
      invalidation({ subject: 'tenant', subjectId: target.tenant.id, tenantId: target.tenant.id }) as never,
    );
    const untouched = await db.inboxEvent.findUniqueOrThrow({ where: { id: other.event.id } });
    expect(untouched.parkedUntil!.getTime()).toBeGreaterThan(Date.now() + 3_000_000);
  });
});
