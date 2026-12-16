import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { WorkflowConfigurationService } from '../../services/workflows/workflow-configuration.service';
import { tenantWorkflowConfigurationScope } from '../../services/workflows/workflow-configuration.scope';
import { workflowDigest } from '../../services/workflows/workflow-graph.validator';
import type { PrismaService } from '../../services/prisma.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8D.1D — concurrent versioning and publication.
 *
 * Two INDEPENDENT PostgreSQL connections race the same definition. The row
 * lock must serialize them: distinct versions, consistent numbering, no
 * partial publication, pointer integrity and preserved history.
 */

const admin = new PrismaClient();
const database = `nexo_workflow_conc_${randomUUID().replace(/-/g, '')}`;

let dbA: PrismaClient;
let dbB: PrismaClient;
let serviceA: WorkflowConfigurationService;
let serviceB: WorkflowConfigurationService;

let tenantId: string;
let actorId: string;
let definitionId: string;
let agentId: string;
let topicId: string;
let promptId: string;
let toolId: string;

const INPUT_SCHEMA = {
  type: 'object',
  properties: { name: { type: 'string' } },
  additionalProperties: false,
};

function graph() {
  return {
    start: 'entry',
    steps: [
      { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
      {
        id: 'ai',
        type: 'ai_execution',
        dependsOn: ['entry'],
        config: { agentId, topicId, promptId },
      },
      { id: 'tool', type: 'domain_tool', dependsOn: ['ai'], config: { toolId } },
      { id: 'done', type: 'finish', dependsOn: ['tool'], config: {} },
    ],
  };
}

function scope(access: 'read' | 'write' | 'publish') {
  return tenantWorkflowConfigurationScope(
    {
      kind: 'tenant',
      tenantId,
      userId: actorId,
      permissions: [
        'tenant.workflows.configuration.read',
        'tenant.workflows.configuration.manage',
        'tenant.workflows.configuration.publish',
      ],
    } as never,
    access,
  );
}

function versionInput() {
  return {
    graph: graph(),
    inputSchema: INPUT_SCHEMA,
    outputSchema: { type: 'object', properties: {} },
  };
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  dbA = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  dbB = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  serviceA = new WorkflowConfigurationService(dbA as PrismaService);
  serviceB = new WorkflowConfigurationService(dbB as PrismaService);

  const tenant = await dbA.tenant.create({
    data: {
      name: 'Concurrency',
      slug: `conc-${randomUUID()}`,
      contactEmail: `conc-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  tenantId = tenant.id;
  const user = await dbA.user.create({
    data: {
      email: `conc-${randomUUID()}@example.test`,
      hashedPassword: 'x',
      isActive: true,
    },
  });
  actorId = user.id;

  const suffix = randomUUID().replace(/-/g, '');
  const agent = await dbA.aiAgent.create({
    data: {
      slug: `agent-${suffix}`,
      name: 'Agent',
      provider: 'openai',
      model: 'fake',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  const topic = await dbA.aiTopic.create({
    data: { slug: `topic-${suffix}`, name: 'Topic', ownerScope: 'tenant', tenantId },
  });
  const prompt = await dbA.aiPrompt.create({
    data: {
      name: 'Prompt',
      topicId: topic.id,
      content: 'prompt',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  const tool = await dbA.aiTool.create({
    data: {
      name: `tool_${suffix}`,
      description: 'tool',
      kind: 'internal',
      type: 'internal',
      internalKey: 'createCitizen',
      ownerScope: 'tenant',
      tenantId,
    },
  });
  await dbA.aiAgentTopic.create({
    data: { agentId: agent.id, topicId: topic.id, promptId: prompt.id, isDefault: true },
  });
  await dbA.aiTopicTool.create({ data: { topicId: topic.id, toolId: tool.id } });
  agentId = agent.id;
  topicId = topic.id;
  promptId = prompt.id;
  toolId = tool.id;

  const definition = await serviceA.createDefinition(scope('write'), {
    name: 'Concurrent workflow',
    slug: `conc-${suffix}`,
  });
  definitionId = definition.id;
}, 180_000);

afterAll(async () => {
  await Promise.all([dbA?.$disconnect(), dbB?.$disconnect()]);
  if (admin) await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('concurrent workflow versioning', () => {
  it('allocates distinct, consistent version numbers from two connections', async () => {
    const [first, second] = await Promise.all([
      serviceA.createVersion(scope('write'), definitionId, versionInput()),
      serviceB.createVersion(scope('write'), definitionId, versionInput()),
    ]);
    expect(first.version).not.toBe(second.version);
    expect([first.version, second.version].sort((a, b) => a - b)).toEqual([1, 2]);
    expect(first.definitionId).toBe(definitionId);
    expect(second.definitionId).toBe(definitionId);
    const rows = await dbA.workflowVersion.findMany({
      where: { definitionId },
      orderBy: { version: 'asc' },
    });
    expect(rows.map((row) => row.version)).toEqual([1, 2]);
    expect(new Set(rows.map((row) => row.digest)).size).toBe(1);
    expect(rows[0].digest).toBe(
      workflowDigest({
        graph: rows[0].graph,
        inputSchema: rows[0].inputSchema,
        outputSchema: rows[0].outputSchema,
        references: rows[0].references,
      }),
    );
  });

  it('serializes concurrent publication of two drafts without partial state', async () => {
    const versions = await dbA.workflowVersion.findMany({
      where: { definitionId },
      orderBy: { version: 'asc' },
    });
    const [first, second] = await Promise.all([
      serviceA.publishVersion(scope('publish'), definitionId, versions[0].id),
      serviceB.publishVersion(scope('publish'), definitionId, versions[1].id),
    ]);
    expect(first.status).toBe('published');
    expect(second.status).toBe('published');

    const rows = await dbA.workflowVersion.findMany({ where: { definitionId } });
    for (const row of rows) {
      expect(row.status).toBe('published');
      expect(row.publishedAt).not.toBeNull();
      expect(row.publishedByUserId).toBe(actorId);
    }
    const definition = await dbA.workflowDefinition.findUniqueOrThrow({ where: { id: definitionId } });
    expect([versions[0].id, versions[1].id]).toContain(definition.publishedVersionId);
    // The pointer references a published version of this definition.
    const pointed = await dbA.workflowVersion.findUniqueOrThrow({
      where: { id: definition.publishedVersionId! },
    });
    expect(pointed).toMatchObject({ definitionId, status: 'published', tenantId });
  });

  it('publishes the same version concurrently exactly once', async () => {
    const version = await serviceA.createVersion(scope('write'), definitionId, versionInput());
    const [first, second] = await Promise.all([
      serviceA.publishVersion(scope('publish'), definitionId, version.id),
      serviceB.publishVersion(scope('publish'), definitionId, version.id),
    ]);
    expect(first.id).toBe(version.id);
    expect(second.id).toBe(version.id);
    const row = await dbA.workflowVersion.findUniqueOrThrow({ where: { id: version.id } });
    expect(row.status).toBe('published');
    // No duplicate publication record can exist: one row, one version number.
    expect(
      await dbA.workflowVersion.count({ where: { definitionId, version: version.version } }),
    ).toBe(1);
  });

  it('races publication against deactivation deterministically', async () => {
    const version = await serviceA.createVersion(scope('write'), definitionId, versionInput());
    const [publish, deactivate] = await Promise.allSettled([
      serviceA.publishVersion(scope('publish'), definitionId, version.id),
      serviceB.deactivateDefinition(scope('write'), definitionId),
    ]);
    expect(deactivate.status).toBe('fulfilled');
    const row = await dbA.workflowVersion.findUniqueOrThrow({ where: { id: version.id } });
    const definition = await dbA.workflowDefinition.findUniqueOrThrow({ where: { id: definitionId } });
    expect(definition.status).toBe('inactive');

    if (publish.status === 'fulfilled') {
      // Publication won the lock: evidence is complete and pointed at.
      expect(row.status).toBe('published');
      expect(definition.publishedVersionId).toBe(row.id);
    } else {
      // Deactivation won: the draft is untouched and nothing was pointed at.
      expect(publish.reason).toMatchObject({ code: 'WORKFLOW_INACTIVE' });
      expect(row.status).toBe('draft');
      expect(row.publishedAt).toBeNull();
    }
  });

  it('never modifies a published version after the race', async () => {
    const published = await dbA.workflowVersion.findMany({
      where: { definitionId, status: 'published' },
      orderBy: { id: 'asc' },
    });
    expect(published.length).toBeGreaterThan(0);
    for (const row of published) {
      await expect(
        dbA.$executeRaw`UPDATE workflow_versions SET digest = repeat('f', 64) WHERE id = ${row.id}::uuid`,
      ).rejects.toThrow(/published and immutable/);
    }
    const snapshot = published.map((row) => ({ id: row.id, digest: row.digest, version: row.version }));
    const after = await dbA.workflowVersion.findMany({
      where: { id: { in: snapshot.map((row) => row.id) } },
      orderBy: { id: 'asc' },
    });
    expect(after.map((row) => ({ id: row.id, digest: row.digest, version: row.version }))).toEqual(
      snapshot,
    );
  });
});
