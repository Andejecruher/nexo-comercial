import { describe, expect, it } from '@jest/globals';
import {
  evaluateDag,
  type DagStep,
} from '../../../services/workflows/workflow-dag.runtime';

/**
 * Phase 2.8D.2E - deterministic DAG policy.
 *
 * Pins branch gating, inclusive joins, skipped propagation and deadlock
 * detection. Skipped is never treated as succeeded: it settles control flow but
 * provides no data.
 */

function dagStep(overrides: Partial<DagStep> & Pick<DagStep, 'id'>): DagStep {
  return { type: 'transform_data', dependsOn: [], status: 'pending', ...overrides };
}

describe('DAG evaluation', () => {
  it('starts the entry step and waits for predecessors', () => {
    const evaluation = evaluateDag([
      dagStep({ id: 'entry', type: 'validate_input', status: 'ready' }),
      dagStep({ id: 'next', dependsOn: ['entry'] }),
    ]);
    expect(evaluation.transitions).toEqual([]);
    expect(evaluation.outcome).toBe('running');
  });

  it('enables a successor only after its dependency succeeded', () => {
    const evaluation = evaluateDag([
      dagStep({ id: 'entry', type: 'validate_input', status: 'succeeded' }),
      dagStep({ id: 'next', dependsOn: ['entry'] }),
    ]);
    expect(evaluation.transitions).toEqual([{ stepId: 'next', status: 'ready' }]);
  });

  it('skips the branch that was not selected', () => {
    const evaluation = evaluateDag([
      dagStep({
        id: 'decision',
        type: 'condition',
        status: 'succeeded',
        decision: { branch: 'onTrue', selectedStepId: 'big', result: true },
        branchTargets: { onTrue: 'big', onFalse: 'small' },
      }),
      dagStep({ id: 'big', dependsOn: ['decision'] }),
      dagStep({ id: 'small', dependsOn: ['decision'] }),
    ]);
    expect(evaluation.transitions).toEqual([
      { stepId: 'big', status: 'ready' },
      { stepId: 'small', status: 'skipped', reason: 'branch_not_selected' },
    ]);
  });

  it('completes an inclusive join when one branch succeeded and the other was skipped', () => {
    const evaluation = evaluateDag([
      dagStep({ id: 'big', status: 'succeeded' }),
      dagStep({ id: 'small', status: 'skipped' }),
      dagStep({ id: 'join', dependsOn: ['big', 'small'] }),
    ]);
    expect(evaluation.transitions).toEqual([{ stepId: 'join', status: 'ready' }]);
  });

  it('skips a step whose dependencies all skipped, and never calls it succeeded', () => {
    const evaluation = evaluateDag([
      dagStep({ id: 'a', status: 'skipped' }),
      dagStep({ id: 'b', dependsOn: ['a'] }),
    ]);
    expect(evaluation.transitions).toEqual([
      { stepId: 'b', status: 'skipped', reason: 'dependency_skipped' },
    ]);
  });

  it('blocks a selected branch whose dependency was skipped (no data)', () => {
    const evaluation = evaluateDag([
      dagStep({
        id: 'decision',
        type: 'condition',
        status: 'succeeded',
        decision: { branch: 'onTrue', selectedStepId: 'target', result: true },
        branchTargets: { onTrue: 'target', onFalse: 'other' },
      }),
      dagStep({ id: 'a', status: 'skipped' }),
      dagStep({ id: 'target', dependsOn: ['a'] }),
    ]);
    expect(evaluation.transitions).toEqual([
      { stepId: 'target', status: 'blocked', reason: 'dependency_skipped' },
    ]);
    expect(evaluation.outcome).toBe('failed');
  });

  it('blocks dependents of a failed step', () => {
    const evaluation = evaluateDag([
      dagStep({ id: 'a', status: 'failed' }),
      dagStep({ id: 'b', dependsOn: ['a'] }),
    ]);
    expect(evaluation.transitions).toEqual([
      { stepId: 'b', status: 'blocked', reason: 'dependency_failed' },
    ]);
  });

  it('reports a deadlock instead of declaring success', () => {
    // No finish step and nothing ready: blocked, never succeeded.
    const evaluation = evaluateDag([
      dagStep({ id: 'entry', type: 'validate_input', status: 'succeeded' }),
      dagStep({ id: 'lonely', dependsOn: ['entry'], status: 'blocked' }),
    ]);
    expect(evaluation.outcome).toBe('failed');

    const deadlock = evaluateDag([
      dagStep({ id: 'entry', type: 'validate_input', status: 'succeeded' }),
      dagStep({ id: 'waiting', dependsOn: ['never'] }),
      dagStep({ id: 'never', status: 'pending', dependsOn: ['waiting'] }),
    ]);
    expect(deadlock.outcome).toBe('blocked');
  });

  it('keeps a waiting step as live work without enabling dependents', () => {
    const evaluation = evaluateDag([
      dagStep({ id: 'entry', type: 'validate_input', status: 'succeeded' }),
      dagStep({ id: 'ai', type: 'ai_execution', dependsOn: ['entry'], status: 'waiting' }),
      dagStep({ id: 'done', type: 'finish', dependsOn: ['ai'], status: 'pending' }),
    ]);
    expect(evaluation.outcome).toBe('running');
    expect(evaluation.transitions).toEqual([]);
  });

  it('treats an uncertain effect as terminal, blocking dependents and success', () => {
    const evaluation = evaluateDag([
      dagStep({ id: 'entry', type: 'validate_input', status: 'succeeded' }),
      dagStep({ id: 'tool', type: 'domain_tool', dependsOn: ['entry'], status: 'uncertain' }),
      dagStep({ id: 'done', type: 'finish', dependsOn: ['tool'], status: 'pending' }),
    ]);
    expect(evaluation.outcome).toBe('blocked');
    expect(evaluation.stopReason).toBe('effect_uncertain');
    expect(evaluation.transitions).toEqual([
      { stepId: 'done', status: 'blocked', reason: 'dependency_uncertain' },
    ]);
  });

  it('only reports success when a finish step succeeded', () => {
    const evaluation = evaluateDag([
      dagStep({ id: 'entry', type: 'validate_input', status: 'succeeded' }),
      dagStep({ id: 'done', type: 'finish', dependsOn: ['entry'], status: 'succeeded' }),
    ]);
    expect(evaluation.outcome).toBe('succeeded');
    expect(evaluation.finishStepId).toBe('done');

    const noFinish = evaluateDag([
      dagStep({ id: 'entry', type: 'validate_input', status: 'succeeded' }),
    ]);
    expect(noFinish.outcome).toBe('blocked');
    expect(noFinish.stopReason).toBe('no_selected_finish');
  });
});
