import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8F.5.4.1 - real upgrade 106 -> 107.
 *
 * A database at 106 with an existing tenant upgrades additively: the tenant is
 * preserved, the new OpenAI operation exists only as `blocked`, the catalogue
 * stays immutable, and the structured-extraction effect columns/table enforce
 * their foreign keys.
 */
describe('Structured extraction provider effect upgrade 106 -> 107', () => {
  const database = `nexo_extraction_effect_upgrade_${randomUUID().replace(/-/g, '')}`;
  const schemaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-extraction-effect-'));
  const backendRoot = path.resolve(__dirname, '../../..');
  const tenantId = randomUUID();

  let admin: PrismaClient;
  let prisma: PrismaClient;

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    const migrationsSource = path.join(backendRoot, 'prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      const prefix = Number(entry.split('_')[0]);
      if (!Number.isFinite(prefix) || prefix > 106) continue;
      fs.cpSync(path.join(migrationsSource, entry), path.join(tempMigrations, entry), {
        recursive: true,
      });
    }
    fs.copyFileSync(
      path.join(backendRoot, 'prisma/schema.prisma'),
      path.join(schemaDir, 'schema.prisma'),
    );
    const deploy = (schemaPath: string) =>
      execFileSync(
        process.execPath,
        [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', schemaPath],
        { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
      );
    deploy(path.join(schemaDir, 'schema.prisma'));
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    // Raw INSERT for the pre-107 snapshot (see external-effect upgrade test).
    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, updated_at)
      VALUES (${tenantId}::uuid, 'Legacy extraction tenant', ${`legacy-extraction-${randomUUID()}`},
        'legacy-extraction@example.test', 'UTC', 'MXN', 'active', now())`;

    deploy(path.join(backendRoot, 'prisma/schema.prisma'));
  }, 300_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await admin.$executeRawUnsafe(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
             WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
          );
          await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
          break;
        } catch (error) {
          if (attempt === 2) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      await admin.$disconnect();
    }
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves the existing tenant', async () => {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    expect(tenant?.id).toBe(tenantId);
  });

  it('seeds the OpenAI Responses operation blocked', async () => {
    const rows = await prisma.$queryRaw<
      Array<{ availability: string; budget_operation: string; credential_operation: string }>
    >`SELECT availability, budget_operation, credential_operation
      FROM provider_operation_catalog
      WHERE provider_id = 'openai' AND operation = 'openai.responses.structured_extract'`;
    expect(rows).toEqual([
      {
        availability: 'blocked',
        budget_operation: 'extraction.structured',
        credential_operation: 'llm.openai.structured_extract',
      },
    ]);
  });

  it('keeps the provider catalogue immutable at runtime', async () => {
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO provider_operation_catalog
         (provider_id, operation, purpose, credential_operation, budget_operation,
          idempotency_mode, transport_profile, availability, requires_human_approval)
         VALUES ('openai', 'llm.extra', 'llm', 'llm.generate', 'ai.generate',
                 'none', 'https_json', 'blocked', TRUE)`,
      ),
    ).rejects.toThrow(/closed enumeration/);
    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE provider_operation_catalog SET availability = 'enabled'
         WHERE provider_id = 'openai' AND operation = 'openai.responses.structured_extract'`,
      ),
    ).rejects.toThrow(/closed enumeration/);
  });

  it('adds the verifiable structured job binding column and constraint', async () => {
    const columns = await prisma.$queryRaw<Array<{ column_name: string; is_nullable: string }>>`
      SELECT column_name, is_nullable
      FROM information_schema.columns
      WHERE table_name = 'external_effect_bindings'
        AND column_name = 'structured_extraction_job_id'`;
    expect(columns).toEqual([{ column_name: 'structured_extraction_job_id', is_nullable: 'YES' }]);

    const constraints = await prisma.$queryRaw<Array<{ conname: string }>>`
      SELECT conname FROM pg_constraint
      WHERE conname IN (
        'chk_external_effect_bindings_structured_job',
        'external_effect_bindings_structured_job_fkey'
      ) ORDER BY conname`;
    expect(constraints.map((row) => row.conname)).toEqual([
      'chk_external_effect_bindings_structured_job',
      'external_effect_bindings_structured_job_fkey',
    ]);
  });

  it('has the new external effect kind', async () => {
    const rows = await prisma.$queryRaw<Array<{ label: string }>>`
      SELECT unnest(enum_range(NULL::external_effect_kind))::text AS label`;
    expect(rows.map((row) => row.label)).toContain('structured_extraction_job');
  });

  it('creates the durable attempt table with tenant-bound foreign keys', async () => {
    const table = await prisma.$queryRaw<Array<{ regclass: string | null }>>`
      SELECT to_regclass('structured_extraction_dispatch_attempts')::text AS regclass`;
    expect(table[0]?.regclass).toBe('structured_extraction_dispatch_attempts');

    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO structured_extraction_dispatch_attempts
         (tenant_id, job_id, binding_id, attempt_ordinal, attempt_token,
          adapter_version, provider_id, model, request_hash, request_digest,
          schema_digest, outcome, updated_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 1, $4::uuid,
                 'openai-responses-1', 'openai', 'gpt-5.4-mini-2026-03-17',
                 repeat('a', 64), repeat('b', 64), repeat('c', 64), 'dispatched', now())`,
        tenantId,
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ),
    ).rejects.toThrow(/structured extraction effect|foreign key|violates/i);
  });
});
