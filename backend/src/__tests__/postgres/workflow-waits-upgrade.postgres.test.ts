import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8D.4B - 95 -> 96 upgrade verification.
 *
 * A database with real workflow execution evidence upgrades to the wait model
 * without data loss, without granting the resume permission and without
 * enabling the execution capability for any tenant.
 */
describe('Workflow waits migration upgrade 95 → 96', () => {
  const database = `workflow_wait_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `workflow-wait-upgrade-${randomUUID()}`);
  const short = randomUUID().slice(0, 8);
  const tenant = randomUUID();
  const user = randomUUID();
  const membership = randomUUID();
  const role = randomUUID();
  const definition = randomUUID();
  const version = randomUUID();
  const execution = randomUUID();
  const step = randomUUID();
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
      if (!Number.isFinite(prefix) || prefix > 95) continue;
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
        [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', schemaPath],
        { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
      );
    deploy();
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    // Evidence as written by the 95 physical schema.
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
      INSERT INTO tenant_roles (id, tenant_id, name, slug, updated_at)
      VALUES (${role}::uuid, ${tenant}::uuid, 'Legacy role', ${`role-${short}`}, now())`;
    await prisma.$executeRaw`
      INSERT INTO tenant_membership_roles (tenant_id, membership_id, tenant_role_id)
      VALUES (${tenant}::uuid, ${membership}::uuid, ${role}::uuid)`;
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
    await prisma.$executeRaw`
      INSERT INTO workflow_executions
        (id, tenant_id, definition_id, workflow_version_id, version_digest,
         initiated_by_user_id, input, request_hash, idempotency_key, correlation_id,
         deadline_at, updated_at)
      VALUES
        (${execution}::uuid, ${tenant}::uuid, ${definition}::uuid, ${version}::uuid, ${digest},
         ${user}::uuid, '{}'::jsonb, ${'b'.repeat(64)}, 'legacy-key', gen_random_uuid(),
         now() + interval '15 minutes', now())`;
    await prisma.$executeRaw`
      INSERT INTO workflow_step_executions
        (id, tenant_id, execution_id, step_id, step_type, status, depends_on,
         attempt_count, failure_count, max_attempts, updated_at)
      VALUES
        (${step}::uuid, ${tenant}::uuid, ${execution}::uuid, 'entry', 'validate_input',
         'ready', '[]'::jsonb, 0, 0, 5, now())`;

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

  it('preserves execution and step evidence', async () => {
    const executions = await prisma.$queryRaw<{ id: string; status: string }[]>`
      SELECT id, status::text AS status FROM workflow_executions WHERE id = ${execution}::uuid`;
    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({ id: execution, status: 'pending' });
    const steps = await prisma.$queryRaw<{ id: string; step_type: string }[]>`
      SELECT id, step_type FROM workflow_step_executions WHERE id = ${step}::uuid`;
    expect(steps[0]).toMatchObject({ id: step, step_type: 'validate_input' });
  });

  it('creates the wait model empty and seeds only the closed catalogue', async () => {
    for (const table of ['workflow_waits', 'workflow_event_inbox']) {
      const rows = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
        `SELECT count(*) AS count FROM "${table}"`,
      );
      expect(Number(rows[0]!.count)).toBe(0);
    }
    const catalog = await prisma.$queryRaw<{ event_type: string; status: string }[]>`
      SELECT event_type, status FROM workflow_event_catalog ORDER BY event_type`;
    expect(catalog).toEqual([
      { event_type: 'conversation.message_received', status: 'enabled' },
      { event_type: 'customer.information_provided', status: 'enabled' },
    ]);
  });

  it('keeps the resume permission catalogue-only and every gate off', async () => {
    const permission = await prisma.$queryRaw<{ id: string; is_system: boolean }[]>`
      SELECT id, is_system FROM permissions
      WHERE slug = 'tenant.workflows.execution.resume'`;
    expect(permission).toHaveLength(1);
    expect(permission[0]!.is_system).toBe(true);
    const grants = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM tenant_role_permissions
      WHERE permission_id = ${permission[0]!.id}::uuid`;
    expect(Number(grants[0]!.count)).toBe(0);
    const capabilities = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM tenant_capabilities
      WHERE capability = 'workflows_execution' AND enabled`;
    expect(Number(capabilities[0]!.count)).toBe(0);
  });

  it('accepts wait_for_event as a physically representable step type', async () => {
    const constraint = await prisma.$queryRaw<{ definition: string }[]>`
      SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conname = 'workflow_step_executions_step_type_check'`;
    expect(constraint[0]!.definition).toContain('wait_for_event');
  });
});
