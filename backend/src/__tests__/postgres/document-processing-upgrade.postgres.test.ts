import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8E.3 - real upgrade 98 -> 99.
 *
 * A database at migration 98 is upgraded additively. An existing private
 * attachment must survive, the closed work class catalogue must gain the real
 * `document` consumer, and the composite ownership FK must reject a
 * cross-tenant job physically.
 */
describe('private document processing migration upgrade 98 -> 99', () => {
  const database = `document_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `document-upgrade-${randomUUID()}`);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const attachmentId = randomUUID();
  let admin: PrismaClient;
  let prisma: PrismaClient;
  let url: URL;

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    const migrationsSource = path.resolve(__dirname, '../../../prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      const number = Number(entry.split('_')[0]);
      if (!Number.isFinite(number) || number > 98) continue;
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
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, updated_at)
      VALUES (${tenantA}::uuid, 'upgrade-a', ${`upgrade-a-${randomUUID()}`},
              'upgrade-a@example.test', 'UTC', 'MXN', clock_timestamp()),
             (${tenantB}::uuid, 'upgrade-b', ${`upgrade-b-${randomUUID()}`},
              'upgrade-b@example.test', 'UTC', 'MXN', clock_timestamp())`;
    await prisma.$executeRaw`
      INSERT INTO attachments (id, tenant_id, storage_key, mime_type, file_size_bytes,
                               checksum_sha256, processing_state)
      VALUES (${attachmentId}::uuid, ${tenantA}::uuid,
              ${`tenants/${tenantA}/messages/${randomUUID()}/${attachmentId}-synthetic.pdf`},
              'application/pdf', 128, ${'a'.repeat(64)}, 'stored')`;

    // Before 99 the catalogue is closed without the document class.
    await expect(
      prisma.$executeRaw`
        INSERT INTO tenant_work_scheduler (tenant_id, work_class)
        VALUES (${tenantA}::uuid, 'document')`,
    ).rejects.toThrow();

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
  }, 240_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.$disconnect();
    }
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves the existing attachment and its tenant ownership', async () => {
    const row = await prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId } });
    expect(row.tenantId).toBe(tenantA);
    expect(row.processingState).toBe('stored');
    expect(row.storageKey).toContain(`/tenants/${tenantA}/`.slice(1));
  });

  it('accepts the document work class after the closed catalogue is extended', async () => {
    await prisma.$executeRaw`
      INSERT INTO tenant_work_scheduler (tenant_id, work_class)
      VALUES (${tenantA}::uuid, 'document')`;
    expect(
      await prisma.tenantWorkScheduler.count({ where: { tenantId: tenantA, workClass: 'document' } }),
    ).toBe(1);
  });

  it('rejects a cross-tenant job through the composite ownership FK', async () => {
    const actor = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO users (id, email, hashed_password, full_name, is_active, updated_at)
      VALUES (${actor}::uuid, ${`upgrade-${randomUUID()}@example.test`}, 'test-only-hash',
              'upgrade actor', true, clock_timestamp())`;
    await expect(
      prisma.$executeRaw`
        INSERT INTO document_processing_jobs
          (id, tenant_id, attachment_id, actor_user_id, correlation_id,
           source_content_sha256, processing_profile, extractor_version,
           request_hash, idempotency_key, deadline_at, updated_at)
        VALUES
          (gen_random_uuid(), ${tenantB}::uuid, ${attachmentId}::uuid, ${actor}::uuid,
           gen_random_uuid(), ${'b'.repeat(64)}, 'native_then_ocr_v1', 'document-pipeline-1',
           ${'c'.repeat(64)}, ${'d'.repeat(64)}, clock_timestamp() + interval '5 minutes',
           clock_timestamp())`,
    ).rejects.toThrow();
  });
});
