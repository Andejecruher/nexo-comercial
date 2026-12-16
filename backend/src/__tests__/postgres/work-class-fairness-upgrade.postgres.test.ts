import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8D.5.1 - real upgrade 96 -> 97.
 *
 * A database at migration 96 (single-column cursor primary key) is upgraded
 * additively to 97 (partitioned by work class). The existing cursor row must be
 * preserved as the `outbox` row, a second class must be insertable, the closed
 * catalogue must reject arbitrary values and the old single-column conflict
 * target must fail instead of silently corrupting coordination.
 */
describe('work class fairness migration upgrade 96 -> 97', () => {
  const database = `work_class_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `work-class-upgrade-${randomUUID()}`);
  const tenantId = randomUUID();
  const servedAt = new Date('2026-01-02T03:04:05.000Z');
  const deferredUntil = new Date('2026-01-02T03:05:05.000Z');
  let admin: PrismaClient;
  let prisma: PrismaClient;

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    const migrationsSource = path.resolve(__dirname, '../../../prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      if (Number(entry.split('_')[0]) > 96) continue;
      fs.cpSync(path.join(migrationsSource, entry), path.join(tempMigrations, entry), {
        recursive: true,
      });
    }
    fs.copyFileSync(
      path.resolve(__dirname, '../../../prisma/schema.prisma'),
      path.join(schemaDir, 'schema.prisma'),
    );
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        path.join(schemaDir, 'schema.prisma'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );

    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    await prisma.$executeRaw`
      INSERT INTO tenant_work_scheduler
        (tenant_id, last_served_at, deferred_until, last_defer_reason)
      VALUES
        (${tenantId}::uuid, ${servedAt}, ${deferredUntil}, 'RATE_LIMIT_DEFERRED')`;

    // Apply 97 on the same database.
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        path.resolve(__dirname, '../../../prisma/schema.prisma'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.$disconnect();
    }
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves the previous cursor as the outbox row', async () => {
    const rows = await prisma.$queryRaw<
      Array<{ work_class: string; last_served_at: Date; deferred_until: Date; last_defer_reason: string }>
    >`SELECT work_class, last_served_at, deferred_until, last_defer_reason
      FROM tenant_work_scheduler WHERE tenant_id = ${tenantId}::uuid`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.work_class).toBe('outbox');
    expect(rows[0]!.last_served_at.toISOString()).toBe(servedAt.toISOString());
    expect(rows[0]!.deferred_until.toISOString()).toBe(deferredUntil.toISOString());
    expect(rows[0]!.last_defer_reason).toBe('RATE_LIMIT_DEFERRED');
  });

  it('accepts an independent row per work class and keeps the composite key', async () => {
    await prisma.$executeRaw`
      INSERT INTO tenant_work_scheduler (tenant_id, work_class, last_served_at)
      VALUES (${tenantId}::uuid, 'bulk', clock_timestamp())`;
    expect(
      await prisma.tenantWorkScheduler.count({ where: { tenantId } }),
    ).toBe(2);

    await expect(
      prisma.$executeRaw`
        INSERT INTO tenant_work_scheduler (tenant_id, work_class)
        VALUES (${tenantId}::uuid, 'outbox')`,
    ).rejects.toThrow();
  });

  it('rejects work classes outside the closed catalogue', async () => {
    await expect(
      prisma.$executeRaw`
        INSERT INTO tenant_work_scheduler (tenant_id, work_class)
        VALUES (${tenantId}::uuid, 'from-the-payload')`,
    ).rejects.toThrow();
  });

  it('fails the old single-column conflict target instead of miscoordinating', async () => {
    // Pre-97 workers use ON CONFLICT (tenant_id). With the partitioned key there
    // is no matching unique constraint, so the write fails closed. This is why
    // the migration requires a coordinated consumer upgrade.
    await expect(
      prisma.$executeRaw`
        INSERT INTO tenant_work_scheduler (tenant_id, last_served_at)
        VALUES (${tenantId}::uuid, clock_timestamp())
        ON CONFLICT (tenant_id) DO UPDATE SET last_served_at = EXCLUDED.last_served_at`,
    ).rejects.toThrow();
  });

  it('replaces the superseded single-column indexes', async () => {
    const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'tenant_work_scheduler' ORDER BY indexname`;
    const names = indexes.map((row) => row.indexname);
    expect(names).toContain('tenant_work_scheduler_work_class_last_served_at_idx');
    expect(names).toContain('tenant_work_scheduler_work_class_deferred_until_idx');
    expect(names).not.toContain('tenant_work_scheduler_last_served_at_idx');
    expect(names).not.toContain('tenant_work_scheduler_deferred_until_idx');
  });
});
