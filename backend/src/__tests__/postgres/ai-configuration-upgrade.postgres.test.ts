import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8B upgrade verification: a database migrated to 88 with legacy AI
 * configuration upgrades to 89 without changing data, assigning an owner or
 * creating a platform catalogue row.
 *
 * Only raw SQL is used before 89 because the generated Prisma Client already
 * expects the new ownership columns.
 */
describe('AI configuration ownership migration upgrade', () => {
  const database = `ai_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `ai-upgrade-${randomUUID()}`);
  let admin: PrismaClient;
  let prisma: PrismaClient;

  const short = randomUUID().slice(0, 8);
  const agent = randomUUID();
  const topic = randomUUID();
  const prompt = randomUUID();
  const tool = randomUUID();
  const line = randomUUID();
  const agentTopic = randomUUID();
  const topicTool = randomUUID();
  const legacyRun = randomUUID();
  const legacyCall = randomUUID();

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    // Stop the chain at 88 regardless of how many migrations exist later.
    const migrationsSource = path.resolve(__dirname, '../../../prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      if (Number(entry.split('_')[0]) > 88) continue;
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

    // Legacy fixtures written against the 88 physical schema (no owner columns).
    await prisma.$executeRaw`
      INSERT INTO ai_agents (id, slug, name, provider, model, updated_at)
      VALUES (${agent}::uuid, ${`upgrade-agent-${short}`}, 'Legacy agent', 'openai', 'model', now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_topics (id, slug, name, updated_at)
      VALUES (${topic}::uuid, ${`upgrade-topic-${short}`}, 'Legacy topic', now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_prompts (id, topic_id, name, content, updated_at)
      VALUES (${prompt}::uuid, ${topic}::uuid, 'Legacy prompt', 'prompt content', now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_tools (id, name, description, kind, internal_key, updated_at)
      VALUES (${tool}::uuid, ${`upgrade-tool-${short}`}, 'Legacy tool', 'internal', 'createCitizen', now())`;
    await prisma.$executeRaw`
      INSERT INTO communication_lines (id, external_identifier, display_name, agent_id, ai_enabled, updated_at)
      VALUES (${line}::uuid, ${`upgrade-line-${short}`}, 'Legacy line', ${agent}::uuid, true, now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_agent_topics (id, agent_id, topic_id, prompt_id, updated_at)
      VALUES (${agentTopic}::uuid, ${agent}::uuid, ${topic}::uuid, ${prompt}::uuid, now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_topic_tools (id, topic_id, tool_id)
      VALUES (${topicTool}::uuid, ${topic}::uuid, ${tool}::uuid)`;

    const ownershipMigration = '00000000000089_ai_configuration_ownership';
    fs.cpSync(path.join(migrationsSource, ownershipMigration), path.join(tempMigrations, ownershipMigration), {
      recursive: true,
    });
    const deploy = (schema: string) => execFileSync(
      process.execPath,
      [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', schema],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );
    deploy(path.join(schemaDir, 'schema.prisma'));
    const citizen = await prisma.citizen.create({ data: { name: 'Synthetic legacy contact' } });
    const conversation = await prisma.conversation.create({ data: {
      citizenId: citizen.id, meta: { create: { communicationLineId: line } },
    } });
    await prisma.$executeRaw`
      INSERT INTO ai_runs (id, conversation_id, citizen_id, communication_line_id, agent_id,
        topic_id, prompt_id, provider, model, input_message, prompt_snapshot)
      VALUES (${legacyRun}::uuid, ${conversation.id}::uuid, ${citizen.id}::uuid, ${line}::uuid,
        ${agent}::uuid, ${topic}::uuid, ${prompt}::uuid, 'openai', 'fake',
        'synthetic historical input', 'synthetic historical prompt')`;
    await prisma.$executeRaw`
      INSERT INTO ai_tool_calls (id, run_id, tool_id, tool_name)
      VALUES (${legacyCall}::uuid, ${legacyRun}::uuid, ${tool}::uuid, 'legacy-tool')`;
    await prisma.$executeRaw`
      INSERT INTO batch_windows (phone, batch_generation, updated_at) VALUES ('525500000001', 1, now())`;
    expect(await prisma.$queryRaw`
      SELECT count(*)::int AS applied FROM _prisma_migrations WHERE finished_at IS NOT NULL
    `).toEqual([{ applied: 90 }]);

    // Deploy 90 against a real schema at 89 with pre-existing execution evidence.
    deploy(path.resolve(__dirname, '../../../prisma/schema.prisma'));
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'status',
        '--schema',
        path.resolve(__dirname, '../../../prisma/schema.prisma'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );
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

  it('preserves every legacy row and classifies it as historical', async () => {
    const agents = await prisma.$queryRaw<
      { owner_scope: string; tenant_id: string | null }[]
    >`SELECT owner_scope, tenant_id FROM ai_agents WHERE id = ${agent}::uuid`;
    expect(agents).toEqual([{ owner_scope: 'platform_historical', tenant_id: null }]);

    for (const [table, id] of [
      ['ai_topics', topic],
      ['ai_prompts', prompt],
      ['ai_tools', tool],
    ] as const) {
      const rows = await prisma.$queryRawUnsafe<{ owner_scope: string; tenant_id: string | null }[]>(
        `SELECT owner_scope, tenant_id FROM ${table} WHERE id = '${id}'::uuid`,
      );
      expect(rows).toEqual([{ owner_scope: 'platform_historical', tenant_id: null }]);
    }

    const lines = await prisma.$queryRaw<{ communication_line_tenant_id: string | null }[]>`
      SELECT communication_line_tenant_id FROM communication_lines WHERE id = ${line}::uuid`;
    expect(lines).toEqual([{ communication_line_tenant_id: null }]);

    const links = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM ai_agent_topics WHERE id = ${agentTopic}::uuid`;
    expect(Number(links[0].count)).toBe(1);
    const tools = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM ai_topic_tools WHERE id = ${topicTool}::uuid`;
    expect(Number(tools[0].count)).toBe(1);
  });

  it('creates no platform catalogue row and assigns no tenant', async () => {
    const catalog = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM ai_tools WHERE owner_scope = 'platform_catalog'`;
    expect(Number(catalog[0].count)).toBe(0);
    const tenants = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM ai_agents WHERE tenant_id IS NOT NULL`;
    expect(Number(tenants[0].count)).toBe(0);
  });

  it('89 → 90 preserves historical evidence and phone windows without assigning authority', async () => {
    const run = await prisma.aiRun.findUniqueOrThrow({ where: { id: legacyRun } });
    const call = await prisma.aiToolCall.findUniqueOrThrow({ where: { id: legacyCall } });
    expect(run).toMatchObject({
      inputMessage: 'synthetic historical input', promptSnapshot: 'synthetic historical prompt',
      principalKind: null, sourceMessageId: null, configurationDigest: null, attemptToken: null,
    });
    expect(call).toMatchObject({ runId: legacyRun, invocationOrdinal: null, requestHash: null });
    expect(await prisma.batchWindow.findUnique({ where: { key: '525500000001' } })).toMatchObject({ batchGeneration: 1 });
    // The upgrade must apply every migration in the repository, no more and no
    // less. Counting the directory avoids a brittle hard-coded number that
    // breaks whenever a later phase adds a migration.
    const expected = fs
      .readdirSync(path.resolve(__dirname, '../../../prisma/migrations'))
      .filter((entry) => /^\d{14}_/.test(entry)).length;
    expect(await prisma.$queryRaw`
      SELECT count(*)::int AS applied FROM _prisma_migrations WHERE finished_at IS NOT NULL
    `).toEqual([{ applied: expected }]);
  });

  it('enforces the new ownership rules after the upgrade', async () => {
    await expect(
      prisma.$executeRaw`
        INSERT INTO ai_agents (id, slug, name, provider, model, owner_scope, updated_at)
        VALUES (${randomUUID()}::uuid, ${`bad-${short}`}, 'Bad', 'openai', 'm', 'tenant', now())`,
    ).rejects.toThrow(/owner_tenant_coherence/);

    await expect(
      prisma.$executeRaw`
        UPDATE ai_agents SET owner_scope = 'tenant', tenant_id = NULL WHERE id = ${agent}::uuid`,
    ).rejects.toThrow(/immutable|owner_tenant_coherence/);
  });
});
