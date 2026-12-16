import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { migrateIsolatedDatabase, dropIsolatedDatabase } from './baseline-schema';
import {
  ResourceBudgetError,
  ResourceBudgetService,
  type ReserveBudgetInput,
} from '../../services/budgets/resource-budget.service';

/**
 * Phase 2.8F.2 - real PostgreSQL evidence for the durable budget boundary.
 *
 * The database is disposable and migrated from the baseline. Concurrency is
 * exercised with parallel transactions against the same period row, never
 * with a persistence mock.
 */

const admin = new PrismaClient();
const database = `nexo_budget_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let service: ResourceBudgetService;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const future = (): Date => new Date(Date.now() + 3_600_000);

async function makeTenant(key: string): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
    select: { id: true },
  });
  return tenant.id;
}

async function makePolicy(
  tenantId: string,
  overrides: {
    providerId?: string;
    operation?: string;
    unit?: 'input_tokens' | 'output_tokens' | 'requests' | 'quotation_requests' | 'document_pages';
    periodKind?: 'daily' | 'monthly';
    limitAmount?: bigint;
    version?: number;
    status?: 'active' | 'disabled' | 'superseded';
  } = {},
): Promise<string> {
  const operation = overrides.operation ?? 'ai.generate';
  const unit = overrides.unit ?? 'input_tokens';
  const limitAmount = overrides.limitAmount ?? 100n;
  const version = overrides.version ?? 1;
  const policy = await db.resourceBudgetPolicy.create({
    data: {
      tenantId,
      ...(overrides.providerId ? { providerId: overrides.providerId } : {}),
      operation,
      unit,
      periodKind: overrides.periodKind ?? 'monthly',
      limitAmount,
      version,
      effectiveFrom: new Date('2020-01-01T00:00:00Z'),
      status: overrides.status ?? 'active',
      createdBy: 'test.operator',
      policyDigest: sha256(`${tenantId}:${operation}:${unit}:${version}:${limitAmount}`),
    },
    select: { id: true },
  });
  return policy.id;
}

function reserveInput(tenantId: string, overrides: Partial<ReserveBudgetInput> = {}): ReserveBudgetInput {
  return {
    tenantId,
    operation: 'ai.generate',
    logicalRequestId: `req-${randomUUID()}`,
    attemptOrdinal: 1,
    requestHash: sha256(randomUUID()),
    deadlineAt: future(),
    units: [{ unit: 'input_tokens', quantity: 10n }],
    actor: 'test.service',
    ...overrides,
  };
}

async function periodFor(tenantId: string, unit = 'input_tokens') {
  const rows = await db.$queryRaw<
    Array<{
      id: string;
      reserved: bigint;
      consumed: bigint;
      uncertain: bigint;
      overage: bigint;
      limit: bigint;
    }>
  >`
    SELECT id, reserved_amount AS reserved, consumed_amount AS consumed,
           uncertain_amount AS uncertain, overage_amount AS overage,
           limit_amount AS "limit"
    FROM resource_budget_periods
    WHERE tenant_id = ${tenantId}::uuid AND unit = ${unit}::resource_budget_unit
    ORDER BY period_start DESC LIMIT 1
  `;
  return rows[0]!;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  service = new ResourceBudgetService(db);
}, 240_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('policy ownership and fail-closed admission', () => {
  it('denies when no policy exists', async () => {
    const tenantId = await makeTenant('budget-missing');
    await expect(service.reserve(reserveInput(tenantId))).rejects.toMatchObject({
      code: 'policy_missing',
    });
  });

  it('denies when the only policy is disabled', async () => {
    const tenantId = await makeTenant('budget-disabled');
    await makePolicy(tenantId, { status: 'disabled' });
    await expect(service.reserve(reserveInput(tenantId))).rejects.toMatchObject({
      code: 'policy_disabled',
    });
  });

  it('denies when a previously active policy is disabled', async () => {
    const tenantId = await makeTenant('budget-deactivated');
    const policyId = await makePolicy(tenantId);
    await service.reserve(reserveInput(tenantId));
    await db.resourceBudgetPolicy.update({
      where: { id: policyId },
      data: { status: 'disabled' },
    });
    await expect(service.reserve(reserveInput(tenantId))).rejects.toMatchObject({
      code: 'policy_disabled',
    });
  });

  it('does not let one tenant consume another tenant budget', async () => {
    const tenantA = await makeTenant('budget-a');
    const tenantB = await makeTenant('budget-b');
    await makePolicy(tenantA, { limitAmount: 100n });
    await expect(service.reserve(reserveInput(tenantB))).rejects.toMatchObject({
      code: 'policy_missing',
    });
    const held = await service.reserve(reserveInput(tenantA));
    const periodA = await periodFor(tenantA);
    expect(held.replayed).toBe(false);
    expect(periodA.reserved).toBe(10n);
  });

  it('rejects an unknown unit and a non-positive quantity', async () => {
    const tenantId = await makeTenant('budget-invalid');
    await makePolicy(tenantId);
    await expect(
      service.reserve(
        reserveInput(tenantId, {
          units: [{ unit: 'gpu_hours' as never, quantity: 1n }],
        }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_unit' });
    await expect(
      service.reserve(reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 0n }] })),
    ).rejects.toMatchObject({ code: 'invalid_quantity' });
    await expect(
      service.reserve(reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: -5n }] })),
    ).rejects.toMatchObject({ code: 'invalid_quantity' });
  });
});

describe('atomic reservation and idempotency', () => {
  it('reserves authorized capacity and records one ledger event', async () => {
    const tenantId = await makeTenant('budget-reserve');
    await makePolicy(tenantId, { limitAmount: 100n });
    const input = reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 30n }] });
    const result = await service.reserve(input);
    expect(result.replayed).toBe(false);
    expect(result.reservationIds).toHaveLength(1);
    const period = await periodFor(tenantId);
    expect(period.reserved).toBe(30n);
    expect(period.consumed).toBe(0n);
    const events = await db.usageLedgerEvent.count({
      where: { tenantId, eventKind: 'reservation_created' },
    });
    expect(events).toBe(1);
  });

  it('returns the existing reservation for a compatible replay', async () => {
    const tenantId = await makeTenant('budget-replay');
    await makePolicy(tenantId);
    const input = reserveInput(tenantId);
    const first = await service.reserve(input);
    const second = await service.reserve(input);
    expect(second.replayed).toBe(true);
    expect(second.reservationIds).toEqual(first.reservationIds);
    expect(await db.usageReservation.count({ where: { tenantId } })).toBe(1);
    expect((await periodFor(tenantId)).reserved).toBe(10n);
  });

  it('rejects an incompatible replay instead of doubling the hold', async () => {
    const tenantId = await makeTenant('budget-replay-bad');
    await makePolicy(tenantId);
    const input = reserveInput(tenantId);
    await service.reserve(input);
    await expect(
      service.reserve({ ...input, requestHash: sha256('different') }),
    ).rejects.toMatchObject({ code: 'incompatible_replay' });
    expect((await periodFor(tenantId)).reserved).toBe(10n);
  });

  it('denies insufficient budget without creating a reservation', async () => {
    const tenantId = await makeTenant('budget-insufficient');
    await makePolicy(tenantId, { limitAmount: 20n });
    await service.reserve(reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 15n }] }));
    await expect(
      service.reserve(reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 10n }] })),
    ).rejects.toMatchObject({ code: 'insufficient_budget' });
    expect(await db.usageReservation.count({ where: { tenantId } })).toBe(1);
    expect((await periodFor(tenantId)).reserved).toBe(15n);
  });

  it('admits exactly one of two concurrent reservations against the same limit', async () => {
    const tenantId = await makeTenant('budget-race');
    await makePolicy(tenantId, { limitAmount: 100n });
    const results = await Promise.allSettled([
      service.reserve(reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 60n }] })),
      service.reserve(reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 60n }] })),
    ]);
    const fulfilled = results.filter((entry) => entry.status === 'fulfilled');
    const rejected = results.filter(
      (entry): entry is PromiseRejectedResult => entry.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0]!.reason as ResourceBudgetError).code).toBe('insufficient_budget');
    expect((await periodFor(tenantId)).reserved).toBe(60n);
    expect(await db.usageReservation.count({ where: { tenantId } })).toBe(1);
  });

  it('admits only the capacity share across 50 concurrent reservations', async () => {
    const tenantId = await makeTenant('budget-race-50');
    await makePolicy(tenantId, { limitAmount: 100n });
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, () =>
        service.reserve(
          reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 10n }] }),
        ),
      ),
    );
    const fulfilled = results.filter(
      (entry): entry is PromiseFulfilledResult<Awaited<ReturnType<ResourceBudgetService['reserve']>>> =>
        entry.status === 'fulfilled',
    );
    const rejected = results.filter(
      (entry): entry is PromiseRejectedResult => entry.status === 'rejected',
    );
    expect(fulfilled).toHaveLength(10);
    expect(rejected).toHaveLength(40);
    for (const entry of rejected) {
      expect((entry.reason as ResourceBudgetError).code).toBe('insufficient_budget');
    }
    expect((await periodFor(tenantId)).reserved).toBe(100n);
    expect(await db.usageReservation.count({ where: { tenantId } })).toBe(10);
  });

  it('reserves several units atomically or not at all', async () => {
    const tenantId = await makeTenant('budget-multi');
    await makePolicy(tenantId, { unit: 'input_tokens', limitAmount: 100n });
    await makePolicy(tenantId, { unit: 'requests', limitAmount: 10n });
    const logicalRequestId = `req-${randomUUID()}`;
    await expect(
      service.reserve(
        reserveInput(tenantId, {
          logicalRequestId,
          units: [
            { unit: 'input_tokens', quantity: 5n },
            { unit: 'requests', quantity: 20n },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: 'insufficient_budget' });
    expect(await db.usageReservation.count({ where: { tenantId } })).toBe(0);
    // The whole transaction rolled back: no period row was left behind either.
    const periods = await db.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) AS count FROM resource_budget_periods WHERE tenant_id = ${tenantId}::uuid
    `;
    expect(periods[0]!.count).toBe(0n);
  });
});

describe('settlement, release and uncertainty', () => {
  it('settles confirmed consumption and is idempotent', async () => {
    const tenantId = await makeTenant('budget-settle');
    await makePolicy(tenantId, { limitAmount: 100n });
    const held = await service.reserve(
      reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 20n }] }),
    );
    const settlement = await service.settle({
      tenantId,
      reservationId: held.reservationIds[0]!,
      outcome: 'settled',
      confirmedQuantity: 12n,
      actor: 'test.service',
      evidence: { source: 'provider_reported', reference: 'fake-usage-1' },
    });
    expect(settlement).toMatchObject({ status: 'settled', replayed: false, overage: 0n });
    const period = await periodFor(tenantId);
    expect(period.reserved).toBe(0n);
    expect(period.consumed).toBe(12n);

    const replay = await service.settle({
      tenantId,
      reservationId: held.reservationIds[0]!,
      outcome: 'settled',
      confirmedQuantity: 12n,
      actor: 'test.service',
      evidence: { source: 'provider_reported', reference: 'fake-usage-1' },
    });
    expect(replay.replayed).toBe(true);
    expect((await periodFor(tenantId)).consumed).toBe(12n);
    expect(
      await db.usageLedgerEvent.count({ where: { tenantId, eventKind: 'usage_settled' } }),
    ).toBe(1);

    await expect(
      service.settle({
        tenantId,
        reservationId: held.reservationIds[0]!,
        outcome: 'settled',
        confirmedQuantity: 13n,
        actor: 'test.service',
        evidence: { source: 'provider_reported' },
      }),
    ).rejects.toMatchObject({ code: 'reservation_conflict' });
  });

  it('refuses to release without evidence that the operation did not execute', async () => {
    const tenantId = await makeTenant('budget-release');
    await makePolicy(tenantId);
    const held = await service.reserve(reserveInput(tenantId));
    await expect(
      service.settle({
        tenantId,
        reservationId: held.reservationIds[0]!,
        outcome: 'released',
        actor: 'test.service',
        evidence: { kind: 'timeout' },
      }),
    ).rejects.toMatchObject({ code: 'release_not_justified' });
    expect((await periodFor(tenantId)).reserved).toBe(10n);
    const released = await service.settle({
      tenantId,
      reservationId: held.reservationIds[0]!,
      outcome: 'released',
      actor: 'test.service',
      evidence: { kind: 'not_invoked', reference: 'fake-call-1' },
    });
    expect(released.status).toBe('released');
    expect((await periodFor(tenantId)).reserved).toBe(0n);
  });

  it('keeps the hold on uncertainty and never auto-releases it', async () => {
    const tenantId = await makeTenant('budget-uncertain');
    await makePolicy(tenantId, { limitAmount: 100n });
    const held = await service.reserve(
      reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 25n }] }),
    );
    const uncertain = await service.settle({
      tenantId,
      reservationId: held.reservationIds[0]!,
      outcome: 'uncertain',
      actor: 'test.service',
      evidence: { kind: 'timeout', reference: 'fake-timeout-1' },
    });
    expect(uncertain.status).toBe('uncertain');
    const period = await periodFor(tenantId);
    expect(period.reserved).toBe(25n);
    expect(period.uncertain).toBe(25n);
    await expect(
      service.settle({
        tenantId,
        reservationId: held.reservationIds[0]!,
        outcome: 'settled',
        confirmedQuantity: 25n,
        actor: 'test.service',
        evidence: { source: 'provider_reported' },
      }),
    ).rejects.toMatchObject({ code: 'reconciliation_required' });
  });

  it('records an overage instead of truncating provider-reported usage', async () => {
    const tenantId = await makeTenant('budget-overage');
    await makePolicy(tenantId, { limitAmount: 6n });
    const held = await service.reserve(
      reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 5n }] }),
    );
    const settled = await service.settle({
      tenantId,
      reservationId: held.reservationIds[0]!,
      outcome: 'settled',
      confirmedQuantity: 9n,
      actor: 'test.service',
      evidence: { source: 'provider_reported', reference: 'fake-usage-2' },
    });
    expect(settled.overage).toBe(4n);
    const period = await periodFor(tenantId);
    expect(period.consumed).toBe(9n);
    expect(period.overage).toBe(4n);
    expect(period.limit - period.consumed - period.reserved).toBe(-3n);
    expect(
      await db.usageLedgerEvent.count({ where: { tenantId, eventKind: 'overage_recorded' } }),
    ).toBe(1);
  });

  it('settles into the original period after a newer period exists', async () => {
    const tenantId = await makeTenant('budget-period-change');
    const policyId = await makePolicy(tenantId, { periodKind: 'daily', limitAmount: 100n });
    const held = await service.reserve(reserveInput(tenantId));
    const original = await periodFor(tenantId);
    const nextStart = new Date(Date.now() + 86_400_000);
    nextStart.setUTCHours(0, 0, 0, 0);
    const nextEnd = new Date(nextStart.getTime() + 86_400_000);
    await db.$executeRaw`
      INSERT INTO resource_budget_periods
        (id, tenant_id, policy_id, policy_version, provider_id, operation, unit,
         period_start, period_end, limit_amount, created_at, updated_at)
      VALUES
        (gen_random_uuid(), ${tenantId}::uuid, ${policyId}::uuid, 1, 'internal',
         'ai.generate', 'input_tokens', ${nextStart}, ${nextEnd}, 100,
         clock_timestamp(), clock_timestamp())
    `;
    await service.settle({
      tenantId,
      reservationId: held.reservationIds[0]!,
      outcome: 'settled',
      confirmedQuantity: 10n,
      actor: 'test.service',
      evidence: { source: 'local_verified' },
    });
    const originalAfter = await periodFor(tenantId);
    // The latest period is the future one and must remain untouched.
    expect(originalAfter.reserved).toBe(0n);
    expect(originalAfter.consumed).toBe(0n);
    const [old] = await db.$queryRaw<Array<{ reserved: bigint; consumed: bigint }>>`
      SELECT reserved_amount AS reserved, consumed_amount AS consumed
      FROM resource_budget_periods WHERE id = ${original.id}::uuid
    `;
    expect(old).toEqual({ reserved: 0n, consumed: 10n });
  });

  it('does not settle another tenant reservation', async () => {
    const tenantA = await makeTenant('budget-owner-a');
    const tenantB = await makeTenant('budget-owner-b');
    await makePolicy(tenantA);
    await makePolicy(tenantB);
    const held = await service.reserve(reserveInput(tenantA));
    await expect(
      service.settle({
        tenantId: tenantB,
        reservationId: held.reservationIds[0]!,
        outcome: 'settled',
        confirmedQuantity: 1n,
        actor: 'test.service',
        evidence: { source: 'local_verified' },
      }),
    ).rejects.toMatchObject({ code: 'reservation_not_found' });
  });
});

describe('database ownership, immutability and projection', () => {
  it('rejects a reservation whose unit does not match its period', async () => {
    const tenantId = await makeTenant('budget-mismatch');
    await makePolicy(tenantId, { unit: 'input_tokens' });
    await makePolicy(tenantId, { unit: 'requests' });
    const held = await service.reserve(
      reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 5n }] }),
    );
    await service.reserve(
      reserveInput(tenantId, { units: [{ unit: 'requests', quantity: 5n }] }),
    );
    const inputPeriod = await periodFor(tenantId, 'input_tokens');
    const requestsPeriod = await periodFor(tenantId, 'requests');
    expect(inputPeriod.id).not.toBe(requestsPeriod.id);
    await expect(
      db.$executeRaw`
        INSERT INTO usage_reservations
          (id, tenant_id, period_id, provider_id, operation, logical_request_id,
           attempt_ordinal, unit, policy_version, request_hash, reserved_quantity,
           status, deadline_at, created_by, created_at, updated_at)
        VALUES
          (gen_random_uuid(), ${tenantId}::uuid, ${requestsPeriod.id}::uuid, 'internal',
           'ai.generate', ${'mismatch-' + randomUUID()}, 1, 'input_tokens', 1,
           ${sha256('mismatch')}, 5, 'reserved', ${future()}, 'test.service',
           clock_timestamp(), clock_timestamp())
      `,
    ).rejects.toThrow(/does not match its period/);
    expect(held.reservationIds).toHaveLength(1);
  });

  it('rejects a non-positive reserved quantity at the database', async () => {
    const tenantId = await makeTenant('budget-db-quantity');
    await makePolicy(tenantId);
    await service.reserve(reserveInput(tenantId));
    const period = await periodFor(tenantId);
    await expect(
      db.$executeRaw`
        INSERT INTO usage_reservations
          (id, tenant_id, period_id, provider_id, operation, logical_request_id,
           attempt_ordinal, unit, policy_version, request_hash, reserved_quantity,
           status, deadline_at, created_by, created_at, updated_at)
        VALUES
          (gen_random_uuid(), ${tenantId}::uuid, ${period.id}::uuid, 'internal',
           'ai.generate', ${'zero-' + randomUUID()}, 1, 'input_tokens', 1,
           ${sha256('zero')}, 0, 'reserved', ${future()}, 'test.service',
           clock_timestamp(), clock_timestamp())
      `,
    ).rejects.toThrow();
  });

  it('makes the ledger append-only', async () => {
    const tenantId = await makeTenant('budget-ledger-immutable');
    await makePolicy(tenantId);
    await service.reserve(reserveInput(tenantId));
    await expect(
      db.$executeRaw`UPDATE usage_ledger_events SET quantity = quantity + 1 WHERE tenant_id = ${tenantId}::uuid`,
    ).rejects.toThrow(/append-only/);
    await expect(
      db.$executeRaw`DELETE FROM usage_ledger_events WHERE tenant_id = ${tenantId}::uuid`,
    ).rejects.toThrow(/append-only/);
  });

  it('makes the reservation identity and the policy identity immutable', async () => {
    const tenantId = await makeTenant('budget-identity');
    const policyId = await makePolicy(tenantId);
    const held = await service.reserve(reserveInput(tenantId));
    await expect(
      db.$executeRaw`
        UPDATE usage_reservations SET reserved_quantity = reserved_quantity + 1
        WHERE id = ${held.reservationIds[0]!}::uuid
      `,
    ).rejects.toThrow(/identity is immutable/);
    await expect(
      db.$executeRaw`
        UPDATE resource_budget_policies SET limit_amount = limit_amount + 1
        WHERE id = ${policyId}::uuid
      `,
    ).rejects.toThrow(/identity is immutable/);
  });

  it('rebuilds the projection from the ledger and detects tampering', async () => {
    const tenantId = await makeTenant('budget-projection');
    await makePolicy(tenantId, { limitAmount: 100n });
    const held = await service.reserve(
      reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 30n }] }),
    );
    await service.settle({
      tenantId,
      reservationId: held.reservationIds[0]!,
      outcome: 'settled',
      confirmedQuantity: 11n,
      actor: 'test.service',
      evidence: { source: 'local_verified' },
    });
    const period = await periodFor(tenantId);
    const healthy = await service.checkPeriodProjection(tenantId, period.id);
    expect(healthy.matches).toBe(true);
    expect(healthy.projected).toEqual({
      reserved: 0n,
      consumed: 11n,
      uncertain: 0n,
      overage: 0n,
    });

    await db.$executeRaw`
      UPDATE resource_budget_periods
      SET consumed_amount = consumed_amount + 1, revision = revision + 1
      WHERE id = ${period.id}::uuid
    `;
    const tampered = await service.checkPeriodProjection(tenantId, period.id);
    expect(tampered.matches).toBe(false);
    expect(tampered.stored.consumed).toBe(12n);
    expect(tampered.projected.consumed).toBe(11n);
  });

  it('returns a tenant-scoped DTO without ledger internals', async () => {
    const tenantId = await makeTenant('budget-dto');
    await makePolicy(tenantId, { limitAmount: 50n });
    await service.reserve(
      reserveInput(tenantId, { units: [{ unit: 'input_tokens', quantity: 20n }] }),
    );
    const status = await service.readStatus({
      tenantId,
      operation: 'ai.generate',
      unit: 'input_tokens',
    });
    expect(status.kind).toBe('configured');
    expect(status.limit).toBe('50');
    expect(status.reserved).toBe('20');
    expect(status.available).toBe('30');
    expect(Object.keys(status).sort()).not.toEqual(
      expect.arrayContaining(['logicalRequestId', 'requestHash', 'evidence']),
    );
  });

  it('rejects evidence that could carry a prompt or a secret', async () => {
    const tenantId = await makeTenant('budget-evidence');
    await makePolicy(tenantId);
    await expect(
      service.reserve(reserveInput(tenantId, { evidence: { prompt: 'private text' } })),
    ).rejects.toMatchObject({ code: 'invalid_evidence' });
    const held = await service.reserve(reserveInput(tenantId));
    await expect(
      service.settle({
        tenantId,
        reservationId: held.reservationIds[0]!,
        outcome: 'settled',
        confirmedQuantity: 1n,
        actor: 'test.service',
        evidence: { source: 'provider_reported', headers: { authorization: 'x' } },
      }),
    ).rejects.toMatchObject({ code: 'invalid_evidence' });
  });
});
