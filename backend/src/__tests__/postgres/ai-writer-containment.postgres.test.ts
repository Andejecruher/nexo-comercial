import { randomUUID } from 'node:crypto';
import {
  AiExecutionAuthorization,
  type AiExecutionScope,
} from '../../ai/security/ai-execution-authorization';
import { AiRunRecovery } from '../../ai/security/ai-run-recovery';
import { projectAgent } from '../../ai/registry/agent.registry';
import { AILogger, AI_LEGACY_WRITER_CONTAINMENT_REASON } from '../../ai/logging/ai.logger';
import { PrismaService } from '../../services/prisma.service';

/**
 * Phase 2.8D.1 (PRE-2) — legacy writer containment.
 *
 * `AILogger.startRun` is no longer an execution producer. Every row it writes is
 * terminal audit evidence, and this suite proves the containment properties that
 * the orchestrator change relies on:
 *   - the row cannot be reclassified into an admitted principal;
 *   - recovery never treats it as abandoned work;
 *   - it never receives an `AiExecutionScope`;
 *   - it cannot invoke the authorization boundary or its tools;
 *   - its NULL `source_message_id` cannot collide with, or block, a legitimate
 *     admitted execution for the same message.
 */

const db = new PrismaService();
const other = new PrismaService();
const boundary = new AiExecutionAuthorization(db);
const logger = new AILogger(db);

async function fixture() {
  const suffix = randomUUID();
  const agent = await db.aiAgent.create({
    data: { slug: `contain-${suffix}`, name: 'Synthetic agent', provider: 'openai', model: 'fake' },
  });
  const line = await db.communicationLine.create({
    data: {
      displayName: 'Synthetic line',
      externalIdentifier: suffix,
      aiEnabled: true,
      agentId: agent.id,
    },
  });
  const citizen = await db.citizen.create({
    data: {
      phone: String(BigInt(`0x${suffix.replace(/-/g, '').slice(0, 11)}`)),
      name: 'Contained contact',
    },
  });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, meta: { create: { communicationLineId: line.id } } },
  });
  const message = await db.message.create({
    data: { conversationId: conversation.id, direction: 'inbound', body: 'Synthetic inbound' },
  });
  const topic = await db.aiTopic.create({
    data: { slug: `contain-${suffix}`, name: 'Synthetic topic' },
  });
  const prompt = await db.aiPrompt.create({
    data: { name: 'Synthetic prompt', topicId: topic.id, content: 'Contained prompt' },
  });
  await db.aiAgentTopic.create({
    data: { agentId: agent.id, topicId: topic.id, promptId: prompt.id, isDefault: true },
  });
  const input = {
    conversationId: conversation.id,
    citizenId: citizen.id,
    communicationLineId: line.id,
    agentId: agent.id,
    topicId: topic.id,
    promptId: prompt.id,
    sourceMessageId: message.id,
    correlationId: suffix,
    maxIterations: 4,
    maxToolCalls: 8,
    agent: projectAgent(agent),
    topic: {
      topicId: topic.id,
      topicSlug: topic.slug,
      promptId: prompt.id,
      promptContent: prompt.content,
    },
    principal: { kind: 'historical_compat', trigger: 'historical_inbound_message' } as const,
  };
  return { agent, line, citizen, conversation, message, topic, prompt, input };
}

afterAll(async () => {
  await Promise.all([db.$disconnect(), other.$disconnect()]);
});

it('writes terminal audit evidence and never a recoverable running execution', async () => {
  const f = await fixture();
  const runId = await logger.startRun({
    conversationId: f.conversation.id,
    citizenId: f.citizen.id,
    communicationLineId: f.line.id,
    agentId: f.agent.id,
    topicId: f.topic.id,
    promptId: f.prompt.id,
    provider: 'openai',
    model: 'fake',
    inputMessage: 'synthetic legacy input',
    promptSnapshot: 'synthetic legacy prompt',
    maxSteps: 4,
    correlationId: f.input.correlationId,
  });

  const run = await db.aiRun.findUniqueOrThrow({ where: { id: runId } });
  expect(run).toMatchObject({
    status: 'skipped',
    errorMessage: AI_LEGACY_WRITER_CONTAINMENT_REASON,
    principalKind: null,
    actorUserId: null,
    sourceMessageId: null,
    configurationDigest: null,
    policyIdentity: null,
    attemptToken: null,
    leaseUntil: null,
    deadline: null,
    stopReason: null,
    maxToolCalls: null,
  });
  expect(run.finishedAt).not.toBeNull();

  const recovery = new AiRunRecovery(other);
  const outcomes = await recovery.recoverAbandoned();
  expect(outcomes.some((outcome) => 'runId' in outcome && outcome.runId === runId)).toBe(false);
  expect(await db.aiToolCall.count({ where: { runId } })).toBe(0);
});

it('cannot be reclassified into an admitted principal', async () => {
  const f = await fixture();
  const runId = await logger.startRun({
    conversationId: f.conversation.id,
    citizenId: f.citizen.id,
    communicationLineId: f.line.id,
    agentId: f.agent.id,
    topicId: f.topic.id,
    promptId: f.prompt.id,
    provider: 'openai',
    model: 'fake',
    inputMessage: 'synthetic legacy input',
    promptSnapshot: 'synthetic legacy prompt',
    maxSteps: 4,
    correlationId: f.input.correlationId,
  });

  // An admitted principal is not a flag a legacy row can acquire later: the
  // identity trigger rejects any principal transition on an existing row.
  await expect(
    db.$executeRaw`
      UPDATE ai_runs SET principal_kind = 'historical_compat',
        source_message_id = ${f.message.id}::uuid, configuration_digest = repeat('c', 64),
        policy_identity = 'historical:legacy:v1', attempt_token = gen_random_uuid(),
        deadline = clock_timestamp() + interval '60 seconds',
        lease_until = clock_timestamp() + interval '60 seconds', max_tool_calls = 8
      WHERE id = ${runId}::uuid`,
  ).rejects.toMatchObject({ meta: { code: '23514' } });
});

it('never receives an execution scope and cannot invoke authorized tools', async () => {
  const f = await fixture();
  const runId = await logger.startRun({
    conversationId: f.conversation.id,
    citizenId: f.citizen.id,
    communicationLineId: f.line.id,
    agentId: f.agent.id,
    topicId: f.topic.id,
    promptId: f.prompt.id,
    provider: 'openai',
    model: 'fake',
    inputMessage: 'synthetic legacy input',
    promptSnapshot: 'synthetic legacy prompt',
    maxSteps: 4,
    correlationId: f.input.correlationId,
  });

  const forged = {
    executionId: runId,
    attemptToken: randomUUID(),
    deadline: new Date(Date.now() + 60_000),
    principal: { kind: 'historical_compat', trigger: 'historical_inbound_message' },
  } as AiExecutionScope;

  await expect(boundary.revalidate(forged)).resolves.toBe(false);
  await expect(
    boundary.invoke(forged, 1, { id: 'x', name: 'createCitizen', input: { phone: '1' } }),
  ).resolves.toEqual({ error: 'AI_TOOL_DENIED', reason: 'invalid_scope' });
  await expect(boundary.finish(forged, 'completed')).resolves.toBe(false);
  expect(await db.aiRun.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
    status: 'skipped',
  });
});

it('does not collide with, or block, a legitimate admitted execution of the same message', async () => {
  const f = await fixture();
  const contained = await logger.startRun({
    conversationId: f.conversation.id,
    citizenId: f.citizen.id,
    communicationLineId: f.line.id,
    agentId: f.agent.id,
    topicId: f.topic.id,
    promptId: f.prompt.id,
    provider: 'openai',
    model: 'fake',
    inputMessage: 'synthetic legacy input',
    promptSnapshot: 'synthetic legacy prompt',
    maxSteps: 4,
    correlationId: f.input.correlationId,
  });

  const admission = await boundary.start(f.input);
  if (admission?.kind !== 'admitted') throw new Error('Expected one admitted execution');
  expect(admission.scope.executionId).not.toBe(contained);

  const admitted = await db.aiRun.findUniqueOrThrow({
    where: { id: admission.scope.executionId },
  });
  expect(admitted).toMatchObject({
    sourceMessageId: f.message.id,
    principalKind: 'historical_compat',
    status: 'running',
    inputMessage: '',
  });
  // The contained row keeps its own identity and stays terminal.
  const containedRow = await db.aiRun.findUniqueOrThrow({ where: { id: contained } });
  expect(containedRow.status).toBe('skipped');
  expect(containedRow.sourceMessageId).toBeNull();

  // The accepted attempt is the only authoritative execution for the message.
  await expect(boundary.revalidate(admission.scope)).resolves.toBe(true);
  await expect(boundary.start(f.input)).resolves.toEqual({
    kind: 'replay',
    executionId: admission.scope.executionId,
  });
});
