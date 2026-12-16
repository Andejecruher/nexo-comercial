import { describe, expect, it } from '@jest/globals';
import {
  BLOCKED_STEP_TYPES,
  WORKFLOW_GRAPH_LIMITS,
  WORKFLOW_STEP_TYPES,
  declaredInputMatchesStart,
  validateWorkflowGraph,
  validateSchemaObject,
  workflowDigest,
} from '../../../services/workflows/workflow-graph.validator';

/**
 * Phase 2.8D.1C — closed DAG validation.
 *
 * The validator accepts a declarative shape only. These tests pin every
 * rejection the runtime depends on: the validator never executes a step, never
 * evaluates an expression and never resolves a handler.
 */

const AGENT = '11111111-1111-4111-8111-111111111111';
const TOPIC = '22222222-2222-4222-8222-222222222222';
const PROMPT = '33333333-3333-4333-8333-333333333333';
const TOOL = '44444444-4444-4444-8444-444444444444';

const INPUT_SCHEMA = {
  type: 'object',
  properties: { name: { type: 'string' } },
  additionalProperties: false,
};

interface RawStep {
  id: string;
  type: string;
  dependsOn?: string[];
  config?: Record<string, unknown>;
}

function graph(steps: RawStep[], start = 'entry'): Record<string, unknown> {
  return { start, steps };
}

function validSteps(): RawStep[] {
  return [
    { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
    {
      id: 'check',
      type: 'condition',
      dependsOn: ['entry'],
      config: { when: { exists: { path: 'name' } }, onTrue: 'ai', onFalse: 'done' },
    },
    {
      id: 'ai',
      type: 'ai_execution',
      dependsOn: ['check'],
      config: { agentId: AGENT, topicId: TOPIC, promptId: PROMPT },
    },
    {
      id: 'tool',
      type: 'domain_tool',
      dependsOn: ['ai'],
      config: { toolId: TOOL },
    },
    { id: 'done', type: 'finish', dependsOn: ['tool'], config: {} },
  ];
}

function issuesOf(input: unknown): string[] {
  const result = validateWorkflowGraph(input);
  if (result.ok) throw new Error('Expected the graph to be rejected');
  return result.issues;
}

function expectIssue(input: unknown, pattern: RegExp): void {
  expect(issuesOf(input).join('\n')).toMatch(pattern);
}

describe('validateWorkflowGraph', () => {
  it('accepts a closed acyclic graph and collects sorted references', () => {
    const result = validateWorkflowGraph(graph(validSteps()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.graph.start).toBe('entry');
    expect(result.references).toEqual({
      agentIds: [AGENT],
      topicIds: [TOPIC],
      promptIds: [PROMPT],
      toolIds: [TOOL],
    });
  });

  it('declares exactly the closed step type catalogue', () => {
    expect(WORKFLOW_STEP_TYPES).toEqual([
      'validate_input',
      'transform_data',
      'condition',
      'ai_execution',
      'domain_tool',
      'wait_for_event',
      'finish',
    ]);
    expect(BLOCKED_STEP_TYPES).toEqual(['external_tool']);
  });

  it('rejects a non-object graph', () => {
    expectIssue('not a graph', /graph must be an object/);
    expectIssue([], /graph must be an object/);
  });

  it('rejects unsupported graph keys', () => {
    expectIssue({ ...graph(validSteps()), handler: 'x' }, /unsupported keys: handler/);
  });

  it('rejects duplicate step ids', () => {
    const steps = validSteps();
    steps.push({ id: 'done', type: 'finish', config: {} });
    expectIssue(graph(steps), /"done" is duplicated/);
  });

  it('rejects a missing dependency', () => {
    const steps = validSteps();
    steps[3].dependsOn = ['ghost'];
    expectIssue(graph(steps), /depends on unknown step "ghost"/);
  });

  it('rejects a self dependency', () => {
    const steps = validSteps();
    steps[3].dependsOn = ['tool'];
    expectIssue(graph(steps), /cannot reference itself/);
  });

  it('rejects duplicate dependencies', () => {
    const steps = validSteps();
    steps[3].dependsOn = ['ai', 'ai'];
    expectIssue(graph(steps), /dependsOn contains duplicates/);
  });

  it('rejects an indirect cycle', () => {
    const steps = validSteps();
    // done -> tool -> ai -> check -> done (via the onFalse branch) is a cycle.
    steps[4].dependsOn = ['tool'];
    steps[1].config = { ...steps[1].config, onFalse: 'entry' };
    expectIssue(graph(steps), /cycle/);
  });

  it('rejects a branch to an unknown step', () => {
    const steps = validSteps();
    steps[1].config = { ...steps[1].config, onTrue: 'ghost' };
    expectIssue(graph(steps), /branches to unknown step "ghost"/);
  });

  it('rejects an invalid start', () => {
    expectIssue(graph(validSteps(), 'ghost'), /graph.start must reference an existing step/);
    expectIssue(graph(validSteps(), 'not-an-id!'), /graph.start must be a step id/);
  });

  it('rejects a start step that is not validate_input or declares dependencies', () => {
    expectIssue(graph(validSteps(), 'check'), /graph.start must be a validate_input step/);
    const steps = validSteps();
    steps[0].dependsOn = ['done'];
    expectIssue(graph(steps), /graph.start cannot declare dependencies/);
  });

  it('rejects an unreachable step', () => {
    const steps = validSteps();
    steps.push({ id: 'orphan', type: 'wait_for_event', config: { eventType: 'ticket.created', timeoutSeconds: 30 } });
    expectIssue(graph(steps), /step "orphan" is unreachable from start/);
  });

  it('accepts a declarative wait schema and rejects an unbounded one', () => {
    const steps = validSteps();
    steps.push({
      id: 'wait',
      type: 'wait_for_event',
      dependsOn: ['entry'],
      config: {
        eventType: 'customer.information_provided',
        timeoutSeconds: 60,
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string', maxLength: 100 } },
          required: ['text'],
          additionalProperties: false,
        },
      },
    });
    expect(validateWorkflowGraph(graph(steps)).ok).toBe(true);
    steps[steps.length - 1]!.config = {
      eventType: 'customer.information_provided',
      timeoutSeconds: 60,
      inputSchema: { type: 'array' },
    };
    expectIssue(graph(steps), /inputSchema.type must be "object"/);
  });

  it('rejects a graph without a reachable finish step', () => {
    const steps = validSteps().filter((step) => step.id !== 'done');
    steps[1].config = {
      when: { exists: { path: 'name' } },
      onTrue: 'ai',
      onFalse: 'tool',
    };
    expectIssue(graph(steps), /at least one reachable finish step/);
  });

  it('rejects a terminal step that is not finish or wait_for_event', () => {
    const steps: RawStep[] = [
      { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
      {
        id: 'stuck',
        type: 'transform_data',
        dependsOn: ['entry'],
        config: { operations: [{ op: 'copy', target: 'a', from: 'b' }] },
      },
    ];
    expectIssue(graph(steps), /terminal step "stuck" must be finish or wait_for_event/);
  });

  it('rejects an unknown step type', () => {
    const steps = validSteps();
    steps.push({ id: 'shell', type: 'shell', config: {} });
    expectIssue(graph(steps), /type is not a supported step type/);
  });

  it('rejects the blocked external_tool type', () => {
    const steps = validSteps();
    steps.push({ id: 'external', type: 'external_tool', config: {} });
    expectIssue(graph(steps), /external_tool.*blocked/);
  });

  it('rejects more than one ai_execution step', () => {
    const steps = validSteps();
    steps.push({
      id: 'ai2',
      type: 'ai_execution',
      dependsOn: ['ai'],
      config: { agentId: AGENT, topicId: TOPIC, promptId: PROMPT },
    });
    steps[4].dependsOn = ['tool', 'ai2'];
    expectIssue(graph(steps), /at most one ai_execution/);
  });

  it('rejects branch/output incompatibility with the declared input schema', () => {
    const result = validateWorkflowGraph(graph(validSteps()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(declaredInputMatchesStart(result.graph, INPUT_SCHEMA)).toBe(true);
    expect(
      declaredInputMatchesStart(result.graph, {
        type: 'object',
        properties: { other: { type: 'string' } },
      }),
    ).toBe(false);
  });

  it('rejects a graph over the maximum step count', () => {
    const steps: RawStep[] = [
      { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
      { id: 'done', type: 'finish', dependsOn: ['entry'], config: {} },
    ];
    for (let index = 0; index < WORKFLOW_GRAPH_LIMITS.maxSteps; index += 1) {
      steps.push({
        id: `t${index}`,
        type: 'transform_data',
        dependsOn: ['entry'],
        config: { operations: [{ op: 'copy', target: 'a', from: 'b' }] },
      });
    }
    const result = validateWorkflowGraph(graph(steps));
    if (result.ok) throw new Error('Expected the graph to be rejected');
    expect(result.issues.join('\n')).toMatch(/maximum step count/);
  });

  it('rejects an over-deep chain', () => {
    const steps: RawStep[] = [
      { id: 'entry', type: 'validate_input', config: { schema: INPUT_SCHEMA } },
    ];
    let previous = 'entry';
    for (let index = 0; index < WORKFLOW_GRAPH_LIMITS.maxDepth + 1; index += 1) {
      const id = `t${index}`;
      steps.push({ id, type: 'transform_data', dependsOn: [previous], config: { operations: [{ op: 'copy', target: 'a', from: 'b' }] } });
      previous = id;
    }
    steps.push({ id: 'done', type: 'finish', dependsOn: [previous], config: {} });
    const result = validateWorkflowGraph(graph(steps));
    // The chain is long but valid until the depth limit is crossed.
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join('\n')).toMatch(/maximum depth/);
  });

  it('rejects an oversized serialized graph', () => {
    const steps = validSteps();
    steps[0].config = {
      schema: {
        type: 'object',
        properties: { name: { type: 'string', enum: Array.from({ length: 20 }, (_, i) => 'x'.repeat(4000) + i) } },
        additionalProperties: false,
      },
    };
    expectIssue(graph(steps), /maximum serialized size/);
  });

  it('rejects an oversized expression', () => {
    let expression: unknown = { exists: { path: 'a' } };
    for (let index = 0; index < WORKFLOW_GRAPH_LIMITS.maxExpressionDepth + 1; index += 1) {
      expression = { not: expression };
    }
    const steps = validSteps();
    steps[1].config = { ...steps[1].config, when: expression };
    expectIssue(graph(steps), /maximum expression depth/);
  });

  it('rejects an unknown expression operator and literal code', () => {
    const steps = validSteps();
    steps[1].config = {
      ...steps[1].config,
      when: { eval: 'process.exit(1)' },
    };
    expectIssue(graph(steps), /exactly one supported operator/);
  });

  it('rejects a transform operation outside the closed set', () => {
    const steps = validSteps();
    steps.push({
      id: 'map',
      type: 'transform_data',
      dependsOn: ['entry'],
      config: { operations: [{ op: 'exec', target: 'a', value: 'rm -rf /' }] },
    });
    steps[4].dependsOn = ['tool', 'map'];
    expectIssue(graph(steps), /op is not a supported operation/);
  });

  it('rejects secrets in configuration', () => {
    const steps = validSteps();
    steps[0].config = { ...steps[0].config, apiKey: 'sk-live-abcdefghijklmnop' };
    expectIssue(graph(steps), /secret-bearing key/);

    const tokenSteps = validSteps();
    tokenSteps[4].config = { outputPath: 'a', note: 'Bearer abcdefghijklmnop' };
    expectIssue(graph(tokenSteps), /looks like a credential/);
  });

  it('rejects arbitrary config keys on every step type', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['validate_input', { schema: INPUT_SCHEMA, handler: 'x' }],
      ['transform_data', { operations: [{ op: 'copy', target: 'a', from: 'b' }], code: 'x' }],
      ['condition', { when: { exists: { path: 'a' } }, onTrue: 'ai', onFalse: 'done', script: 'x' }],
      ['ai_execution', { agentId: AGENT, topicId: TOPIC, promptId: PROMPT, model: 'x' }],
      ['domain_tool', { toolId: TOOL, url: 'https://evil.test' }],
      ['wait_for_event', { eventType: 'ticket.created', timeoutSeconds: 5, poll: true }],
      ['finish', { outputPath: 'a', status: 'x' }],
    ];
    for (const [type, config] of cases) {
      const steps = validSteps();
      steps.push({ id: 'extra', type, dependsOn: ['entry'], config });
      const result = validateWorkflowGraph(graph(steps));
      if (result.ok) throw new Error(`Expected ${type} to reject unsupported keys`);
      expect(result.issues.join('\n')).toMatch(/unsupported keys/);
    }
  });

  it.each(['__proto__', 'constructor', 'prototype'])(
    'rejects a schema property named %s',
    (reserved) => {
      const issues: string[] = [];
      const schema = {
        type: 'object',
        properties: { [reserved]: { type: 'string' } },
        additionalProperties: false,
      };
      validateSchemaObject(schema, 'schema', issues);
      expect(issues.join('\n')).toMatch(/reserved key/);
    },
  );

  it('does not let a reserved key widen the prototype of a parsed document', () => {
    const parsed = JSON.parse(
      '{"start":"entry","steps":[{"id":"entry","type":"validate_input","config":{"schema":{"type":"object","properties":{"__proto__":{"type":"string"}},"additionalProperties":false}}}]}',
    ) as Record<string, unknown>;
    const result = validateWorkflowGraph(parsed);
    expect(result.ok).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects prototype keys in step configuration without polluting Object', () => {
    const steps = validSteps();
    steps[0].config = JSON.parse(
      '{"schema":{"type":"object","properties":{},"additionalProperties":false},"__proto__":{"polluted":true},"constructor":{"x":1}}',
    ) as Record<string, unknown>;
    expectIssue(graph(steps), /unsupported keys/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('keeps recursive workflow admission out of the closed catalogue', () => {
    // One AI step per graph and no step type that starts another workflow:
    // recursion can only produce a bounded AI child, never a nested execution.
    expect(WORKFLOW_GRAPH_LIMITS.maxAiExecutionSteps).toBe(1);
    expect(WORKFLOW_STEP_TYPES as readonly string[]).not.toContain('start_workflow');
    expect(WORKFLOW_STEP_TYPES as readonly string[]).not.toContain('subworkflow');
  });

  it('rejects invalid schemas', () => {
    const cases: unknown[] = [
      'not an object',
      { type: 'array', properties: {} },
      { type: 'object', properties: {}, additionalProperties: true },
      { type: 'object', properties: {}, required: ['ghost'] },
      { type: 'object', properties: { a: { type: 'object' } } },
      { type: 'object', properties: { a: { type: 'string', pattern: '.*' } } },
      { type: 'object', properties: { a: { type: 'string', maxLength: 0 } } },
      { type: 'object', properties: { a: { type: 'string', enum: [] } } },
      { type: 'object', properties: { a: { type: 'string', items: { type: 'string' } } } },
    ];
    for (const schema of cases) {
      const issues: string[] = [];
      validateSchemaObject(schema, 'schema', issues);
      expect(issues.length).toBeGreaterThan(0);
    }
  });

  it('computes a deterministic digest independent of key order', () => {
    const a = workflowDigest({
      graph: { start: 'entry', steps: [] },
      inputSchema: INPUT_SCHEMA,
      outputSchema: { type: 'object', properties: {} },
      references: { agentIds: [AGENT], toolIds: [] },
    });
    const b = workflowDigest({
      references: { toolIds: [], agentIds: [AGENT] },
      outputSchema: { properties: {}, type: 'object' },
      inputSchema: { additionalProperties: false, properties: { name: { type: 'string' } }, type: 'object' },
      graph: { steps: [], start: 'entry' },
    });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
  });
});
