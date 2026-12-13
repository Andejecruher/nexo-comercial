import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.7D upgrade verification: a database migrated to 84 upgrades to 85
 * additively. Existing outbox/inbox rows are preserved, the parking columns get
 * safe defaults, no scheduler cursor is invented and no capacity is granted.
 */
describe('fairness and concurrency migration upgrade', () => {
  const database = `fairness_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `fairness-upgrade-${randomUUID()}`);
  let admin: PrismaClient;
  let prisma: PrismaClient;
  let inboxId: string;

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
      if (Number(entry.split('_')[0]) > 84) continue;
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
    inboxId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO inbox_events (id, wamid, phone, payload)
      VALUES (${inboxId}::uuid, ${`wamid-upgrade-${inboxId}`}, '521100000000', '{}'::jsonb)`;
    await prisma.$executeRaw`
      INSERT INTO outbox_events (phone, payload, idempotency_key)
      VALUES ('521100000000', '{}'::jsonb, ${`upgrade-${inboxId}`})`;

    // Apply 85 on the same database.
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
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}"`);
      await admin.$disconnect();
    }
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves inbox rows and defaults the parking columns', async () => {
    const rows = await prisma.$queryRaw<
      Array<{ parked_until: Date | null; park_count: number }>
    >`SELECT parked_until, park_count FROM inbox_events WHERE id = ${inboxId}::uuid`;
    expect(rows).toEqual([{ parked_until: null, park_count: 0 }]);
  });

  it('preserves outbox rows and creates empty coordination tables', async () => {
    expect(await prisma.outboxEvent.count()).toBe(1);
    expect(await prisma.tenantWorkScheduler.count()).toBe(0);
    expect(await prisma.concurrencyResource.count()).toBe(0);
    expect(await prisma.concurrencyLease.count()).toBe(0);
  });

  it('enforces positive capacity and coherent lease expiry', async () => {
    await expect(
      prisma.$executeRaw`
        INSERT INTO concurrency_resources (resource_type, resource_key, capacity)
        VALUES ('tenant', 'k1', 0)`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`
        INSERT INTO concurrency_leases
          (resource_type, resource_key, holder_id, holder_token, job_kind,
           acquired_at, renewed_at, expires_at)
        VALUES ('tenant', 'k1', 'h', 'token-1', 'messaging', now(), now(), now() - interval '1 second')`,
    ).rejects.toThrow();
  });
});
