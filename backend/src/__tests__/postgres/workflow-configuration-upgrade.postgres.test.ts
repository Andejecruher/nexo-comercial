import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8D.1D — 91 → 92 upgrade verification.
 *
 * A database with real commercial and AI evidence upgrades to the workflow
 * configuration aggregate without losing data, without granting the new
 * permissions and without enabling any capability. Fresh creation is covered
 * elsewhere; an upgrade can leave a state a fresh schema test never sees.
 */
describe('Workflow configuration migration upgrade 91 → 92', () => {
  const database = `workflow_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `workflow-upgrade-${randomUUID()}`);
  const short = randomUUID().slice(0, 8);
  const tenant = randomUUID();
  const user = randomUUID();
  const agent = randomUUID();
  const topic = randomUUID();
  const prompt = randomUUID();
  const tool = randomUUID();
  const line = randomUUID();
  const citizen = randomUUID();
  const conversation = randomUUID();
  const message = randomUUID();
  const run = randomUUID();
  const call = randomUUID();
  const membership = randomUUID();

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
    const copyUpTo = (max: number) => {
      for (const entry of fs.readdirSync(migrationsSource)) {
        const prefix = Number(entry.split('_')[0]);
        if (!Number.isFinite(prefix) || prefix > max) continue;
        fs.cpSync(path.join(migrationsSource, entry), path.join(tempMigrations, entry), {
          recursive: true,
        });
      }
    };
    copyUpTo(91);
    fs.copyFileSync(
      path.resolve(__dirname, '../../../prisma/schema.prisma'),
      path.join(schemaDir, 'schema.prisma'),
    );
    const deploy = () =>
      execFileSync(
        process.execPath,
        [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(schemaDir, 'schema.prisma')],
        { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
      );
    deploy();

    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    // ── Evidence written against the 91 physical schema ────────────────────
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
    const role = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO tenant_roles (id, tenant_id, name, slug, updated_at)
      VALUES (${role}::uuid, ${tenant}::uuid, 'Legacy role', ${`role-${short}`}, now())`;
    await prisma.$executeRaw`
      INSERT INTO tenant_membership_roles (tenant_id, membership_id, tenant_role_id)
      VALUES (${tenant}::uuid, ${membership}::uuid, ${role}::uuid)`;
    const workspacePermission = await prisma.permission.findUniqueOrThrow({
      where: { slug: 'tenant.workspace.read' },
    });
    await prisma.$executeRaw`
      INSERT INTO tenant_role_permissions (tenant_id, tenant_role_id, permission_id)
      VALUES (${tenant}::uuid, ${role}::uuid, ${workspacePermission.id}::uuid)`;

    await prisma.$executeRaw`
      INSERT INTO ai_agents (id, slug, name, provider, model, updated_at)
      VALUES (${agent}::uuid, ${`agent-${short}`}, 'Legacy agent', 'openai', 'model', now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_topics (id, slug, name, updated_at)
      VALUES (${topic}::uuid, ${`topic-${short}`}, 'Legacy topic', now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_prompts (id, topic_id, name, content, updated_at)
      VALUES (${prompt}::uuid, ${topic}::uuid, 'Legacy prompt', 'legacy prompt content', now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_tools (id, name, description, kind, internal_key, updated_at)
      VALUES (${tool}::uuid, ${`tool-${short}`}, 'Legacy tool', 'internal', 'createCitizen', now())`;
    await prisma.$executeRaw`
      INSERT INTO communication_lines (id, external_identifier, display_name, agent_id, ai_enabled, updated_at)
      VALUES (${line}::uuid, ${`line-${short}`}, 'Legacy line', ${agent}::uuid, true, now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_agent_topics (id, agent_id, topic_id, prompt_id, updated_at)
      VALUES (${randomUUID()}::uuid, ${agent}::uuid, ${topic}::uuid, ${prompt}::uuid, now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_topic_tools (id, topic_id, tool_id)
      VALUES (${randomUUID()}::uuid, ${topic}::uuid, ${tool}::uuid)`;

    await prisma.$executeRaw`
      INSERT INTO citizens (id, name, updated_at)
      VALUES (${citizen}::uuid, 'Legacy contact', now())`;
    await prisma.$executeRaw`
      INSERT INTO conversations (id, citizen_id, updated_at)
      VALUES (${conversation}::uuid, ${citizen}::uuid, now())`;
    await prisma.$executeRaw`
      INSERT INTO conversation_meta (id, conversation_id, communication_line_id, updated_at)
      VALUES (${randomUUID()}::uuid, ${conversation}::uuid, ${line}::uuid, now())`;
    await prisma.$executeRaw`
      INSERT INTO messages (id, conversation_id, direction, body)
      VALUES (${message}::uuid, ${conversation}::uuid, 'inbound', 'legacy inbound')`;
    await prisma.$executeRaw`
      INSERT INTO ai_runs (id, conversation_id, citizen_id, communication_line_id, agent_id,
        topic_id, prompt_id, provider, model, input_message, prompt_snapshot)
      VALUES (${run}::uuid, ${conversation}::uuid, ${citizen}::uuid, ${line}::uuid,
        ${agent}::uuid, ${topic}::uuid, ${prompt}::uuid, 'openai', 'fake',
        'synthetic historical input', 'synthetic historical prompt')`;
    await prisma.$executeRaw`
      INSERT INTO ai_tool_calls (id, run_id, tool_id, tool_name)
      VALUES (${call}::uuid, ${run}::uuid, ${tool}::uuid, 'legacy-tool')`;

    // Deploy exactly 92 on top of the historical data.
    copyUpTo(92);
    deploy();
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
      );
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.$disconnect();
    }
  });

  it('applies 92 without modifying the previous migration chain', async () => {
    const expected = fs
      .readdirSync(path.resolve(__dirname, '../../../prisma/migrations'))
      .filter((entry) => /^\d{14}_/.test(entry) && Number(entry.split('_')[0]) <= 92).length;
    const applied = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
    expect(applied[0].count).toBe(expected);
  });

  it('preserves tenants, memberships, agents, topics, prompts, tools, AiRun and AiToolCall', async () => {
    // Raw read: the current client selects columns that do not exist in the
    // pre-92 snapshot this upgrade test stops at.
    const tenantRows = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM tenants WHERE id = ${tenant}::uuid`;
    expect(tenantRows[0]).toMatchObject({ status: 'active' });
    expect(await prisma.tenantMembership.findUniqueOrThrow({ where: { id: membership } })).toMatchObject({
      tenantId: tenant,
      userId: user,
      status: 'active',
    });
    expect(await prisma.aiAgent.findUniqueOrThrow({ where: { id: agent } })).toMatchObject({
      slug: `agent-${short}`,
    });
    expect(await prisma.aiTopic.findUniqueOrThrow({ where: { id: topic } })).toMatchObject({
      slug: `topic-${short}`,
    });
    expect(await prisma.aiPrompt.findUniqueOrThrow({ where: { id: prompt } })).toMatchObject({
      content: 'legacy prompt content',
    });
    expect(await prisma.aiTool.findUniqueOrThrow({ where: { id: tool } })).toMatchObject({
      internalKey: 'createCitizen',
    });
    // This database is intentionally pinned at migration 92; the current
    // generated client knows columns added later, so legacy evidence is read
    // with an explicit raw projection.
    const [legacyRun] = await prisma.$queryRaw<{ inputMessage: string; promptSnapshot: string }[]>`
      SELECT input_message AS "inputMessage", prompt_snapshot AS "promptSnapshot"
      FROM ai_runs WHERE id = ${run}::uuid`;
    expect(legacyRun).toMatchObject({
      inputMessage: 'synthetic historical input',
      promptSnapshot: 'synthetic historical prompt',
    });
    const [legacyCall] = await prisma.$queryRaw<{ runId: string }[]>`
      SELECT run_id AS "runId" FROM ai_tool_calls WHERE id = ${call}::uuid`;
    expect(legacyCall).toMatchObject({ runId: run });
  });

  it('creates the new tables, foreign keys, indexes, checks and triggers', async () => {
    const tables = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('workflow_definitions', 'workflow_versions')`;
    expect(tables.map((row) => row.table_name).sort()).toEqual([
      'workflow_definitions',
      'workflow_versions',
    ]);

    const constraints = await prisma.$queryRaw<{ conname: string; contype: string }[]>`
      SELECT conname, contype::text AS contype FROM pg_constraint
      WHERE conrelid IN ('workflow_definitions'::regclass, 'workflow_versions'::regclass)`;
    const names = constraints.map((row) => row.conname);
    for (const expected of [
      'workflow_definitions_tenant_id_fkey',
      'workflow_definitions_created_by_user_id_fkey',
      'workflow_definitions_published_version_id_fkey',
      'workflow_versions_tenant_id_fkey',
      'workflow_versions_tenant_id_definition_id_fkey',
      'workflow_versions_created_by_user_id_fkey',
      'workflow_versions_published_by_user_id_fkey',
      'workflow_versions_identity_check',
      'workflow_versions_digest_check',
      'workflow_versions_publication_check',
      'workflow_versions_document_check',
    ]) {
      expect(names).toContain(expected);
    }

    const indexes = await prisma.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes
      WHERE tablename IN ('workflow_definitions', 'workflow_versions')`;
    for (const expected of [
      'uq_workflow_definitions_tenant_slug',
      'uq_workflow_definitions_tenant_id_id',
      'uq_workflow_definitions_published_version',
      'idx_workflow_definitions_tenant_status',
      'uq_workflow_versions_definition_version',
      'uq_workflow_versions_tenant_definition_id',
      'idx_workflow_versions_tenant_definition',
    ]) {
      expect(indexes.map((row) => row.indexname)).toContain(expected);
    }

    const triggers = await prisma.$queryRaw<{ tgname: string }[]>`
      SELECT tgname FROM pg_trigger
      WHERE tgrelid IN ('workflow_definitions'::regclass, 'workflow_versions'::regclass)
        AND NOT tgisinternal`;
    expect(triggers.map((row) => row.tgname).sort()).toEqual([
      'workflow_definitions_delete_guard',
      'workflow_definitions_guard',
      'workflow_versions_delete_guard',
      'workflow_versions_guard',
    ]);
  });

  it('registers catalogue-only permissions with no grant and no capability', async () => {
    const permissions = await prisma.permission.findMany({
      where: {
        slug: {
          in: [
            'tenant.workflows.configuration.read',
            'tenant.workflows.configuration.manage',
            'tenant.workflows.configuration.publish',
          ],
        },
      },
    });
    expect(permissions).toHaveLength(3);
    for (const permission of permissions) {
      expect(permission).toMatchObject({ module: 'tenant', isSystem: true, isActive: true });
      expect(await prisma.tenantRolePermission.count({ where: { permissionId: permission.id } })).toBe(0);
    }
    expect(
      await prisma.tenantCapability.count({ where: { capability: 'ai_execution', enabled: true } }),
    ).toBe(0);
  });

  it('enforces tenant ownership, immutability and the published pointer', async () => {
    const definition = await prisma.workflowDefinition.create({
      data: {
        tenantId: tenant,
        name: 'Upgraded workflow',
        slug: `upgraded-${short}`,
        createdByUserId: user,
      },
    });
    const version = await prisma.workflowVersion.create({
      data: {
        tenantId: tenant,
        definitionId: definition.id,
        version: 1,
        graph: { start: 'entry', steps: [] },
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: {} },
        digest: 'a'.repeat(64),
        createdByUserId: user,
      },
    });

    // Cross-tenant version is physically impossible.
    const otherTenant = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, updated_at)
      VALUES (${otherTenant}::uuid, ${`Other ${short}`}, ${`other-${short}`},
        ${`other-${short}@example.test`}, 'UTC', 'MXN', 'active', now())`;
    await expect(
      prisma.$executeRaw`
        INSERT INTO workflow_versions (id, tenant_id, definition_id, version, graph,
          input_schema, output_schema, digest, created_by_user_id, updated_at)
        VALUES (${randomUUID()}::uuid, ${otherTenant}::uuid, ${definition.id}::uuid, 2,
          '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, repeat('b', 64), ${user}::uuid, now())`,
    ).rejects.toThrow();

    // Owner is immutable.
    await expect(
      prisma.$executeRaw`UPDATE workflow_definitions SET tenant_id = ${otherTenant}::uuid WHERE id = ${definition.id}::uuid`,
    ).rejects.toThrow(/owner is immutable/);

    // A draft pointer is invalid; publication makes it valid and immutable.
    await expect(
      prisma.$executeRaw`UPDATE workflow_definitions SET published_version_id = ${version.id}::uuid WHERE id = ${definition.id}::uuid`,
    ).rejects.toThrow(/pointer is invalid/);
    await prisma.$executeRaw`
      UPDATE workflow_versions SET status = 'published', published_at = now(),
        published_by_user_id = ${user}::uuid, updated_at = now()
      WHERE id = ${version.id}::uuid`;
    await prisma.$executeRaw`
      UPDATE workflow_definitions SET published_version_id = ${version.id}::uuid
      WHERE id = ${definition.id}::uuid`;
    await expect(
      prisma.$executeRaw`UPDATE workflow_versions SET graph = '{"x":1}'::jsonb WHERE id = ${version.id}::uuid`,
    ).rejects.toThrow(/published and immutable/);
    await expect(
      prisma.$executeRaw`DELETE FROM workflow_versions WHERE id = ${version.id}::uuid`,
    ).rejects.toThrow(/cannot be deleted/);
  });
});
