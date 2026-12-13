import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.7C upgrade verification: a database migrated to 83 upgrades to 84
 * additively. Existing fixed-window counters and identity lockouts are
 * preserved, no bucket is backfilled and no budget is granted.
 */
describe('Distributed rate limiting migration upgrade', () => {
  const database = `rate_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `rate-upgrade-${randomUUID()}`);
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
      if (Number(entry.split('_')[0]) > 83) continue;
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
      INSERT INTO rate_limit_counters (scope, bucket_key, window_start, count, updated_at)
      VALUES ('login_ip', '203.0.113.10', now() - interval '1 minute', 7, now())`;

    // Apply 84 on the same database.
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
  }, 180000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}"`);
      await admin.$disconnect();
    }
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves existing counters and creates an empty bucket table', async () => {
    const counters = await prisma.$queryRaw<Array<{ scope: string; count: number }>>`
      SELECT scope, count FROM rate_limit_counters WHERE scope = 'login_ip'`;
    expect(counters).toEqual([{ scope: 'login_ip', count: 7 }]);

    const buckets = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) AS count FROM rate_limit_buckets`;
    expect(Number(buckets[0]!.count)).toBe(0);
  });

  it('enforces non-negative tokens and unique bucket identity', async () => {
    await expect(
      prisma.$executeRaw`
        INSERT INTO rate_limit_buckets (policy, dimension, bucket_key, tokens, updated_at)
        VALUES ('outbound_message', 'line', 'k1', -1, clock_timestamp())`,
    ).rejects.toThrow();

    await prisma.$executeRaw`
      INSERT INTO rate_limit_buckets (policy, dimension, bucket_key, tokens, updated_at)
      VALUES ('outbound_message', 'line', 'k1', 1, clock_timestamp())`;
    await expect(
      prisma.$executeRaw`
        INSERT INTO rate_limit_buckets (policy, dimension, bucket_key, tokens, updated_at)
        VALUES ('outbound_message', 'line', 'k1', 1, clock_timestamp())`,
    ).rejects.toThrow();
  });
});
