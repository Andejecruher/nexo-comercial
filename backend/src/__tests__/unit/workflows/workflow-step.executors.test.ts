import { describe, expect, it } from '@jest/globals';
import {
  executeDeterministicStep,
  evaluateExpression,
  isRunnableStepType,
  isWaitStepType,
  validateAgainstSchema,
  type RuntimeStep,
  type StepRuntimeInput,
} from '../../../services/workflows/workflow-step.executors';

/**
 * Phase 2.8D.2E - deterministic executors.
 *
 * These tests pin the closed grammar: no code execution, no prototype
 * pollution, no unbounded growth, explicit handling of absent fields.
 */

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    amount: { type: 'number' },
    customer: { type: 'string', maxLength: 20 },
    kind: { type: 'string', enum: ['a', 'b'] },
  },
  required: ['amount'],
  additionalProperties: false,
};

const baseInput: StepRuntimeInput = {
  executionInput: { amount: 150, customer: 'ACME', kind: 'a' },
  stepOutputs: {},
  dependsOn: [],
};

function step(overrides: Partial<RuntimeStep> & Pick<RuntimeStep, 'type'>): RuntimeStep {
  return { id: 's1', dependsOn: [], config: {}, ...overrides };
}

describe('bounded schema validation', () => {
  it('accepts a valid document and rejects unknown, missing and mistyped properties', () => {
    expect(validateAgainstSchema({ amount: 1 }, INPUT_SCHEMA)).toEqual([]);
    expect(validateAgainstSchema({ amount: 1, extra: true }, INPUT_SCHEMA)).toContain(
      '$.extra is not allowed',
    );
    expect(validateAgainstSchema({}, INPUT_SCHEMA)).toContain('$.amount is required');
    expect(validateAgainstSchema({ amount: 'x' }, INPUT_SCHEMA)).toContain('$.amount must be "number"');
    expect(validateAgainstSchema({ amount: 1, kind: 'z' }, INPUT_SCHEMA)).toContain(
      '$.kind is not an allowed value',
    );
    expect(validateAgainstSchema({ amount: 1, customer: 'x'.repeat(21) }, INPUT_SCHEMA)).toContain(
      '$.customer exceeds maxLength',
    );
  });
});

describe('validate_input step', () => {
  it('validates the execution input at the entry step', () => {
    const outcome = executeDeterministicStep(
      step({ type: 'validate_input', config: { schema: INPUT_SCHEMA } }),
      baseInput,
    );
    expect(outcome.kind).toBe('succeeded');
  });

  it('fails in a controlled way on invalid input', () => {
    const outcome = executeDeterministicStep(
      step({ type: 'validate_input', config: { schema: INPUT_SCHEMA } }),
      { ...baseInput, executionInput: { amount: 'nope' } },
    );
    expect(outcome).toMatchObject({ kind: 'failed', code: 'WORKFLOW_INPUT_INVALID' });
  });
});

describe('transform_data step', () => {
  it('applies set, copy and default deterministically', () => {
    const outcome = executeDeterministicStep(
      step({
        type: 'transform_data',
        config: {
          operations: [
            { op: 'set', target: 'quote.currency', value: 'MXN' },
            { op: 'copy', from: 'input.customer', target: 'quote.customer' },
            { op: 'default', target: 'quote.currency', value: 'USD' },
            { op: 'default', target: 'quote.channel', value: 'web' },
            { op: 'copy', from: 'input.missing', target: 'quote.absent' },
          ],
        },
      }),
      baseInput,
    );
    expect(outcome.kind).toBe('succeeded');
    if (outcome.kind !== 'succeeded') return;
    expect(outcome.output).toMatchObject({
      quote: { currency: 'MXN', customer: 'ACME', channel: 'web' },
    });
    expect(JSON.stringify(outcome.output)).not.toContain('absent');
  });

  it('rejects prototype-polluting and unbounded paths', () => {
    for (const target of ['__proto__.polluted', 'constructor.prototype.x', 'a.b.c.d.e.f.g.h.i']) {
      const outcome = executeDeterministicStep(
        step({ type: 'transform_data', config: { operations: [{ op: 'set', target, value: 1 }] } }),
        baseInput,
      );
      expect(outcome).toMatchObject({ kind: 'failed', code: 'WORKFLOW_TRANSFORM_INVALID' });
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('never executes a string as code', () => {
    const outcome = executeDeterministicStep(
      step({
        type: 'transform_data',
        config: {
          operations: [{ op: 'set', target: 'quote.echo', value: '${process.env.SECRET}' }],
        },
      }),
      baseInput,
    );
    expect(outcome.kind).toBe('succeeded');
    if (outcome.kind !== 'succeeded') return;
    expect((outcome.output as { quote: { echo: string } }).quote.echo).toBe(
      '${process.env.SECRET}',
    );
  });

  it('never resolves environment variables or global objects through a path', () => {
    const document = { input: { amount: 1 }, steps: {} };
    for (const path of [
      'process.env.SECRET',
      'globalThis.process',
      'env.SECRET',
      'require',
      'Function',
    ]) {
      expect(evaluateExpression({ exists: { path } }, document)).toBe(false);
    }
    for (const path of ['constructor.constructor', '__proto__.x', 'prototype.x']) {
      expect(() => evaluateExpression({ exists: { path } }, document)).toThrow();
    }
    const outcome = executeDeterministicStep(
      step({
        type: 'transform_data',
        config: { operations: [{ op: 'copy', from: 'process.env.SECRET', target: 'quote.leak' }] },
      }),
      baseInput,
    );
    expect(outcome.kind).toBe('succeeded');
    if (outcome.kind !== 'succeeded') return;
    expect(JSON.stringify(outcome.output)).not.toContain('leak');
  });
});

describe('condition step', () => {
  const document = {
    input: { amount: 150, label: 'x' },
    steps: { previous: { score: 10 } },
  };

  it('selects a branch and records the decision', () => {
    const outcome = executeDeterministicStep(
      step({
        type: 'condition',
        config: {
          when: { gt: [{ path: 'input.amount' }, { literal: 100 }] },
          onTrue: 'big',
          onFalse: 'small',
        },
      }),
      baseInput,
    );
    expect(outcome).toMatchObject({
      kind: 'succeeded',
      decision: { branch: 'onTrue', selectedStepId: 'big', result: true },
    });
  });

  it('treats a missing operand as false and isEmpty/exists as explicit', () => {
    expect(evaluateExpression({ eq: [{ path: 'input.absent' }, { literal: null }] }, document)).toBe(false);
    expect(evaluateExpression({ neq: [{ path: 'input.absent' }, { literal: null }] }, document)).toBe(false);
    expect(evaluateExpression({ exists: { path: 'input.absent' } }, document)).toBe(false);
    expect(evaluateExpression({ isEmpty: { path: 'input.absent' } }, document)).toBe(true);
    expect(evaluateExpression({ exists: { path: 'input.amount' } }, document)).toBe(true);
  });

  it('fails on incompatible operand types instead of guessing', () => {
    const outcome = executeDeterministicStep(
      step({
        type: 'condition',
        config: {
          when: { gt: [{ path: 'input.customer' }, { literal: 3 }] },
          onTrue: 'a',
          onFalse: 'b',
        },
      }),
      baseInput,
    );
    expect(outcome).toMatchObject({ kind: 'failed', code: 'WORKFLOW_CONDITION_INVALID' });
  });

  it('supports and/or/not', () => {
    expect(
      evaluateExpression(
        {
          and: [
            { eq: [{ path: 'input.label' }, { literal: 'x' }] },
            { not: { gt: [{ path: 'input.amount' }, { literal: 1000 }] } },
          ],
        },
        document,
      ),
    ).toBe(true);
  });
});

describe('finish step', () => {
  const outputSchema = {
    type: 'object',
    properties: { tier: { type: 'string' }, joined: { type: 'boolean' } },
    required: ['tier', 'joined'],
    additionalProperties: false,
  };

  it('resolves the authorized output and validates the published schema', () => {
    const outcome = executeDeterministicStep(
      step({ type: 'finish', config: { outputPath: 'steps.join.result' } }),
      {
        ...baseInput,
        dependsOn: ['join'],
        stepOutputs: { join: { result: { tier: 'priority', joined: true } } },
        outputSchema,
      },
    );
    expect(outcome).toMatchObject({
      kind: 'finish',
      result: { tier: 'priority', joined: true },
    });
  });

  it('fails when the path is missing or the schema does not match', () => {
    expect(
      executeDeterministicStep(
        step({ type: 'finish', config: { outputPath: 'steps.join.missing' } }),
        { ...baseInput, dependsOn: ['join'], stepOutputs: { join: {} }, outputSchema },
      ),
    ).toMatchObject({ kind: 'failed', code: 'WORKFLOW_OUTPUT_MISSING' });

    expect(
      executeDeterministicStep(
        step({ type: 'finish', config: { outputPath: 'steps.join.result' } }),
        {
          ...baseInput,
          dependsOn: ['join'],
          stepOutputs: { join: { result: { tier: 1, joined: true } } },
          outputSchema,
        },
      ),
    ).toMatchObject({ kind: 'failed', code: 'WORKFLOW_OUTPUT_INVALID' });
  });
});

describe('blocked step types', () => {
  it('dispatches wait_for_event as a wait but not as a deterministic executor', () => {
    expect(isRunnableStepType('wait_for_event')).toBe(true);
    expect(isWaitStepType('wait_for_event')).toBe(true);
    expect(isWaitStepType('ai_execution')).toBe(false);
    expect(isRunnableStepType('external_tool')).toBe(false);
  });

  it('never executes ai_execution, domain_tool, wait_for_event or external_tool', () => {
    for (const type of ['ai_execution', 'domain_tool', 'wait_for_event', 'external_tool']) {
      const outcome = executeDeterministicStep(
        { id: 's', type: type as never, dependsOn: [], config: {} },
        baseInput,
      );
      expect(outcome).toMatchObject({ kind: 'failed', code: 'WORKFLOW_STEP_TYPE_BLOCKED' });
    }
  });
});
