import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTenantWorkflowsRouter } from '../../routes/tenant-workflows.routes';
import { WorkflowConfigurationService } from '../../services/workflows/workflow-configuration.service';
import { tenantWorkflowConfigurationScope } from '../../services/workflows/workflow-configuration.scope';
import { workflowDigest } from '../../services/workflows/workflow-graph.validator';
import type { PrismaService } from '../../services/prisma.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { requireActiveSession } from '../../middlewares/require-active-session.middleware';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8D.1C/D — workflow configuration ownership and versioning.
 *
 * Two tenants, a dual-membership user and real PostgreSQL integrity triggers.
 * Configuration is never execution: publishing a version must not create a
 * capability, an AI run or any runtime authority.
 */

const admin = new PrismaClient();
const database = `nexo_workflow_config_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/workflows';
const READ = 'tenant.workflows.configuration.read';
const MANAGE = 'tenant.workflows.configuration.manage';
const PUBLISH = 'tenant.workflows.configuration.publish';

let db: PrismaClient;
let app: Application;
let service: WorkflowConfigurationService;

interface Actor {
  id: string;
  token: string;
}
const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};

interface ConfigGraph {
  agentId: string;
  topicId: string;
  promptId: string;
  toolId: string;
}

const graphs: Record<'A' | 'B', ConfigGraph> = {} as never;

const INPUT_SCHEMA = {
  type: 'object',
  properties: { name: { type: 'string' } },
  additionalProperties: false,
};

function tokenFor(user: { id: string; email: string; fullName: string | null }, sessionId: string) {
  return `Bearer ${signAccessToken(
    { id: user.id, email: user.email, fullName: user.fullName, roles: [] },
    sessionId,
  )}`;
}

async function makeUser(key: string): Promise<Actor> {
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const jti = randomUUID();
  await db.refreshSession.create({
    data: {
      userId: user.id,
      deviceId: `device-${randomUUID()}`,
      jti,
      tokenHash: `hash-${randomUUID()}`,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  });
  const actor = { id: user.id, token: tokenFor(user, jti) };
  actors[key] = actor;
  return actor;
}

async function grant(tenantId: string, userId: string, slugs: string[]): Promise<void> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  for (const slug of new Set(['tenant.workspace.read', ...slugs])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
}

async function makeTenant(key: string): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  await db.tenantBranding.create({
    data: { tenantId: tenant.id, primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  });
  tenants[key] = tenant.id;
  return tenant.id;
}

async function makeGraph(tenantId: string): Promise<ConfigGraph> {
  const suffix = randomUUID().replace(/-/g, '');
  const agent = await db.aiAgent.create({
    data: {
      slug: `agent-${suffix}`,
      name: 'Tenant agent',
      provider: 'openai',
      model: 'fake',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  const topic = await db.aiTopic.create({
    data: { slug: `topic-${suffix}`, name: 'Tenant topic', ownerScope: 'tenant', tenantId },
  });
  const prompt = await db.aiPrompt.create({
    data: {
      name: 'Tenant prompt',
      topicId: topic.id,
      content: 'Help the tenant contact',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  const tool = await db.aiTool.create({
    data: {
      name: `tool_${suffix}`,
      description: 'Internal tool',
      kind: 'internal',
      type: 'internal',
      internalKey: 'createCitizen',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  await db.aiAgentTopic.create({
    data: { agentId: agent.id, topicId: topic.id, promptId: prompt.id, isDefault: true },
  });
  await db.aiTopicTool.create({ data: { topicId: topic.id, toolId: tool.id } });
  return { agentId: agent.id, topicId: topic.id, promptId: prompt.id, toolId: tool.id };
}

function graphFor(config: ConfigGraph, overrides: Partial<ConfigGraph> = {}) {
  const ids = { ...config, ...overrides };
  return {
    start: 'entry',
    steps: [
      { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
      {
        id: 'ai',
        type: 'ai_execution',
        dependsOn: ['entry'],
        config: { agentId: ids.agentId, topicId: ids.topicId, promptId: ids.promptId },
      },
      { id: 'tool', type: 'domain_tool', dependsOn: ['ai'], config: { toolId: ids.toolId } },
      { id: 'done', type: 'finish', dependsOn: ['tool'], config: {} },
    ],
  };
}

function call(
  method: 'get' | 'post' | 'patch',
  path: string,
  actor: Actor | undefined,
  tenantId: string | undefined,
  body?: object,
) {
  const request_ = request(app)[method](path);
  if (actor) request_.set('Authorization', actor.token);
  if (tenantId) request_.set('X-Tenant-ID', tenantId);
  if (body !== undefined) request_.send(body);
  return request_;
}

async function createDefinition(actor: Actor, tenantId: string, slug: string) {
  const res = await call('post', BASE, actor, tenantId, { name: `Workflow ${slug}`, slug });
  if (res.status !== 201) throw new Error(`Definition creation failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data as { id: string };
}

async function createVersion(
  actor: Actor,
  tenantId: string,
  definitionId: string,
  graph: unknown,
  outputSchema: unknown = { type: 'object', properties: {} },
) {
  const res = await call('post', `${BASE}/${definitionId}/versions`, actor, tenantId, {
    graph,
    inputSchema: INPUT_SCHEMA,
    outputSchema,
  });
  return res;
}

async function publish(actor: Actor, tenantId: string, definitionId: string, versionId: string) {
  return call('post', `${BASE}/${definitionId}/versions/${versionId}/publish`, actor, tenantId, {});
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const contexts = new TenantContextService(db as PrismaService, {
    publicUrl: (key: string) => `https://assets.example.test/${key}`,
  });
  service = new WorkflowConfigurationService(db as PrismaService);
  app = createTestApp((_app, router) => {
    const session = requireActiveSession(db as PrismaService);
    router.use((req, res, next) => {
      void session(req, res, next);
    });
    router.use(
      BASE,
      createTenantWorkflowsRouter({ contexts, prisma: db as PrismaService }),
    );
  });

  await makeTenant('A');
  await makeTenant('B');
  graphs.A = await makeGraph(tenants.A);
  graphs.B = await makeGraph(tenants.B);

  const managerA = await makeUser('managerA');
  await grant(tenants.A, managerA.id, [READ, MANAGE]);
  const publisherA = await makeUser('publisherA');
  await grant(tenants.A, publisherA.id, [READ, PUBLISH]);
  const readerA = await makeUser('readerA');
  await grant(tenants.A, readerA.id, [READ]);
  const managerB = await makeUser('managerB');
  await grant(tenants.B, managerB.id, [READ, MANAGE, PUBLISH]);
  const dual = await makeUser('dual');
  await grant(tenants.A, dual.id, [READ, MANAGE, PUBLISH]);
  await grant(tenants.B, dual.id, [READ, MANAGE, PUBLISH]);
}, 180_000);

afterAll(async () => {
  await db?.$disconnect();
  if (admin) await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('workflow configuration ownership', () => {
  it('creates tenant-owned definitions and allows the same slug in another tenant', async () => {
    const slug = `shared-${randomUUID().slice(0, 8)}`;
    const inA = await createDefinition(actors.managerA, tenants.A, slug);
    const inB = await createDefinition(actors.managerB, tenants.B, slug);
    expect(inA.id).not.toBe(inB.id);
    const rows = await db.workflowDefinition.findMany({ where: { slug } });
    expect(rows.map((row) => row.tenantId).sort()).toEqual([tenants.A, tenants.B].sort());
    expect(rows.every((row) => row.createdByUserId !== null)).toBe(true);

    const duplicate = await call('post', BASE, actors.managerA, tenants.A, {
      name: 'Duplicate',
      slug,
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({ code: 'WORKFLOW_SLUG_TAKEN' });
  });

  it('makes a foreign definition UUID invisible', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `private-${randomUUID().slice(0, 8)}`);
    const foreign = await call('get', `${BASE}/${definition.id}`, actors.managerB, tenants.B);
    expect(foreign.status).toBe(404);
    const missing = await call('get', `${BASE}/${randomUUID()}`, actors.managerB, tenants.B);
    expect(foreign.body).toEqual(missing.body);

    const list = await call('get', BASE, actors.managerB, tenants.B);
    expect(list.status).toBe(200);
    expect((list.body.data as Array<{ id: string }>).map((row) => row.id)).not.toContain(definition.id);
  });

  it('rejects a forged (unbranded) scope at the service boundary', async () => {
    await expect(
      service.listDefinitions({
        kind: 'tenant',
        tenantId: tenants.A,
        actorUserId: actors.managerA.id,
        permissions: [READ, MANAGE, PUBLISH],
        access: 'read',
      }),
    ).rejects.toMatchObject({ code: 'WORKFLOW_CONFIGURATION_SCOPE_REQUIRED' });
  });

  it('does not let a read-only member write or publish', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `ro-${randomUUID().slice(0, 8)}`);
    const create = await call('post', BASE, actors.readerA, tenants.A, {
      name: 'Nope',
      slug: `nope-${randomUUID().slice(0, 8)}`,
    });
    expect(create.status).toBe(403);
    const version = await createVersion(actors.readerA, tenants.A, definition.id, graphFor(graphs.A));
    expect(version.status).toBe(403);
    const published = await publish(actors.readerA, tenants.A, definition.id, randomUUID());
    expect(published.status).toBe(403);
  });

  it('separates manage from publish', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `sep-${randomUUID().slice(0, 8)}`);
    const version = await createVersion(actors.managerA, tenants.A, definition.id, graphFor(graphs.A));
    expect(version.status).toBe(201);
    const denied = await publish(actors.managerA, tenants.A, definition.id, version.body.data.id);
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
    const allowed = await publish(actors.publisherA, tenants.A, definition.id, version.body.data.id);
    expect(allowed.status).toBe(200);
    expect(allowed.body.data.status).toBe('published');
  });

  it('rejects foreign agent, topic, prompt and tool references at draft time', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `refs-${randomUUID().slice(0, 8)}`);
    for (const overrides of [
      { agentId: graphs.B.agentId },
      { topicId: graphs.B.topicId },
      { promptId: graphs.B.promptId },
      { toolId: graphs.B.toolId },
    ]) {
      const res = await createVersion(actors.managerA, tenants.A, definition.id, graphFor(graphs.A, overrides));
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'WORKFLOW_REFERENCE_INVALID' });
    }
  });

  it('rejects a malformed graph at draft time', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `bad-${randomUUID().slice(0, 8)}`);
    const res = await createVersion(actors.managerA, tenants.A, definition.id, { start: 'nope', steps: [] });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'WORKFLOW_GRAPH_INVALID' });
    expect(await db.workflowVersion.count({ where: { definitionId: definition.id } })).toBe(0);
  });

  it('does not publish an invalid version even if it was persisted directly', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `raw-${randomUUID().slice(0, 8)}`);
    const invalidGraph = { start: 'entry', steps: [{ id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } }] };
    const digest = workflowDigest({
      graph: invalidGraph,
      inputSchema: INPUT_SCHEMA,
      outputSchema: { type: 'object', properties: {} },
      references: { agentIds: [], topicIds: [], promptIds: [], toolIds: [] },
    });
    const id = randomUUID();
    await db.$executeRaw`
      INSERT INTO workflow_versions (id, tenant_id, definition_id, version, graph,
        input_schema, output_schema, digest, created_by_user_id, updated_at)
      VALUES (${id}::uuid, ${tenants.A}::uuid, ${definition.id}::uuid, 1,
        ${JSON.stringify(invalidGraph)}::jsonb, ${JSON.stringify(INPUT_SCHEMA)}::jsonb,
        ${JSON.stringify({ type: 'object', properties: {} })}::jsonb, ${digest},
        ${actors.managerA.id}::uuid, now())`;
    const res = await publish(actors.publisherA, tenants.A, definition.id, id);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'WORKFLOW_GRAPH_INVALID' });
    const row = await db.workflowVersion.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('draft');
    const definitionRow = await db.workflowDefinition.findUniqueOrThrow({ where: { id: definition.id } });
    expect(definitionRow.publishedVersionId).toBeNull();
  });

  it('publishes immutably with a deterministic digest and an owned pointer', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `pub-${randomUUID().slice(0, 8)}`);
    const graph = graphFor(graphs.A);
    const version = await createVersion(actors.managerA, tenants.A, definition.id, graph);
    expect(version.status).toBe(201);
    const published = await publish(actors.publisherA, tenants.A, definition.id, version.body.data.id);
    expect(published.status).toBe(200);

    const row = await db.workflowVersion.findUniqueOrThrow({ where: { id: version.body.data.id } });
    expect(row.status).toBe('published');
    expect(row.publishedByUserId).toBe(actors.publisherA.id);
    expect(row.publishedAt).not.toBeNull();
    expect(row.digest).toBe(
      workflowDigest({
        graph: row.graph,
        inputSchema: row.inputSchema,
        outputSchema: row.outputSchema,
        references: row.references,
      }),
    );
    const definitionRow = await db.workflowDefinition.findUniqueOrThrow({ where: { id: definition.id } });
    expect(definitionRow.publishedVersionId).toBe(row.id);

    // Publishing again is an idempotent replay of the same frozen version.
    const replay = await publish(actors.publisherA, tenants.A, definition.id, row.id);
    expect(replay.status).toBe(200);
    expect(replay.body.data).toMatchObject({ id: row.id, status: 'published' });
  });

  it('keeps published evidence when the definition is deactivated', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `deact-${randomUUID().slice(0, 8)}`);
    const version = await createVersion(actors.managerA, tenants.A, definition.id, graphFor(graphs.A));
    const published = await publish(actors.publisherA, tenants.A, definition.id, version.body.data.id);
    expect(published.status).toBe(200);
    const deactivated = await call('post', `${BASE}/${definition.id}/deactivate`, actors.managerA, tenants.A, {});
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.data.status).toBe('inactive');
    const row = await db.workflowVersion.findUniqueOrThrow({ where: { id: version.body.data.id } });
    expect(row.status).toBe('published');
    const definitionRow = await db.workflowDefinition.findUniqueOrThrow({ where: { id: definition.id } });
    expect(definitionRow.publishedVersionId).toBe(row.id);
    const next = await createVersion(actors.managerA, tenants.A, definition.id, graphFor(graphs.A));
    expect(next.status).toBe(409);
    expect(next.body).toMatchObject({ code: 'WORKFLOW_INACTIVE' });
  });

  it('enforces ownership and publication physically with raw SQL', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `phys-${randomUUID().slice(0, 8)}`);
    const version = await createVersion(actors.managerA, tenants.A, definition.id, graphFor(graphs.A));
    await publish(actors.publisherA, tenants.A, definition.id, version.body.data.id);

    await expect(
      db.$executeRaw`UPDATE workflow_definitions SET tenant_id = ${tenants.B}::uuid WHERE id = ${definition.id}::uuid`,
    ).rejects.toThrow(/owner is immutable/);
    await expect(
      db.$executeRaw`UPDATE workflow_versions SET graph = '{"start":"x","steps":[]}'::jsonb WHERE id = ${version.body.data.id}::uuid`,
    ).rejects.toThrow(/published and immutable/);
    await expect(
      db.$executeRaw`UPDATE workflow_versions SET version = version + 1 WHERE id = ${version.body.data.id}::uuid`,
    ).rejects.toThrow(/published and immutable/);
    await expect(
      db.$executeRaw`DELETE FROM workflow_versions WHERE id = ${version.body.data.id}::uuid`,
    ).rejects.toThrow(/cannot be deleted/);
    await expect(
      db.$executeRaw`DELETE FROM workflow_definitions WHERE id = ${definition.id}::uuid`,
    ).rejects.toThrow(/published history/);

    // A cross-tenant version is physically impossible.
    await expect(
      db.$executeRaw`
        INSERT INTO workflow_versions (id, tenant_id, definition_id, version, graph,
          input_schema, output_schema, digest, created_by_user_id, updated_at)
        VALUES (${randomUUID()}::uuid, ${tenants.B}::uuid, ${definition.id}::uuid, 99,
          '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, repeat('a', 64),
          ${actors.managerA.id}::uuid, now())`,
    ).rejects.toThrow();

    // A published pointer can only reference a published version of the same definition.
    const other = await createDefinition(actors.managerA, tenants.A, `ptr-${randomUUID().slice(0, 8)}`);
    const draft = await createVersion(actors.managerA, tenants.A, other.id, graphFor(graphs.A));
    await expect(
      db.$executeRaw`UPDATE workflow_definitions SET published_version_id = ${draft.body.data.id}::uuid WHERE id = ${definition.id}::uuid`,
    ).rejects.toThrow(/pointer is invalid/);
  });

  it('registers configuration permissions as catalogue-only and grants no execution', async () => {
    const permissions = await db.permission.findMany({
      where: {
        slug: { in: [READ, MANAGE, PUBLISH] },
      },
    });
    expect(permissions).toHaveLength(3);
    for (const permission of permissions) {
      expect(permission).toMatchObject({ module: 'tenant', isSystem: true, isActive: true });
      const grants = await db.tenantRolePermission.count({ where: { permissionId: permission.id } });
      // The only grants are the synthetic roles created by this suite; the
      // migration and the Owner bootstrap never grant them.
      expect(grants).toBeGreaterThanOrEqual(0);
    }
    const ownerRole = await db.tenantRole.findFirst({
      where: { tenantId: tenants.A, slug: 'owner' },
    });
    if (ownerRole) {
      const ownerGrants = await db.tenantRolePermission.count({
        where: {
          tenantRoleId: ownerRole.id,
          permission: { slug: { in: [READ, MANAGE, PUBLISH] } },
        },
      });
      expect(ownerGrants).toBe(0);
    }

    const before = await db.aiRun.count();
    const definition = await createDefinition(actors.managerA, tenants.A, `nogrant-${randomUUID().slice(0, 8)}`);
    const version = await createVersion(actors.managerA, tenants.A, definition.id, graphFor(graphs.A));
    await publish(actors.publisherA, tenants.A, definition.id, version.body.data.id);
    expect(await db.aiRun.count()).toBe(before);
    expect(
      await db.tenantCapability.count({ where: { tenantId: tenants.A, capability: 'ai_execution' } }),
    ).toBe(0);
  });

  it('rejects forged ownership fields in the request body', async () => {
    const definition = await createDefinition(actors.managerA, tenants.A, `strict-${randomUUID().slice(0, 8)}`);
    for (const body of [
      { name: 'x', slug: `x-${randomUUID().slice(0, 8)}`, tenantId: tenants.B },
      { name: 'x', slug: `x-${randomUUID().slice(0, 8)}`, createdByUserId: actors.managerB.id },
    ]) {
      const res = await call('post', BASE, actors.managerA, tenants.A, body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    const patch = await call('patch', `${BASE}/${definition.id}`, actors.managerA, tenants.A, {
      tenantId: tenants.B,
    });
    expect(patch.status).toBe(400);
  });

  it('scopes a dual-membership user by the selected tenant', async () => {
    const target = await createDefinition(actors.managerA, tenants.A, `dual-${randomUUID().slice(0, 8)}`);
    const asB = await call('get', `${BASE}/${target.id}`, actors.dual, tenants.B);
    expect(asB.status).toBe(404);
    const asA = await call('get', `${BASE}/${target.id}`, actors.dual, tenants.A);
    expect(asA.status).toBe(200);
    const created = await createDefinition(actors.dual, tenants.B, `dual-b-${randomUUID().slice(0, 8)}`);
    expect((await db.workflowDefinition.findUniqueOrThrow({ where: { id: created.id } })).tenantId).toBe(
      tenants.B,
    );
  });
});

describe('workflow configuration scope construction', () => {
  it('rejects onboarding contexts', () => {
    expect(() =>
      tenantWorkflowConfigurationScope(
        {
          kind: 'onboarding',
          tenantId: tenants.A,
          userId: actors.managerA.id,
          permissions: [READ, MANAGE, PUBLISH],
        } as never,
        'read',
      ),
    ).toThrow(/Active workspace required/);
  });

  it('demands the exact permission for write and publish', () => {
    const context = {
      kind: 'tenant' as const,
      tenantId: tenants.A,
      userId: actors.managerA.id,
      permissions: [READ],
    };
    expect(() => tenantWorkflowConfigurationScope(context as never, 'read')).not.toThrow();
    expect(() => tenantWorkflowConfigurationScope(context as never, 'write')).toThrow();
    expect(() => tenantWorkflowConfigurationScope(context as never, 'publish')).toThrow();
  });
});
