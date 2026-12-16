import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { selectFairTenantWork } from '../../services/concurrency/fair-work-selector';
import { TenantWorkScheduler } from '../../services/concurrency/tenant-work-scheduler.service';
import { WORK_CLASS } from '../../services/concurrency/work-class';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7D.1/.3 — fair tenant selection over real PostgreSQL.
 *
 * The guarantee is round-robin over eligible work across batches, driven by a
 * durable cursor. These tests assert exact selection sets, not "some" fairness.
 */
const admin = new PrismaClient();
const database = `nexo_fairness_${randomUUID().replace(/-/g, '')}`;

let db: PrismaClient;
let scheduler: TenantWorkScheduler;

type TenantFixture = { conversationId: string; messageId: string; lineId: string };
const tenantFixtures = new Map<string, TenantFixture>();

/**
 * The outbox enforces ownership consistency checks at the database level, so
 * even a selection-only test creates a real owned message/conversation/line
 * triple once per tenant and reuses it.
 */
async function tenantFixture(tenantId: string): Promise<TenantFixture> {
  const cached = tenantFixtures.get(tenantId);
  if (cached) return cached;
  // The caller's random UUID is the tenant identity: create the row with it.
  await db.tenant.create({
    data: {
      id: tenantId,
      name: `Fairness ${tenantId.slice(0, 8)}`,
      slug: `fairness-${tenantId}`,
      contactEmail: `fairness-${tenantId}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
  });
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `fair-line-${tenantId}`,
      displayName: 'fair',
      channel: 'whatsapp',
      isActive: true,
      whatsappPhoneNumberId: `fair-pnid-${tenantId}`,
      whatsappAccessToken: `fair-token-${tenantId}`,
      whatsappAppSecret: `fair-secret-${tenantId}`,
    },
  });
  const citizen = await db.citizen.create({
    data: { phone: `+52155${randomUUID().replace(/\D/g, '').slice(0, 8)}`, tenantId },
  });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, tenantId, communicationLineId: line.id },
  });
  await db.conversationMeta.create({
    data: { conversationId: conversation.id, tenantId, communicationLineId: line.id },
  });
  const message = await db.message.create({
    data: {
      tenantId,
      conversationId: conversation.id,
      body: 'fairness fixture',
      direction: 'outbound',
      meta: { lineId: line.id },
    },
  });
  const fixture = { conversationId: conversation.id, messageId: message.id, lineId: line.id };
  tenantFixtures.set(tenantId, fixture);
  return fixture;
}

async function addEvents(
  tenantId: string,
  count: number,
  options: { status?: 'pending' | 'failed' | 'sending'; createdAt?: Date; nextRetryAt?: Date; lockedAt?: Date } = {},
): Promise<string[]> {
  const fixture = await tenantFixture(tenantId);
  const ids: string[] = [];
  const base = options.createdAt ?? new Date();
  for (let index = 0; index < count; index += 1) {
    const event = await db.outboxEvent.create({
      data: {
        tenantId,
        messageId: fixture.messageId,
        conversationId: fixture.conversationId,
        communicationLineId: fixture.lineId,
        phone: '521100000000',
        payload: { waPayload: { type: 'text' } },
        idempotencyKey: `fair-${randomUUID()}`,
        status: options.status ?? 'pending',
        createdAt: new Date(base.getTime() + index),
        ...(options.nextRetryAt ? { nextRetryAt: options.nextRetryAt } : {}),
        ...(options.lockedAt ? { lockedAt: options.lockedAt } : {}),
      },
      select: { id: true },
    });
    ids.push(event.id);
  }
  return ids;
}

function select(batchSize: number, maxTenants?: number) {
  return selectFairTenantWork(db, scheduler, {
    batchSize,
    ...(maxTenants ? { maxTenants } : {}),
    outboxLeaseMs: 5 * 60_000,
    maxRetries: 5,
  });
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  scheduler = new TenantWorkScheduler(db);
}, 60_000);

beforeEach(async () => {
  // Each scenario starts from an empty queue and cursor: selection is global
  // over eligible rows, so leftovers from another test would change the set.
  await db.outboxEvent.deleteMany({
    where: { tenantId: { not: '00000000-0000-0000-0000-000000000000' } },
  });
  await db.tenantWorkScheduler.deleteMany({
    where: { tenantId: { not: '00000000-0000-0000-0000-000000000000' } },
  });
});

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('fair tenant selection', () => {
  it('shares one batch equally between a large and a small tenant', async () => {
    const large = randomUUID();
    const small = randomUUID();
    await addEvents(large, 20);
    await addEvents(small, 20);

    const selected = await select(6);
    const perTenant = new Map<string, number>();
    for (const row of selected) {
      perTenant.set(row.tenantId, (perTenant.get(row.tenantId) ?? 0) + 1);
    }
    expect(selected).toHaveLength(6);
    expect(perTenant.get(large)).toBe(3);
    expect(perTenant.get(small)).toBe(3);
  });

  it('rotates across batches instead of always starting with the same tenant', async () => {
    const a = randomUUID();
    const b = randomUUID();
    const c = randomUUID();
    await addEvents(a, 2);
    await addEvents(b, 2);
    await addEvents(c, 2);

    const first = await select(2);
    expect(new Set(first.map((row) => row.tenantId)).size).toBe(2);
    const firstTenants = new Set(first.map((row) => row.tenantId));

    const second = await select(2);
    const secondTenants = new Set(second.map((row) => row.tenantId));
    // The tenant that was not served in round 1 is served first in round 2.
    const untouched = [a, b, c].find((tenant) => !firstTenants.has(tenant));
    expect(untouched).toBeDefined();
    expect(second[0]!.tenantId).toBe(untouched);
    expect(secondTenants.size).toBe(2);
  });

  it('ignores tenants without eligible work and fills the batch with others', async () => {
    const busy = randomUUID();
    const idle = randomUUID();
    await addEvents(busy, 5);
    // Idle tenant exists only in the scheduler, with no outbox rows.
    await scheduler.markServed([idle], WORK_CLASS.outbox);

    const selected = await select(4);
    expect(selected).toHaveLength(4);
    expect(selected.every((row) => row.tenantId === busy)).toBe(true);
  });

  it('respects nextRetryAt for failed rows and excludes fresh sending leases', async () => {
    const tenant = randomUUID();
    const future = new Date(Date.now() + 60_000);
    await addEvents(tenant, 1, { status: 'failed', nextRetryAt: future });
    await addEvents(tenant, 1, { status: 'sending', lockedAt: new Date() });
    await addEvents(tenant, 2, { status: 'failed', nextRetryAt: new Date(Date.now() - 1_000) });

    const selected = await select(10);
    expect(selected).toHaveLength(2);
    for (const row of selected) {
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: row.id } });
      expect(event.status).toBe('failed');
      expect(event.nextRetryAt!.getTime()).toBeLessThan(Date.now());
    }
  });

  it('reclaims a stale sending lease but not a fresh one', async () => {
    const tenant = randomUUID();
    const stale = await addEvents(tenant, 1, {
      status: 'sending',
      lockedAt: new Date(Date.now() - 10 * 60_000),
    });
    const fresh = await addEvents(tenant, 1, { status: 'sending', lockedAt: new Date() });

    const selected = await select(10);
    expect(selected.map((row) => row.id)).toEqual(stale);
    expect(selected.map((row) => row.id)).not.toContain(fresh[0]);
  });

  it('skips a deferred tenant and serves the others, then restores it', async () => {
    const deferred = randomUUID();
    const eligible = randomUUID();
    await addEvents(deferred, 5);
    await addEvents(eligible, 5);
    await scheduler.deferTenant(deferred, 60, 'RATE_LIMIT_DEFERRED', WORK_CLASS.outbox);

    const whileDeferred = await select(5);
    expect(whileDeferred.every((row) => row.tenantId === eligible)).toBe(true);

    await db.tenantWorkScheduler.update({
      where: {
        tenantId_workClass: { tenantId: deferred, workClass: WORK_CLASS.outbox },
      },
      data: { deferredUntil: new Date(Date.now() - 1_000) },
    });
    const afterBackoff = await select(5);
    expect(new Set(afterBackoff.map((row) => row.tenantId))).toEqual(
      new Set([deferred, eligible]),
    );
  });

  it('does not let continuously produced work starve a small tenant across rounds', async () => {
    const big = randomUUID();
    const small = randomUUID();
    await addEvents(big, 200);
    let smallServed = 0;
    const rounds = 12;
    for (let round = 0; round < rounds; round += 1) {
      await addEvents(small, 1);
      const selected = await select(6);
      if (selected.some((row) => row.tenantId === small)) smallServed += 1;
    }
    // Every round includes the small tenant: no starvation within the run.
    expect(smallServed).toBe(rounds);
  });

  it('a tenant locked by another worker is skipped in that round', async () => {
    const locked = randomUUID();
    const free = randomUUID();
    await addEvents(locked, 5);
    await addEvents(free, 5);

    // Simulate another worker holding the scheduling lock for `locked`.
    const blockingTenant = locked;
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`tenant-schedule:${blockingTenant}`}, 0))`;
      const selected = await select(5);
      expect(selected.every((row) => row.tenantId === free)).toBe(true);
    });
  });

  it('maxTenants bounds one round and the skipped tenants rotate next', async () => {
    const tenants = [randomUUID(), randomUUID(), randomUUID()];
    for (const tenant of tenants) await addEvents(tenant, 3);

    const first = await select(3, 1);
    expect(new Set(first.map((row) => row.tenantId)).size).toBe(1);
    const firstTenant = first[0]!.tenantId;

    const second = await select(3, 1);
    expect(second[0]!.tenantId).not.toBe(firstTenant);
  });
});
