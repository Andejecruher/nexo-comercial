import { randomUUID } from 'crypto';
import { PrismaService } from '../../services/prisma.service';
import { runWithTenant } from '../../database/tenant-context';
import { reconcilePendingBackgroundTasks } from '../../services/tasks/background-task-reconciler.service';
import type { BackgroundTaskDispatcher } from '../../services/tasks/cloud-tasks-dispatcher.service';

const prisma = new PrismaService();
const tenants: string[] = [];

function uid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

async function createTenant(label: string): Promise<string> {
  const slug = `${label}-${randomUUID().slice(0, 8)}`.toLowerCase();
  const tenant = await prisma.tenant.create({
    data: {
      name: `Reconciler ${label}`,
      slug,
      contactEmail: `${slug}@example.test`,
      timezone: 'America/Mexico_City',
      currency: 'MXN',
      status: 'active',
    },
    select: { id: true },
  });
  tenants.push(tenant.id);
  return tenant.id;
}

function makeDispatcher() {
  const calls: Record<string, string[]> = {
    inbox: [],
    outbox: [],
    realtime: [],
    export: [],
    batch: [],
  };
  const failIds = new Set<string>();
  const dispatcher: BackgroundTaskDispatcher = {
    dispatchInboxEvent: async (id: string) => {
      calls.inbox.push(id);
      if (failIds.has(id)) throw new Error(`dispatch failed: ${id}`);
    },
    dispatchOutboxEvent: async (id: string) => {
      calls.outbox.push(id);
      if (failIds.has(id)) throw new Error(`dispatch failed: ${id}`);
    },
    dispatchRealtimeEvent: async (id: string) => {
      calls.realtime.push(id);
      if (failIds.has(id)) throw new Error(`dispatch failed: ${id}`);
    },
    dispatchExportJob: async (id: string) => {
      calls.export.push(id);
      if (failIds.has(id)) throw new Error(`dispatch failed: ${id}`);
    },
    dispatchCampaign: async () => undefined,
    dispatchBulkJob: async () => undefined,
    dispatchMediaAttachment: async () => undefined,
    dispatchBatchEvent: async (phone: string, generation: number) => {
      calls.batch.push(`${phone}:${generation}`);
    },
  } as BackgroundTaskDispatcher;
  return { dispatcher, calls, failIds };
}

async function seedInbox(tenantId: string, ids: number[], overrides: Record<string, unknown> = {}) {
  await runWithTenant(tenantId, async () => {
    for (const id of ids) {
      await prisma.inboxEvent.create({
        data: {
          id: uid(id),
          tenantId,
          wamid: `wamid.reconcile.${id}.${randomUUID()}`,
          phone: '521999888777',
          payload: { hello: id },
          ...overrides,
        },
      });
    }
  });
}

async function seedOutbox(tenantId: string, ids: number[], overrides: Record<string, unknown> = {}) {
  await runWithTenant(tenantId, async () => {
    for (const id of ids) {
      await prisma.outboxEvent.create({
        data: {
          id: uid(id),
          tenantId,
          phone: '521999888777',
          payload: { hello: id },
          idempotencyKey: `idem-reconcile-${id}-${randomUUID()}`,
          ...overrides,
        },
      });
    }
  });
}

async function seedBatchWindow(
  tenantId: string,
  phone: string,
  overrides: Record<string, unknown> = {},
) {
  await runWithTenant(tenantId, async () => {
    await prisma.batchWindow.create({
      data: {
        tenantId,
        phone,
        batchGeneration: 1,
        batchReadyAt: new Date(Date.now() - 60_000),
        windowOpenedAt: new Date(Date.now() - 60_000),
        ...overrides,
      },
    });
  });
}

function batchDispatcher(dispatchBatchEvent: (phone: string, generation: number) => Promise<void>) {
  const { dispatcher, calls } = makeDispatcher();
  return {
    dispatcher: { ...dispatcher, dispatchBatchEvent },
    calls,
  };
}

beforeAll(() => {
  jest.setTimeout(30000);
});

afterEach(async () => {
  if (tenants.length > 0) {
    await prisma.tenant.deleteMany({ where: { id: { in: tenants.splice(0) } } });
  }
});

afterAll(async () => {
  await prisma.disconnect();
});

describe('background task reconciler — real PostgreSQL', () => {
  it('pages eligible inbox work by id ascending, respects maxPerType and excludes active leases', async () => {
    const tenantId = await createTenant('inbox');
    const now = new Date();
    await seedInbox(tenantId, [1, 2, 3, 4, 5]);
    await seedInbox(tenantId, [6], {
      status: 'processing',
      lockedAt: new Date(now.getTime() - 10 * 60_000),
      lockedBy: 'stale-worker',
    });
    await seedInbox(tenantId, [7], {
      status: 'processing',
      lockedAt: now,
      lockedBy: 'active-worker',
    });
    await seedInbox(tenantId, [8], { status: 'processed', processedAt: now });
    await seedInbox(tenantId, [9], { status: 'failed', retryCount: 1, lastErrorAt: now });
    await seedInbox(tenantId, [10], { status: 'dead_lettered' });

    const { dispatcher, calls } = makeDispatcher();
    const result = await reconcilePendingBackgroundTasks(prisma, dispatcher, {
      maxPerType: 4,
      pageSize: 2,
    });

    expect(calls.inbox).toEqual([uid(1), uid(2), uid(3), uid(4)]);
    expect(result.attempted).toBe(4);
    expect(result.failed).toBe(0);
    expect(result.capped).toBe(true);

    // Progress after the first batch is dispatched or persisted: the remaining stale row is discovered.
    await runWithTenant(tenantId, async () => {
      await prisma.inboxEvent.updateMany({
        where: { id: { in: [1, 2, 3, 4].map(uid) } },
        data: { status: 'processed', processedAt: now },
      });
    });
    const second = makeDispatcher();
    const next = await reconcilePendingBackgroundTasks(prisma, second.dispatcher, {
      maxPerType: 2,
      pageSize: 2,
    });

    expect(second.calls.inbox).toEqual([uid(5), uid(6)]);
    expect(next.attempted).toBe(2);
    expect(next.capped).toBe(false);
  });

  it('discovers eligible rows across tenants and makes progress for every tenant across runs', async () => {
    const tenantA = await createTenant('tenant-a');
    const tenantB = await createTenant('tenant-b');
    await seedInbox(tenantA, [11, 12]);
    await seedInbox(tenantB, [13, 14]);

    const first = makeDispatcher();
    await reconcilePendingBackgroundTasks(prisma, first.dispatcher, { maxPerType: 3, pageSize: 2 });

    expect(first.calls.inbox).toEqual([uid(11), uid(12), uid(13)]);
    await runWithTenant(tenantA, async () => {
      await prisma.inboxEvent.updateMany({
        where: { id: { in: [11, 12].map(uid) } },
        data: { status: 'processed', processedAt: new Date() },
      });
    });

    const second = makeDispatcher();
    await reconcilePendingBackgroundTasks(prisma, second.dispatcher, { maxPerType: 3, pageSize: 2 });
    expect(second.calls.inbox).toContain(uid(14));
  });

  it('isolates dispatch failures per signal and preserves durable work for the next run', async () => {
    const tenantId = await createTenant('fault');
    await seedInbox(tenantId, [21, 22]);
    await seedOutbox(tenantId, [23, 24, 25]);
    await seedOutbox(tenantId, [26], {
      status: 'failed',
      nextRetryAt: new Date(Date.now() + 60 * 60_000),
    });
    await runWithTenant(tenantId, async () => {
      await prisma.realtimeOutboxEvent.create({
        data: {
          id: uid(27),
          tenantId,
          eventType: 'message.created',
          socketEventName: 'conversation:message:new',
          payload: { id: uid(27) },
        },
      });
    });

    const { dispatcher, calls, failIds } = makeDispatcher();
    failIds.add(uid(22));
    failIds.add(uid(24));

    const result = await reconcilePendingBackgroundTasks(prisma, dispatcher, {
      maxPerType: 5,
      pageSize: 2,
    });

    expect(result.attempted).toBe(6);
    expect(result.failed).toBe(2);
    expect(result.capped).toBe(false);
    expect(calls.inbox.sort()).toEqual([uid(21), uid(22)]);
    expect(calls.outbox.sort()).toEqual([uid(23), uid(24), uid(25)]);
    expect(calls.realtime).toEqual([uid(27)]);

    await runWithTenant(tenantId, async () => {
      const pendingInbox = await prisma.inboxEvent.findMany({
        where: { id: { in: [uid(21), uid(22)] }, status: 'pending' },
      });
      const pendingOutbox = await prisma.outboxEvent.findMany({
        where: { id: { in: [23, 24, 25].map(uid) }, status: 'pending' },
      });
      const futureRetry = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: uid(26) } });
      expect(pendingInbox).toHaveLength(2);
      expect(pendingOutbox).toHaveLength(3);
      expect(futureRetry.status).toBe('failed');
    });
  });

  it('handles concurrent reconciler runs without deadlocks and orders export jobs by id', async () => {
    const tenantId = await createTenant('concurrent');
    await runWithTenant(tenantId, async () => {
      for (const id of [31, 32, 33]) {
        await prisma.exportJob.create({
          data: {
            id: uid(id),
            tenantId,
            module: 'citizens',
            scopeSnapshot: {},
            requestedByUserId: randomUUID(),
            expiresAt: new Date(Date.now() + 86_400_000),
          },
        });
      }
    });

    const first = makeDispatcher();
    const second = makeDispatcher();
    const [a, b] = await Promise.all([
      reconcilePendingBackgroundTasks(prisma, first.dispatcher, { maxPerType: 10, pageSize: 2 }),
      reconcilePendingBackgroundTasks(prisma, second.dispatcher, { maxPerType: 10, pageSize: 2 }),
    ]);

    expect(a.attempted).toBe(3);
    expect(b.attempted).toBe(3);
    expect(a.failed).toBe(0);
    expect(b.failed).toBe(0);
    expect(first.calls.export).toEqual([uid(31), uid(32), uid(33)]);
    expect(second.calls.export).toEqual([uid(31), uid(32), uid(33)]);
  });

  it('pages batch windows by keyset so eligibility changes during dispatch do not skip rows', async () => {
    const tenantId = await createTenant('batch-change');
    const base = new Date(Date.now() - 120_000);
    const phones = ['521500000001', '521500000002', '521500000003', '521500000004', '521500000005'];
    for (let index = 0; index < phones.length; index++) {
      await seedBatchWindow(tenantId, phones[index], {
        batchReadyAt: new Date(base.getTime() + index * 1000),
        windowOpenedAt: new Date(base.getTime() + index * 1000),
      });
    }

    const dispatched: string[] = [];
    let clearedFirst = false;
    const { dispatcher } = batchDispatcher(async (phone) => {
      dispatched.push(phone);
      if (!clearedFirst) {
        clearedFirst = true;
        await runWithTenant(tenantId, () =>
          prisma.batchWindow.update({
            where: { tenantId_phone: { tenantId, phone } },
            data: { batchReadyAt: null, windowOpenedAt: null },
          }),
        );
      }
    });

    const result = await reconcilePendingBackgroundTasks(prisma, dispatcher, {
      maxPerType: 5,
      pageSize: 2,
    });

    expect(result).toEqual({ attempted: 5, failed: 0, capped: false });
    expect(dispatched.sort()).toEqual(phones.slice().sort());
  });

  it('does not starve later batch windows when earlier eligible rows keep appearing', async () => {
    const tenantId = await createTenant('batch-arrival');
    const base = new Date(Date.now() - 120_000);
    const originalPhones = ['521510000001', '521510000002', '521510000003', '521510000004'];
    for (let index = 0; index < originalPhones.length; index++) {
      await seedBatchWindow(tenantId, originalPhones[index], {
        batchReadyAt: new Date(base.getTime() + index * 1000),
        windowOpenedAt: new Date(base.getTime() + index * 1000),
      });
    }

    const addedPhones: string[] = [];
    let sequence = 0;
    const { dispatcher } = batchDispatcher(async () => {
      sequence += 1;
      const phone = `52159${String(sequence).padStart(7, '0')}`;
      addedPhones.push(phone);
      await seedBatchWindow(tenantId, phone, {
        batchReadyAt: new Date(base.getTime() - sequence * 1000),
        windowOpenedAt: new Date(base.getTime() - sequence * 1000),
      });
    });

    const firstResult = await reconcilePendingBackgroundTasks(prisma, dispatcher, {
      maxPerType: 4,
      pageSize: 2,
    });
    expect(firstResult.attempted).toBe(4);
    expect(firstResult.failed).toBe(0);
    expect(addedPhones.length).toBe(4);

    const next = makeDispatcher();
    await reconcilePendingBackgroundTasks(prisma, next.dispatcher, {
      maxPerType: 10,
      pageSize: 10,
    });
    const recovered = new Set(next.calls.batch.map((entry) => entry.split(':')[0]));
    for (const phone of addedPhones) expect(recovered.has(phone)).toBe(true);
  });

  it('progresses three tenants beyond maxPerType and records single-run id-order bias', async () => {
    const tenantA = await createTenant('balanced-a');
    const tenantB = await createTenant('balanced-b');
    const tenantC = await createTenant('balanced-c');
    const seeded: Array<{ tenantId: string; id: string }> = [];
    const entries: Array<[string, number[]]> = [
      [tenantA, [101, 102, 103]],
      [tenantB, [201, 202, 203]],
      [tenantC, [301, 302, 303]],
    ];
    for (const [tenantId, ids] of entries) {
      await seedInbox(tenantId, ids);
      for (const id of ids) seeded.push({ tenantId, id: uid(id) });
    }
    const tenantOf = new Map(seeded.map((row) => [row.id, row.tenantId]));
    const completed = new Set<string>();
    const perTenantRun: number[][] = [];

    for (let run = 0; run < 3; run++) {
      const batch = makeDispatcher();
      const result = await reconcilePendingBackgroundTasks(prisma, batch.dispatcher, {
        maxPerType: 4,
        pageSize: 2,
      });
      perTenantRun.push(
        [tenantA, tenantB, tenantC].map(
          (tenantId) =>
            batch.calls.inbox.filter((id) => tenantOf.get(id) === tenantId).length,
        ),
      );
      expect(result.failed).toBe(0);
      for (const id of batch.calls.inbox) completed.add(id);
      for (const tenantId of [tenantA, tenantB, tenantC]) {
        await runWithTenant(tenantId, () =>
          prisma.inboxEvent.updateMany({
            where: { id: { in: batch.calls.inbox }, status: 'pending' },
            data: { status: 'processed', processedAt: new Date() },
          }),
        );
      }
    }

    expect(completed.size).toBe(9);
    // First run caps at 4 and only covers tenant A + tenant B: maxPerType is not fairness.
    expect(perTenantRun[0]).toEqual([3, 1, 0]);
    expect(perTenantRun.reduce((sum, run) => sum.map((n, i) => n + run[i]), [0, 0, 0])).toEqual([
      3, 3, 3,
    ]);
  });

  it('records the unfairness limit of an unbalanced tenant backlog across capped runs', async () => {
    const tenantA = await createTenant('unbalanced-a');
    const tenantB = await createTenant('unbalanced-b');
    const tenantC = await createTenant('unbalanced-c');
    const aIds = [111, 112, 113, 114, 115, 116, 117, 118];
    const bIds = [201, 202];
    const cIds = [301];
    await seedInbox(tenantA, aIds);
    await seedInbox(tenantB, bIds);
    await seedInbox(tenantC, cIds);
    const tenantOf = new Map<string, string>([
      ...aIds.map((id) => [uid(id), tenantA] as [string, string]),
      ...bIds.map((id) => [uid(id), tenantB] as [string, string]),
      ...cIds.map((id) => [uid(id), tenantC] as [string, string]),
    ]);
    const perTenantRun: number[][] = [];

    for (let run = 0; run < 3; run++) {
      const batch = makeDispatcher();
      const result = await reconcilePendingBackgroundTasks(prisma, batch.dispatcher, {
        maxPerType: 4,
        pageSize: 2,
      });
      perTenantRun.push(
        [tenantA, tenantB, tenantC].map(
          (tenantId) => batch.calls.inbox.filter((id) => tenantOf.get(id) === tenantId).length,
        ),
      );
      expect(result.failed).toBe(0);
      for (const tenantId of [tenantA, tenantB, tenantC]) {
        await runWithTenant(tenantId, () =>
          prisma.inboxEvent.updateMany({
            where: { id: { in: batch.calls.inbox }, status: 'pending' },
            data: { status: 'processed', processedAt: new Date() },
          }),
        );
      }
    }

    expect(perTenantRun).toEqual([
      [4, 0, 0],
      [4, 0, 0],
      [0, 2, 1],
    ]);
  });

  it('contains state changes and continuous additions during inbox keyset pagination', async () => {
    const tenantId = await createTenant('pagination');
    await seedInbox(tenantId, [400, 401, 402, 403, 404, 405, 406, 407]);
    const dispatched: string[] = [];
    const { dispatcher } = makeDispatcher();
    let injected = false;
    dispatcher.dispatchInboxEvent = async (id: string) => {
      dispatched.push(id);
      await runWithTenant(tenantId, () =>
        prisma.inboxEvent.update({ where: { id }, data: { status: 'processed', processedAt: new Date() } }),
      );
      if (!injected) {
        injected = true;
        await seedInbox(tenantId, [399, 450]);
      }
    };

    const result = await reconcilePendingBackgroundTasks(prisma, dispatcher, {
      maxPerType: 8,
      pageSize: 2,
    });
    expect(result).toEqual({ attempted: 8, failed: 0, capped: true });
    expect(dispatched.sort()).toEqual([400, 401, 402, 403, 404, 405, 406, 407].map(uid).sort());

    await runWithTenant(tenantId, async () => {
      const remaining = await prisma.inboxEvent.findMany({
        where: { tenantId, status: 'pending' },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      expect(remaining.map((row) => row.id)).toEqual([uid(399), uid(450)]);
    });

    const next = makeDispatcher();
    await reconcilePendingBackgroundTasks(prisma, next.dispatcher, { maxPerType: 5, pageSize: 5 });
    expect(next.calls.inbox.sort()).toEqual([uid(399), uid(450)].sort());
  });

  it('coordinates two concurrent reconcilers with an active polling claim across tenants', async () => {
    const tenantA = await createTenant('concurrent-poll-a');
    const tenantB = await createTenant('concurrent-poll-b');
    const tenantC = await createTenant('concurrent-poll-c');
    await seedInbox(tenantA, [501, 502, 503]);
    await seedInbox(tenantB, [511, 512]);
    await seedInbox(tenantC, [521, 522]);
    await seedInbox(tenantA, [509], {
      status: 'processing',
      lockedAt: new Date(),
      lockedBy: 'polling-worker-active',
    });

    const first = makeDispatcher();
    const second = makeDispatcher();
    const [a, b] = await Promise.all([
      reconcilePendingBackgroundTasks(prisma, first.dispatcher, { maxPerType: 20, pageSize: 2 }),
      reconcilePendingBackgroundTasks(prisma, second.dispatcher, { maxPerType: 20, pageSize: 2 }),
    ]);

    expect(a.failed).toBe(0);
    expect(b.failed).toBe(0);
    const dispatched = new Set([...first.calls.inbox, ...second.calls.inbox]);
    expect(dispatched.has(uid(509))).toBe(false);
    expect(dispatched.size).toBeGreaterThanOrEqual(7);
    expect(dispatched.has(uid(501))).toBe(true);
    expect(dispatched.has(uid(511))).toBe(true);
    expect(dispatched.has(uid(521))).toBe(true);
  });
});
