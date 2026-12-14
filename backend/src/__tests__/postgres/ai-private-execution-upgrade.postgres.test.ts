import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8D.1 PRE-1 — 90 → 91 upgrade verification.
 *
 * A database migrated to 90 with historical AI execution evidence upgrades to
 * 91 without changing that evidence, without inventing an actor, capability or
 * grant, and with the new `human_initiated` physical guarantees installed.
 *
 * Fresh creation is covered elsewhere; this suite exists specifically because
 * an upgrade can leave a database that a fresh schema test would never exercise.
 */
describe('AI private execution migration upgrade 90 → 91', () => {
  const database = `ai_private_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `ai-private-upgrade-${randomUUID()}`);
  const short = randomUUID().slice(0, 8);
  const agent = randomUUID();
  const topic = randomUUID();
  const prompt = randomUUID();
  const tool = randomUUID();
  const line = randomUUID();
  const legacyRun = randomUUID();
  const legacyCall = randomUUID();
  const tenant = randomUUID();
  const actor = randomUUID();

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
    copyUpTo(90);
    fs.copyFileSync(
      path.resolve(__dirname, '../../../prisma/schema.prisma'),
      path.join(schemaDir, 'schema.prisma'),
    );
    const deploy = (schema: string) =>
      execFileSync(
        process.execPath,
        [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', schema],
        { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
      );
    deploy(path.join(schemaDir, 'schema.prisma'));

    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    // Historical fixtures written against the 90 physical schema.
    await prisma.$executeRaw`
      INSERT INTO ai_agents (id, slug, name, provider, model, updated_at)
      VALUES (${agent}::uuid, ${`legacy-agent-${short}`}, 'Legacy agent', 'openai', 'model', now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_topics (id, slug, name, updated_at)
      VALUES (${topic}::uuid, ${`legacy-topic-${short}`}, 'Legacy topic', now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_prompts (id, topic_id, name, content, updated_at)
      VALUES (${prompt}::uuid, ${topic}::uuid, 'Legacy prompt', 'legacy prompt content', now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_tools (id, name, description, kind, internal_key, updated_at)
      VALUES (${tool}::uuid, ${`legacy-tool-${short}`}, 'Legacy tool', 'internal', 'createCitizen', now())`;
    await prisma.$executeRaw`
      INSERT INTO communication_lines (id, external_identifier, display_name, agent_id, ai_enabled, updated_at)
      VALUES (${line}::uuid, ${`legacy-line-${short}`}, 'Legacy line', ${agent}::uuid, true, now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_agent_topics (id, agent_id, topic_id, prompt_id, updated_at)
      VALUES (${randomUUID()}::uuid, ${agent}::uuid, ${topic}::uuid, ${prompt}::uuid, now())`;
    await prisma.$executeRaw`
      INSERT INTO ai_topic_tools (id, topic_id, tool_id)
      VALUES (${randomUUID()}::uuid, ${topic}::uuid, ${tool}::uuid)`;

    const citizen = await prisma.citizen.create({ data: { name: 'Synthetic legacy contact' } });
    const conversation = await prisma.conversation.create({
      data: {
        citizenId: citizen.id,
        meta: { create: { communicationLineId: line } },
      },
    });
    await prisma.$executeRaw`
      INSERT INTO messages (id, conversation_id, direction, body)
      VALUES (${randomUUID()}::uuid, ${conversation.id}::uuid, 'inbound', 'legacy inbound')`;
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
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, updated_at)
      VALUES (${tenant}::uuid, ${`Legacy tenant ${short}`}, ${`legacy-tenant-${short}`},
        ${`legacy-${short}@example.test`}, 'UTC', 'MXN', 'active', now())`;
    await prisma.$executeRaw`
      INSERT INTO users (id, email, hashed_password, updated_at)
      VALUES (${actor}::uuid, ${`legacy-actor-${short}@example.test`}, 'x', now())`;

    // Deploy exactly 91 on top of the historical data.
    copyUpTo(91);
    deploy(path.join(schemaDir, 'schema.prisma'));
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

  it('applies 91 without modifying the previous migration chain', async () => {
    const expected = fs
      .readdirSync(path.resolve(__dirname, '../../../prisma/migrations'))
      .filter((entry) => /^\d{14}_/.test(entry) && Number(entry.split('_')[0]) <= 91).length;
    const applied = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
    expect(applied[0].count).toBe(expected);
  });

  it('preserves historical AiRun and AiToolCall evidence untouched', async () => {
    // Raw projection: this database is intentionally pinned at migration 91,
    // so the current generated client (which knows later columns) cannot be
    // used against it. The evidence fields are what matter, not the client shape.
    const [run] = await prisma.$queryRaw<
      {
        inputMessage: string;
        promptSnapshot: string;
        principalKind: string | null;
        sourceMessageId: string | null;
        configurationDigest: string | null;
        policyIdentity: string | null;
        attemptToken: string | null;
        stopReason: string | null;
        maxToolCalls: number | null;
      }[]
    >`
      SELECT input_message AS "inputMessage", prompt_snapshot AS "promptSnapshot",
        principal_kind AS "principalKind", source_message_id AS "sourceMessageId",
        configuration_digest AS "configurationDigest", policy_identity AS "policyIdentity",
        attempt_token::text AS "attemptToken", stop_reason AS "stopReason",
        max_tool_calls AS "maxToolCalls"
      FROM ai_runs WHERE id = ${legacyRun}::uuid`;
    expect(run).toMatchObject({
      inputMessage: 'synthetic historical input',
      promptSnapshot: 'synthetic historical prompt',
      principalKind: null,
      sourceMessageId: null,
      configurationDigest: null,
      policyIdentity: null,
      attemptToken: null,
      stopReason: null,
      maxToolCalls: null,
    });
    const [call] = await prisma.$queryRaw<
      {
        runId: string;
        invocationOrdinal: number | null;
        attemptToken: string | null;
        requestHash: string | null;
        decisionReason: string | null;
      }[]
    >`
      SELECT run_id AS "runId", invocation_ordinal AS "invocationOrdinal",
        attempt_token::text AS "attemptToken", request_hash AS "requestHash",
        decision_reason AS "decisionReason"
      FROM ai_tool_calls WHERE id = ${legacyCall}::uuid`;
    expect(call).toMatchObject({
      runId: legacyRun,
      invocationOrdinal: null,
      attemptToken: null,
      requestHash: null,
      decisionReason: null,
    });
  });

  it('keeps legacy rows contained and does not invent an actor', async () => {
    const actorRows = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM ai_runs WHERE actor_user_id IS NOT NULL`;
    expect(Number(actorRows[0].count)).toBe(0);
    const updated = await prisma.$executeRaw`
      UPDATE ai_runs SET status = 'skipped', finished_at = clock_timestamp()
      WHERE id = ${legacyRun}::uuid`;
    expect(updated).toBe(1);
  });

  it('adds the execution permission as catalogue-only, with no grant and no enabled capability', async () => {
    const permissions = await prisma.$queryRaw<
      { module: string; is_system: boolean; is_active: boolean }[]
    >`SELECT module, is_system, is_active FROM permissions WHERE slug = 'tenant.ai.execution'`;
    expect(permissions).toEqual([{ module: 'tenant', is_system: true, is_active: true }]);

    const grants = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM tenant_role_permissions trp
      JOIN permissions p ON p.id = trp.permission_id
      WHERE p.slug = 'tenant.ai.execution'`;
    expect(Number(grants[0].count)).toBe(0);

    const capabilities = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM tenant_capabilities WHERE capability = 'ai_execution' AND enabled`;
    expect(Number(capabilities[0].count)).toBe(0);
  });

  it('enforces the new human_initiated binding and identity immutability', async () => {
    // A tenant run whose message and line belong to another tenant must be
    // rejected physically, not only by application validation.
    await expect(
      prisma.$executeRaw`
        INSERT INTO ai_runs (id, conversation_id, citizen_id, communication_line_id, agent_id,
          topic_id, prompt_id, provider, model, input_message, prompt_snapshot,
          principal_kind, actor_user_id, source_message_id, configuration_digest,
          policy_identity, deadline, lease_until, attempt_token, max_tool_calls,
          correlation_id, created_at)
        SELECT ${randomUUID()}::uuid, r.conversation_id, r.citizen_id, r.communication_line_id,
          r.agent_id, r.topic_id, r.prompt_id, r.provider, r.model, '', '',
          'human_initiated', ${actor}::uuid, gen_random_uuid(), repeat('a', 64),
          'human-initiated:live:v1', clock_timestamp() + interval '60 seconds',
          clock_timestamp() + interval '60 seconds', gen_random_uuid(), 8,
          ${short}, clock_timestamp()
        FROM ai_runs r WHERE r.id = ${legacyRun}::uuid`,
    ).rejects.toThrow(/resource binding is invalid/);

    await expect(
      prisma.$executeRaw`
        UPDATE ai_runs SET conversation_id = ${randomUUID()}::uuid
        WHERE id = ${legacyRun}::uuid AND principal_kind IS NOT NULL`,
    ).resolves.toBe(0);

    // The identity trigger also protects a classified row.
    const classified = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO ai_runs (id, conversation_id, citizen_id, communication_line_id, agent_id,
        topic_id, prompt_id, provider, model, input_message, prompt_snapshot,
        principal_kind, source_message_id, configuration_digest, policy_identity,
        deadline, lease_until, attempt_token, max_tool_calls, correlation_id, created_at)
      SELECT ${classified}::uuid, r.conversation_id, r.citizen_id, r.communication_line_id,
        r.agent_id, r.topic_id, r.prompt_id, r.provider, r.model, '', '',
        'historical_compat', m.id, repeat('b', 64), 'historical:legacy:v1',
        clock_timestamp() + interval '60 seconds', clock_timestamp() + interval '30 seconds',
        gen_random_uuid(), 8, ${short}, clock_timestamp()
      FROM ai_runs r
      JOIN messages m ON m.conversation_id = r.conversation_id AND m.direction = 'inbound'
      WHERE r.id = ${legacyRun}::uuid
      LIMIT 1`;

    await expect(
      prisma.$executeRaw`
        UPDATE ai_runs SET actor_user_id = ${actor}::uuid WHERE id = ${classified}::uuid`,
    ).rejects.toThrow(/identity is immutable/);
  });
});
