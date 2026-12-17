import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8F.5.2 · real upgrade 105 -> 106.
 *
 * Migration 106 only widens the closed operation CHECKs to admit
 * `document.ocr`. Existing rows must survive unchanged, the new operation must
 * be accepted and an unknown operation must still be rejected. No unit, enum,
 * column or grant is added.
 */
describe('document OCR budget operation migration upgrade 105 -> 106', () => {
  const database = `document_ocr_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `document-ocr-upgrade-${randomUUID()}`);
  let admin: PrismaClient;
  let prisma: PrismaClient;
  let url: URL;
  let tenantId: string;
  let policyId: string;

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
      if (!Number.isFinite(number) || number > 105) continue;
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
    // Raw INSERT for the pre-106 snapshot (see external-effect upgrade test).
    tenantId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, updated_at)
      VALUES (${tenantId}::uuid, 'ocr-upgrade', ${`ocr-upgrade-${randomUUID()}`},
        ${`ocr-upgrade-${randomUUID()}@example.test`}, 'UTC', 'MXN', 'active', now())`;
    policyId = randomUUID();
    await prisma.$executeRawUnsafe(`
      INSERT INTO resource_budget_policies
        (id, tenant_id, provider_id, operation, unit, period_kind, limit_amount,
         version, effective_from, status, created_by, policy_digest, created_at, updated_at)
      VALUES
        ('${policyId}', '${tenantId}', NULL, 'document.process', 'document_pages', 'monthly', 10,
         1, '2020-01-01T00:00:00Z', 'active', 'test.operator', '${'a'.repeat(64)}',
         clock_timestamp(), clock_timestamp())
    `);
    // Before the upgrade the OCR operation is not in the closed CHECK.
    await expect(
      prisma.$executeRawUnsafe(`
        INSERT INTO resource_budget_policies
          (id, tenant_id, provider_id, operation, unit, period_kind, limit_amount,
           version, effective_from, status, created_by, policy_digest, created_at, updated_at)
        VALUES
          ('${randomUUID()}', '${tenantId}', NULL, 'document.ocr', 'document_pages', 'monthly', 10,
           1, '2020-01-01T00:00:00Z', 'active', 'test.operator', '${'b'.repeat(64)}',
           clock_timestamp(), clock_timestamp())
      `),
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
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    if (url) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    }
    await admin?.$disconnect();
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves the existing policy and admits document.ocr after the upgrade', async () => {
    const existing = await prisma.resourceBudgetPolicy.findUniqueOrThrow({ where: { id: policyId } });
    expect(existing.operation).toBe('document.process');
    expect(existing.limitAmount).toBe(10n);

    await prisma.$executeRawUnsafe(`
      INSERT INTO resource_budget_policies
        (id, tenant_id, provider_id, operation, unit, period_kind, limit_amount,
         version, effective_from, status, created_by, policy_digest, created_at, updated_at)
      VALUES
        ('${randomUUID()}', '${tenantId}', NULL, 'document.ocr', 'document_pages', 'monthly', 10,
         1, '2020-01-01T00:00:00Z', 'active', 'test.operator', '${'c'.repeat(64)}',
         clock_timestamp(), clock_timestamp())
    `);
    const ocrPolicies = await prisma.resourceBudgetPolicy.count({
      where: { tenantId, operation: 'document.ocr' },
    });
    expect(ocrPolicies).toBe(1);
  });

  it('still rejects an operation outside the closed catalogue', async () => {
    await expect(
      prisma.$executeRawUnsafe(`
        INSERT INTO resource_budget_policies
          (id, tenant_id, provider_id, operation, unit, period_kind, limit_amount,
           version, effective_from, status, created_by, policy_digest, created_at, updated_at)
        VALUES
          ('${randomUUID()}', '${tenantId}', NULL, 'document.unbounded', 'document_pages', 'monthly', 10,
           1, '2020-01-01T00:00:00Z', 'active', 'test.operator', '${'d'.repeat(64)}',
           clock_timestamp(), clock_timestamp())
      `),
    ).rejects.toThrow();
  });

  it('does not add a budget unit or an enum value', async () => {
    const units = await prisma.$queryRawUnsafe<Array<{ label: string }>>(
      'SELECT unnest(enum_range(NULL::resource_budget_unit))::text AS label',
    );
    expect(units.map((row) => row.label)).toEqual([
      'input_tokens',
      'output_tokens',
      'requests',
      'quotation_requests',
      'document_pages',
    ]);
  });
});
