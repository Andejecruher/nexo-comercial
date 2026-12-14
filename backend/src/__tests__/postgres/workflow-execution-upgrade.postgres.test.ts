import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8D.2B - 92 -> 93 upgrade verification.
 *
 * A database with real workflow configuration (definition, published immutable
 * version, tenant membership) upgrades to the execution aggregate without data
 * loss, without granting the new execution permissions and without enabling the
 * `workflows_execution` capability for any tenant.
 */
describe('Workflow execution migration upgrade 92 → 93', () => {
  const database = `workflow_exec_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `workflow-exec-upgrade-${randomUUID()}`);
  const short = randomUUID().slice(0, 8);
  const tenant = randomUUID();
  const user = randomUUID();
  const membership = randomUUID();
  const definition = randomUUID();
  const version = randomUUID();
  const digest = 'a'.repeat(64);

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
      const prefix = Number(entry.split('_')[0]);
      if (!Number.isFinite(prefix) || prefix > 92) continue;
      fs.cpSync(path.join(migrationsSource, entry), path.join(tempMigrations, entry), {
        recursive: true,
      });
    }
    fs.copyFileSync(
      path.resolve(__dirname, '../../../prisma/schema.prisma'),
      path.join(schemaDir, 'schema.prisma'),
    );
    const deploy = (schemaPath = path.join(schemaDir, 'schema.prisma')) =>
      execFileSync(
        process.execPath,
        [
          require.resolve('prisma/build/index.js'),
          'migrate',
          'deploy',
          '--schema',
          schemaPath,
        ],
        { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
      );
    deploy();
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    // Evidence as written by the 92 physical schema.
    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, updated_at)
      VALUES (${tenant}::uuid, ${`Tenant ${short}`}, ${`tenant-${short}`},
        ${`tenant-${short}@example.test`}, 'UTC', 'MXN', 'active', now())`;
    await prisma.$executeRaw`
      INSERT INTO users (id, email, hashed_password, updated_at)
      VALUES (${user}::uuid, ${`user-${short}@example.test`}, 'x', now())`;
    await prisma.$executeRaw`
      INSERT INTO tenant_memberships (id, tenant_id, user_id, status, updated_at)
      VALUES (${membership}::uuid, ${tenant}::uuid, ${user}::uuid, 'active', now())`;
    await prisma.$executeRaw`
      INSERT INTO workflow_definitions (id, tenant_id, name, slug, created_by_user_id, updated_at)
      VALUES (${definition}::uuid, ${tenant}::uuid, 'Legacy workflow', ${`legacy-${short}`},
        ${user}::uuid, now())`;
    await prisma.$executeRaw`
      INSERT INTO workflow_versions (id, tenant_id, definition_id, version, status, graph,
        input_schema, output_schema, "references", digest, created_by_user_id,
        published_by_user_id, published_at, updated_at)
      VALUES (${version}::uuid, ${tenant}::uuid, ${definition}::uuid, 1, 'published',
        '{"start":"entry","steps":[{"id":"entry","type":"validate_input","config":{"schema":{"type":"object","properties":{},"additionalProperties":false}}},{"id":"done","type":"finish","dependsOn":["entry"],"config":{}}]}'::jsonb,
        '{"type":"object","properties":{},"additionalProperties":false}'::jsonb,
        '{"type":"object","properties":{},"additionalProperties":false}'::jsonb,
        '{}'::jsonb, ${digest}, ${user}::uuid, ${user}::uuid, now(), now())`;
    await prisma.$executeRaw`
      UPDATE workflow_definitions SET published_version_id = ${version}::uuid
      WHERE id = ${definition}::uuid`;

    // Upgrade to 93 using the real migrations directory (1..92 are recorded).
    deploy(path.resolve(__dirname, '../../../prisma/schema.prisma'));
  }, 300_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await admin.$executeRawUnsafe(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
          );
          await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
          break;
        } catch (error) {
          if (attempt === 2) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        }
      }
    }
    await admin.$disconnect();
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves workflow configuration evidence', async () => {
    const rows = await prisma.$queryRaw<{ id: string; status: string; digest: string }[]>`
      SELECT id, status::text AS status, digest FROM workflow_versions WHERE id = ${version}::uuid`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: version, status: 'published', digest });
    const definitions = await prisma.$queryRaw<{ published_version_id: string }[]>`
      SELECT published_version_id FROM workflow_definitions WHERE id = ${definition}::uuid`;
    expect(definitions[0]!.published_version_id).toBe(version);
  });

  it('creates the execution aggregate empty and keeps controls default-off', async () => {
    for (const table of ['workflow_executions', 'workflow_step_executions', 'workflow_step_attempts']) {
      const rows = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
        `SELECT count(*)::bigint AS count FROM "${table}"`,
      );
      expect(Number(rows[0]!.count)).toBe(0);
    }
    const permissions = await prisma.permission.findMany({
      where: {
        slug: {
          in: [
            'tenant.workflows.execution.start',
            'tenant.workflows.execution.read',
            'tenant.workflows.execution.cancel',
          ],
        },
      },
    });
    expect(permissions).toHaveLength(3);
    expect(
      await prisma.tenantRolePermission.count({
        where: { permissionId: { in: permissions.map((row) => row.id) } },
      }),
    ).toBe(0);
    expect(
      await prisma.tenantCapability.count({ where: { capability: 'workflows_execution' } }),
    ).toBe(0);

    // The new enum value is usable after the migration committed.
    await prisma.$executeRaw`
      INSERT INTO tenant_capabilities (id, tenant_id, capability, enabled, enabled_at,
        enabled_by, updated_at)
      VALUES (gen_random_uuid(), ${tenant}::uuid, 'workflows_execution', true, now(),
        ${user}::uuid, now())`;
    expect(
      await prisma.tenantCapability.count({ where: { tenantId: tenant, capability: 'workflows_execution' } }),
    ).toBe(1);
  });

  it('admits an execution against the pre-upgrade published version and enforces the pinned digest', async () => {
    const execution = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO workflow_executions (id, tenant_id, definition_id, workflow_version_id,
        version_digest, initiated_by_user_id, input, request_hash, idempotency_key,
        correlation_id, updated_at)
      VALUES (${execution}::uuid, ${tenant}::uuid, ${definition}::uuid, ${version}::uuid,
        ${digest}, ${user}::uuid, '{}'::jsonb, repeat('b', 64), 'upgrade-key',
        gen_random_uuid(), now())`;
    expect(await prisma.workflowExecution.count({ where: { id: execution } })).toBe(1);

    await expect(
      prisma.$executeRaw`
        INSERT INTO workflow_executions (id, tenant_id, definition_id, workflow_version_id,
          version_digest, initiated_by_user_id, input, request_hash, idempotency_key,
          correlation_id, updated_at)
        VALUES (gen_random_uuid(), ${tenant}::uuid, ${definition}::uuid, ${version}::uuid,
          ${'c'.repeat(64)}, ${user}::uuid, '{}'::jsonb, repeat('b', 64), 'upgrade-key-2',
          gen_random_uuid(), now())`,
    ).rejects.toThrow(/digest does not match/);
  });
});
