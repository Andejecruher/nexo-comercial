import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.7B upgrade verification: a database migrated to 82 with legacy bulk
 * and export fixtures upgrades to 83 without assigning ownership or
 * reclassifying data, while the new integrity guarantees become active.
 */
describe('Durable job ownership migration upgrade', () => {
  const database = `durable_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `durable-upgrade-${randomUUID()}`);
  let admin: PrismaClient;
  let prisma: PrismaClient;

  const tenantA = randomUUID();
  const actor = randomUUID();
  const citizenHist = randomUUID();
  const citizenA = randomUUID();
  const conversationHist = randomUUID();
  const conversationA = randomUUID();
  const bulkJob = randomUUID();
  const bulkItem = randomUUID();
  const exportJob = randomUUID();
  const short = randomUUID().slice(0, 8);

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    // Stop the chain at 82 regardless of later migrations.
    const migrationsSource = path.resolve(__dirname, '../../../prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      if (Number(entry.split('_')[0]) > 82) continue;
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

    // Fixtures written against the 82 physical schema.
    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, created_at, updated_at)
      VALUES (${tenantA}::uuid, 'Durable A', ${`durable-a-${database}`}, 'a@example.test', 'UTC', 'MXN', 'active', now(), now())`;
    await prisma.$executeRaw`
      INSERT INTO users (id, email, hashed_password, created_at, updated_at)
      VALUES (${actor}::uuid, ${`durable-actor-${database}@example.test`}, 'hash', now(), now())`;
    await prisma.$executeRaw`
      INSERT INTO citizens (id, citizen_tenant_id, phone, created_at, updated_at)
      VALUES (${citizenHist}::uuid, NULL, ${`+5255${short}01`}, now(), now()),
             (${citizenA}::uuid, ${tenantA}::uuid, ${`+5255${short}02`}, now(), now())`;
    await prisma.$executeRaw`
      INSERT INTO conversations (id, citizen_id, conversation_tenant_id, created_at, updated_at)
      VALUES (${conversationHist}::uuid, ${citizenHist}::uuid, NULL, now(), now()),
             (${conversationA}::uuid, ${citizenA}::uuid, ${tenantA}::uuid, now(), now())`;
    await prisma.$executeRaw`
      INSERT INTO conversation_bulk_jobs (id, "actorId", "requestKey", "payloadHash", payload, "createdAt")
      VALUES (${bulkJob}::uuid, ${actor}::uuid, ${randomUUID()}::uuid, 'hash',
              '{"action":"activate_bot","conversation_ids":[]}'::jsonb, now())`;
    await prisma.$executeRaw`
      INSERT INTO conversation_bulk_items (id, "jobId", "conversationId", status)
      VALUES (${bulkItem}::uuid, ${bulkJob}::uuid, ${conversationHist}::uuid, 'pending')`;
    await prisma.$executeRaw`
      INSERT INTO export_jobs
        (id, module, filters_json, scope_snapshot, status, requested_by_user_id, expires_at, created_at, updated_at)
      VALUES (${exportJob}::uuid, 'citizens', '{}'::jsonb, '{"kind":"admin"}'::jsonb, 'ready',
              ${randomUUID()}::uuid, now() + interval '1 day', now(), now())`;

    // Apply 83 on the same database.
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

  it('preserves legacy rows and assigns no ownership', async () => {
    const jobs = await prisma.$queryRaw<
      Array<{ id: string; tenant_id: string | null; membership_id: string | null }>
    >`SELECT id, tenant_id, membership_id FROM conversation_bulk_jobs`;
    expect(jobs).toEqual([{ id: bulkJob, tenant_id: null, membership_id: null }]);

    const items = await prisma.$queryRaw<Array<{ id: string; jobId: string }>>`
      SELECT id, "jobId" FROM conversation_bulk_items`;
    expect(items).toEqual([{ id: bulkItem, jobId: bulkJob }]);

    const exports = await prisma.$queryRaw<Array<{ id: string; authorization_kind: string | null }>>`
      SELECT id, authorization_kind FROM export_jobs`;
    expect(exports).toEqual([{ id: exportJob, authorization_kind: null }]);
  });

  it('installs the ownership guarantees', async () => {
    const triggers = await prisma.$queryRaw<Array<{ tgname: string }>>`
      SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN (
        'conversation_bulk_jobs_owner_immutable',
        'conversation_bulk_items_owner_consistent',
        'export_jobs_authorization_immutable'
      ) ORDER BY tgname`;
    expect(triggers.map((row) => row.tgname)).toEqual([
      'conversation_bulk_items_owner_consistent',
      'conversation_bulk_jobs_owner_immutable',
      'export_jobs_authorization_immutable',
    ]);
    const constraints = await prisma.$queryRaw<Array<{ conname: string }>>`
      SELECT conname FROM pg_constraint WHERE conname IN (
        'conversation_bulk_jobs_tenant_id_fkey',
        'conversation_bulk_jobs_membership_fkey',
        'export_jobs_authorization_kind_check'
      ) ORDER BY conname`;
    expect(constraints).toHaveLength(3);
  });

  it('still rejects ownership changes and cross-scope items after the upgrade', async () => {
    await expect(
      prisma.$executeRaw`UPDATE conversation_bulk_jobs SET tenant_id = ${tenantA}::uuid WHERE id = ${bulkJob}::uuid`,
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.$executeRaw`
        INSERT INTO conversation_bulk_items (id, "jobId", "conversationId", status)
        VALUES (${randomUUID()}::uuid, ${bulkJob}::uuid, ${conversationA}::uuid, 'pending')`,
    ).rejects.toThrow(/cross-tenant conversation bulk item/);
    await expect(
      prisma.$executeRaw`
        INSERT INTO export_jobs
          (id, module, filters_json, scope_snapshot, status, requested_by_user_id, expires_at, created_at, updated_at)
        VALUES (${randomUUID()}::uuid, 'citizens', '{}'::jsonb, '{"kind":"admin"}'::jsonb, 'queued',
                ${randomUUID()}::uuid, now() + interval '1 day', now(), now())`,
    ).rejects.toThrow(/explicit authorization class/);
  });
});
