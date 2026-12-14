import {
  MISSING,
  deepClone,
  isRecord,
  jsonBytes,
  readPath,
  writePath,
} from './workflow-data';

/**
 * Phase 2.8D.2E - deterministic step executors.
 *
 * The only executable step types in this checkpoint are `validate_input`,
 * `transform_data`, `condition` and `finish`. `ai_execution`, `domain_tool`,
 * `wait_for_event` and `external_tool` are rejected at admission and can never
 * reach this module through a worker payload.
 *
 * No `eval`, no `Function`, no dynamic import, no filesystem, no network and no
 * environment access exists here. Every operator is a closed key.
 */

/** Pure deterministic executors: no database, no network, no authority. */
export const EXECUTABLE_STEP_TYPES = [
  'validate_input',
  'transform_data',
  'condition',
  'finish',
] as const;

/** Steps that require an injected effect runtime (Phase 2.8D.3). */
export const EFFECTFUL_STEP_TYPES = ['ai_execution', 'domain_tool'] as const;

/** Steps that suspend the execution on a durable external wait (Phase 2.8D.4). */
export const WAIT_STEP_TYPES = ['wait_for_event'] as const;

export type ExecutableStepType =
  | (typeof EXECUTABLE_STEP_TYPES)[number]
  | (typeof EFFECTFUL_STEP_TYPES)[number]
  | (typeof WAIT_STEP_TYPES)[number];

export type DeterministicStepType = (typeof EXECUTABLE_STEP_TYPES)[number];
export type EffectfulStepType = (typeof EFFECTFUL_STEP_TYPES)[number];
export type WaitStepType = (typeof WAIT_STEP_TYPES)[number];

export const BLOCKED_RUNTIME_STEP_TYPES = ['external_tool'] as const;

export function isExecutableStepType(value: unknown): value is ExecutableStepType {
  return (
    typeof value === 'string' &&
    (EXECUTABLE_STEP_TYPES as readonly string[]).includes(value)
  );
}

/** A step type the runner can dispatch: deterministic, effectful or wait. */
export function isRunnableStepType(value: unknown): value is ExecutableStepType {
  return (
    typeof value === 'string' &&
    ((EXECUTABLE_STEP_TYPES as readonly string[]).includes(value) ||
      (EFFECTFUL_STEP_TYPES as readonly string[]).includes(value) ||
      (WAIT_STEP_TYPES as readonly string[]).includes(value))
  );
}

export function isEffectfulStepType(value: unknown): value is EffectfulStepType {
  return (
    typeof value === 'string' &&
    (EFFECTFUL_STEP_TYPES as readonly string[]).includes(value)
  );
}

export function isWaitStepType(value: unknown): value is WaitStepType {
  return typeof value === 'string' && (WAIT_STEP_TYPES as readonly string[]).includes(value);
}

export interface RuntimeStep {
  id: string;
  type: ExecutableStepType;
  dependsOn: string[];
  config: Record<string, unknown>;
}

export interface EffectStepInput {
  claim: import('./workflow-execution.contract').ClaimedStep;
  execution: import('@prisma/client').WorkflowExecution;
  graphStep: import('./workflow-graph.validator').WorkflowStep;
  runtimeInput: StepRuntimeInput;
}

export type EffectStepOutcome =
  | { kind: 'succeeded'; output: unknown }
  | { kind: 'failed'; code: string; message: string; retryable?: boolean }
  | { kind: 'deferred'; reason: string }
  | { kind: 'uncertain'; code: string; message: string; receiptId?: string }
  | { kind: 'incompatible'; code: string; message: string };

/**
 * Injected boundary for `ai_execution` and `domain_tool`. The runner never
 * constructs AI authority or domain adapters itself: without a runtime those
 * step types stay blocked, exactly as in 2.8D.2.
 */
export interface EffectfulStepRuntime {
  execute(input: EffectStepInput): Promise<EffectStepOutcome>;
}

export interface StepRuntimeInput {
  /** Validated execution input, fixed at admission. */
  executionInput: Record<string, unknown>;
  /** Confirmed outputs of the steps this step may read. */
  stepOutputs: Record<string, unknown>;
  dependsOn: string[];
  /** Published output schema, required by `finish`. */
  outputSchema?: unknown;
}

/** The bounded document a step sees: `{ input, steps }`. */
export interface StepDocument {
  input: Record<string, unknown>;
  steps: Record<string, unknown>;
}

export interface BranchDecision {
  branch: 'onTrue' | 'onFalse';
  selectedStepId: string;
  result: boolean;
}

export type StepOutcome =
  | { kind: 'succeeded'; output: unknown; decision?: BranchDecision }
  | { kind: 'finish'; output: unknown; result: unknown }
  | { kind: 'failed'; code: string; message: string };

export function buildStepDocument(input: StepRuntimeInput): StepDocument {
  const steps: Record<string, unknown> = {};
  for (const dependency of input.dependsOn) {
    if (Object.prototype.hasOwnProperty.call(input.stepOutputs, dependency)) {
      steps[dependency] = deepClone(input.stepOutputs[dependency]);
    }
  }
  return { input: deepClone(input.executionInput), steps };
}

// ── Bounded JSON-schema subset ───────────────────────────────────────────────

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function matchesType(value: unknown, expected: unknown): boolean {
  const actual = typeOf(value);
  if (expected === 'number') return actual === 'number' || actual === 'integer';
  if (expected === 'integer') return actual === 'integer';
  if (expected === 'array') return actual === 'array';
  return actual === expected;
}

/**
 * Validates a value against the declarative subset accepted by 2.8D.1.
 * `additionalProperties` is strict unless explicitly true: the runtime never
 * widens a published schema.
 */
export function validateAgainstSchema(
  value: unknown,
  schema: unknown,
  path = '$',
): string[] {
  const issues: string[] = [];
  if (!isRecord(schema)) return [`${path} has no schema`];
  if (schema.type !== undefined && !matchesType(value, schema.type)) {
    issues.push(`${path} must be ${JSON.stringify(schema.type)}`);
    return issues;
  }
  const properties = isRecord(schema.properties) ? schema.properties : undefined;
  if (properties) {
    if (!isRecord(value)) {
      issues.push(`${path} must be an object`);
      return issues;
    }
    const allowed = new Set(Object.keys(properties));
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const name of required) {
      if (!Object.prototype.hasOwnProperty.call(value, name as string)) {
        issues.push(`${path}.${String(name)} is required`);
      }
    }
    if (schema.additionalProperties !== true) {
      for (const key of Object.keys(value)) {
        if (!allowed.has(key)) issues.push(`${path}.${key} is not allowed`);
      }
    }
    for (const [name, propertySchema] of Object.entries(properties)) {
      if (!Object.prototype.hasOwnProperty.call(value, name)) continue;
      issues.push(...validateAgainstSchema(value[name], propertySchema, `${path}.${name}`));
    }
  }
  if (Array.isArray(value)) {
    const items = schema.items;
    if (items !== undefined) {
      if (value.length > 1000) issues.push(`${path} exceeds the maximum array length`);
      value.slice(0, 1000).forEach((entry, index) => {
        issues.push(...validateAgainstSchema(entry, items, `${path}[${index}]`));
      });
    }
  }
  if (typeof value === 'string' && typeof schema.maxLength === 'number') {
    if (value.length > schema.maxLength) issues.push(`${path} exceeds maxLength`);
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    if (!schema.enum.some((entry) => JSON.stringify(entry) === JSON.stringify(value))) {
      issues.push(`${path} is not an allowed value`);
    }
  }
  return issues;
}

// ── Closed expression grammar ───────────────────────────────────────────────

const OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'and', 'or', 'not', 'exists', 'isEmpty'] as const;
const MAX_EXPRESSION_DEPTH = 8;
const MAX_EXPRESSION_NODES = 32;

class ExpressionError extends Error {}

function resolveOperand(operand: unknown, document: StepDocument): unknown {
  if (!isRecord(operand)) throw new ExpressionError('operand must be an object');
  if ('path' in operand) {
    if (typeof operand.path !== 'string') throw new ExpressionError('path must be a string');
    return readPath(document, operand.path);
  }
  if ('literal' in operand) return operand.literal;
  throw new ExpressionError('operand requires path or literal');
}

function compare(
  operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte',
  left: unknown,
  right: unknown,
): boolean {
  // A missing operand is never equal, never greater and never less. `exists`
  // and `isEmpty` are the explicit way to branch on absence.
  if (left === MISSING || right === MISSING) return false;
  const leftType = typeOf(left);
  const rightType = typeOf(right);
  const numeric =
    (leftType === 'number' || leftType === 'integer') &&
    (rightType === 'number' || rightType === 'integer');
  const comparable = numeric || (leftType === rightType && (leftType === 'string' || leftType === 'boolean' || leftType === 'null'));
  if (!comparable) throw new ExpressionError('operands have incompatible types');

  switch (operator) {
    case 'eq':
      return JSON.stringify(left) === JSON.stringify(right);
    case 'neq':
      return JSON.stringify(left) !== JSON.stringify(right);
    case 'gt':
      if (!numeric && leftType !== 'string') throw new ExpressionError('gt requires numbers or strings');
      return (left as number | string) > (right as number | string);
    case 'gte':
      if (!numeric && leftType !== 'string') throw new ExpressionError('gte requires numbers or strings');
      return (left as number | string) >= (right as number | string);
    case 'lt':
      if (!numeric && leftType !== 'string') throw new ExpressionError('lt requires numbers or strings');
      return (left as number | string) < (right as number | string);
    case 'lte':
      if (!numeric && leftType !== 'string') throw new ExpressionError('lte requires numbers or strings');
      return (left as number | string) <= (right as number | string);
    default:
      return false;
  }
}

function isEmptyValue(value: unknown): boolean {
  if (value === MISSING || value === null || value === undefined) return true;
  if (typeof value === 'string') return value.length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (isRecord(value)) return Object.keys(value).length === 0;
  return false;
}

export function evaluateExpression(
  expression: unknown,
  document: StepDocument,
  depth = 0,
  counter: { nodes: number } = { nodes: 0 },
): boolean {
  if (depth > MAX_EXPRESSION_DEPTH) throw new ExpressionError('expression is too deep');
  counter.nodes += 1;
  if (counter.nodes > MAX_EXPRESSION_NODES) throw new ExpressionError('expression is too large');
  if (!isRecord(expression)) throw new ExpressionError('expression must be an object');
  const keys = Object.keys(expression);
  if (keys.length !== 1) throw new ExpressionError('expression must use exactly one operator');
  const operator = keys[0]!;
  if (!(OPERATORS as readonly string[]).includes(operator)) {
    throw new ExpressionError('unsupported operator');
  }
  const argument = expression[operator];

  if (operator === 'not') return !evaluateExpression(argument, document, depth + 1, counter);
  if (operator === 'and') {
    if (!Array.isArray(argument) || argument.length < 2) throw new ExpressionError('and requires 2+ expressions');
    return argument.every((entry) => evaluateExpression(entry, document, depth + 1, counter));
  }
  if (operator === 'or') {
    if (!Array.isArray(argument) || argument.length < 2) throw new ExpressionError('or requires 2+ expressions');
    return argument.some((entry) => evaluateExpression(entry, document, depth + 1, counter));
  }
  if (operator === 'exists') return resolveOperand(argument, document) !== MISSING;
  if (operator === 'isEmpty') return isEmptyValue(resolveOperand(argument, document));

  if (!Array.isArray(argument) || argument.length !== 2) {
    throw new ExpressionError(`${operator} requires two operands`);
  }
  return compare(
    operator as 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte',
    resolveOperand(argument[0], document),
    resolveOperand(argument[1], document),
  );
}

// ── Executors ───────────────────────────────────────────────────────────────

function failed(code: string, message: string): StepOutcome {
  return { kind: 'failed', code, message: message.slice(0, 500) };
}

function boundedOutput(output: unknown): StepOutcome | undefined {
  if (jsonBytes(output) > 32 * 1024) {
    return failed('WORKFLOW_STEP_OUTPUT_TOO_LARGE', 'step output exceeds the runtime limit');
  }
  return undefined;
}

function executeValidateInput(step: RuntimeStep, input: StepRuntimeInput): StepOutcome {
  const schema = step.config.schema;
  const isEntry = step.dependsOn.length === 0;
  const target = isEntry ? input.executionInput : buildStepDocument(input);
  const issues = validateAgainstSchema(target, schema);
  if (issues.length > 0) {
    return failed('WORKFLOW_INPUT_INVALID', issues.slice(0, 10).join('; '));
  }
  return { kind: 'succeeded', output: target };
}

function executeTransform(step: RuntimeStep, input: StepRuntimeInput): StepOutcome {
  const operations = Array.isArray(step.config.operations) ? step.config.operations : [];
  const document = buildStepDocument(input) as unknown as Record<string, unknown>;
  try {
    for (const raw of operations) {
      if (!isRecord(raw)) return failed('WORKFLOW_TRANSFORM_INVALID', 'operation must be an object');
      const target = raw.target;
      if (typeof target !== 'string') {
        return failed('WORKFLOW_TRANSFORM_INVALID', 'operation target is required');
      }
      if (raw.op === 'set') {
        writePath(document, target, raw.value, 'set');
      } else if (raw.op === 'default') {
        writePath(document, target, raw.value, 'default');
      } else if (raw.op === 'copy') {
        if (typeof raw.from !== 'string') {
          return failed('WORKFLOW_TRANSFORM_INVALID', 'copy requires from');
        }
        const source = readPath(document, raw.from);
        // A missing source is a no-op: a later `default` can fill the target.
        if (source !== MISSING) writePath(document, target, source, 'set');
      } else {
        return failed('WORKFLOW_TRANSFORM_INVALID', 'unsupported operation');
      }
    }
  } catch (error) {
    return failed('WORKFLOW_TRANSFORM_INVALID', error instanceof Error ? error.message : 'transform failed');
  }
  const tooLarge = boundedOutput(document);
  if (tooLarge) return tooLarge;
  return { kind: 'succeeded', output: document };
}

function executeCondition(step: RuntimeStep, input: StepRuntimeInput): StepOutcome {
  const document = buildStepDocument(input);
  try {
    const result = evaluateExpression(step.config.when, document);
    const branch = result ? 'onTrue' : 'onFalse';
    const selectedStepId = step.config[branch];
    if (typeof selectedStepId !== 'string') {
      return failed('WORKFLOW_BRANCH_INVALID', 'condition branch is not a step id');
    }
    return {
      kind: 'succeeded',
      output: { result, branch, selectedStepId },
      decision: { branch, selectedStepId, result },
    };
  } catch (error) {
    return failed(
      'WORKFLOW_CONDITION_INVALID',
      error instanceof Error ? error.message : 'condition failed',
    );
  }
}

function executeFinish(step: RuntimeStep, input: StepRuntimeInput): StepOutcome {
  const document = buildStepDocument(input);
  let result: unknown = document;
  if (typeof step.config.outputPath === 'string') {
    const resolved = readPath(document, step.config.outputPath);
    if (resolved === MISSING) {
      return failed('WORKFLOW_OUTPUT_MISSING', 'finish outputPath does not resolve');
    }
    result = resolved;
  }
  if (input.outputSchema !== undefined) {
    const issues = validateAgainstSchema(result, input.outputSchema);
    if (issues.length > 0) {
      return failed('WORKFLOW_OUTPUT_INVALID', issues.slice(0, 10).join('; '));
    }
  }
  const tooLarge = boundedOutput(result);
  if (tooLarge) return tooLarge;
  return { kind: 'finish', output: result, result };
}

/** Executes one deterministic step. Never touches the database or the network. */
export function executeDeterministicStep(
  step: RuntimeStep,
  input: StepRuntimeInput,
): StepOutcome {
  switch (step.type) {
    case 'validate_input':
      return executeValidateInput(step, input);
    case 'transform_data':
      return executeTransform(step, input);
    case 'condition':
      return executeCondition(step, input);
    case 'finish':
      return executeFinish(step, input);
    default:
      return failed('WORKFLOW_STEP_TYPE_BLOCKED', 'step type is not executable');
  }
}
