/**
 * Phase 2.8D.2E - deterministic DAG evaluation.
 *
 * The graph shape is frozen by the published version. This module decides, from
 * persisted step states only, which pending logical steps become ready, which
 * are skipped because their branch was not selected, and which are blocked
 * because a required predecessor cannot provide data.
 *
 * Join policy (explicit and documented): `dependsOn` is an inclusive join. A
 * step runs once every dependency is settled (succeeded or skipped) AND at least
 * one dependency succeeded. `skipped` settles control flow but never provides
 * data: a step whose dependencies all skipped is skipped, never succeeded. A
 * step that is the target of a condition is additionally gated by that
 * condition's persisted decision.
 */

export type DagStepStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'skipped'
  | 'failed'
  | 'uncertain'
  | 'blocked'
  | 'cancelled';

export interface DagStep {
  id: string;
  type: string;
  dependsOn: string[];
  status: DagStepStatus;
  /** Persisted condition decision, if the step is a condition that already ran. */
  decision?: { branch: 'onTrue' | 'onFalse'; selectedStepId: string; result: boolean } | null;
  /** Condition branch targets, so a non-selected target is recognizable. */
  branchTargets?: { onTrue: string; onFalse: string } | null;
}

export interface DagTransition {
  stepId: string;
  status: 'ready' | 'skipped' | 'blocked';
  reason?: string;
}

export interface DagEvaluation {
  transitions: DagTransition[];
  outcome: 'running' | 'succeeded' | 'failed' | 'blocked';
  stopReason?: string;
  finishStepId?: string;
}

const TERMINAL = new Set<DagStepStatus>([
  'succeeded',
  'skipped',
  'failed',
  'uncertain',
  'blocked',
  'cancelled',
]);

function branchParentsOf(step: DagStep, steps: DagStep[]): DagStep[] {
  return steps.filter(
    (candidate) =>
      candidate.type === 'condition' &&
      candidate.branchTargets != null &&
      (candidate.branchTargets.onTrue === step.id || candidate.branchTargets.onFalse === step.id),
  );
}

export function evaluateDag(steps: DagStep[]): DagEvaluation {
  if (steps.length === 0) return { outcome: 'blocked', transitions: [], stopReason: 'empty_graph' };
  const byId = new Map(steps.map((step) => [step.id, step]));
  const transitions: DagTransition[] = [];
  const transitioned = new Set<string>();

  for (let round = 0; round < steps.length + 1; round += 1) {
    let changed = false;
    for (const step of steps) {
      if (step.status !== 'pending' || transitioned.has(step.id)) continue;
      const dependencies = step.dependsOn.map((id) => byId.get(id));
      if (dependencies.some((dependency) => dependency === undefined)) {
        transitions.push({ stepId: step.id, status: 'blocked', reason: 'dependency_unknown' });
        transitioned.add(step.id);
        changed = true;
        continue;
      }
      const resolved = dependencies as DagStep[];

      const dead = resolved.find((dependency) =>
        ['failed', 'blocked', 'cancelled', 'uncertain'].includes(dependency.status),
      );
      if (dead) {
        transitions.push({
          stepId: step.id,
          status: 'blocked',
          reason: `dependency_${dead.status}`,
        });
        transitioned.add(step.id);
        changed = true;
        continue;
      }
      if (resolved.some((dependency) => !TERMINAL.has(dependency.status))) continue;

      const branchParents = branchParentsOf(step, steps);
      const undecidedBranch = branchParents.find(
        (parent) => !TERMINAL.has(parent.status) || parent.decision == null,
      );
      if (undecidedBranch) continue;
      const selectedByBranch = branchParents.some(
        (parent) => parent.decision?.selectedStepId === step.id,
      );
      if (branchParents.length > 0 && !selectedByBranch) {
        transitions.push({
          stepId: step.id,
          status: 'skipped',
          reason: 'branch_not_selected',
        });
        transitioned.add(step.id);
        changed = true;
        continue;
      }

      if (resolved.length > 0) {
        const succeeded = resolved.filter((dependency) => dependency.status === 'succeeded');
        if (succeeded.length === 0) {
          if (selectedByBranch) {
            transitions.push({
              stepId: step.id,
              status: 'blocked',
              reason: 'dependency_skipped',
            });
          } else {
            transitions.push({
              stepId: step.id,
              status: 'skipped',
              reason: 'dependency_skipped',
            });
          }
          transitioned.add(step.id);
          changed = true;
          continue;
        }
      }

      transitions.push({ stepId: step.id, status: 'ready' });
      transitioned.add(step.id);
      changed = true;
    }
    if (!changed) break;
  }

  // Apply transitions to a local view to decide the aggregate outcome.
  const view = new Map<string, DagStepStatus>(steps.map((step) => [step.id, step.status]));
  for (const transition of transitions) view.set(transition.stepId, transition.status);
  const statuses = [...view.values()];
  // Uncertainty always wins: a workflow never reports success while an effect
  // may have happened without a verifiable result.
  if (statuses.some((status) => status === 'uncertain')) {
    return { transitions, outcome: 'blocked', stopReason: 'effect_uncertain' };
  }
  const finishSucceeded = steps.find(
    (step) => step.type === 'finish' && view.get(step.id) === 'succeeded',
  );
  if (finishSucceeded) {
    return {
      transitions,
      outcome: 'succeeded',
      finishStepId: finishSucceeded.id,
    };
  }
  if (statuses.some((status) => status === 'failed' || status === 'blocked' || status === 'cancelled')) {
    return { transitions, outcome: 'failed', stopReason: 'step_unsuccessful' };
  }
  if (statuses.some((status) => status === 'ready' || status === 'running' || status === 'waiting')) {
    return { transitions, outcome: 'running' };
  }
  if (statuses.some((status) => status === 'pending')) {
    return { transitions, outcome: 'blocked', stopReason: 'dag_deadlock' };
  }
  return { transitions, outcome: 'blocked', stopReason: 'no_selected_finish' };
}
