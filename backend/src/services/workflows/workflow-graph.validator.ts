import { createHash } from 'node:crypto';

/**
 * Phase 2.8D.1C — declarative workflow graph validation.
 *
 * This module validates a graph SHAPE. It never executes a step, never resolves
 * a handler and never evaluates an expression. A valid graph is a configuration
 * artifact, not a runnable workflow: execution is Phase 2.8D.2+.
 *
 * There is no `eval`, no `Function`, no dynamic import, no shell, no SQL
 * generation and no free-form expression language. Every operator is a closed
 * key and unknown properties are rejected.
 */

export const WORKFLOW_STEP_TYPES = [
  'validate_input',
  'transform_data',
  'condition',
  'ai_execution',
  'domain_tool',
  'wait_for_event',
  'finish',
] as const;

export type WorkflowStepType = (typeof WORKFLOW_STEP_TYPES)[number];

/** Recognized by the physical model but explicitly blocked in the MVP. */
export const BLOCKED_STEP_TYPES = ['external_tool'] as const;

export const WORKFLOW_GRAPH_LIMITS = {
  maxSteps: 50,
  maxDependenciesPerStep: 20,
  maxEdges: 100,
  maxDepth: 25,
  maxJsonBytes: 64 * 1024,
  maxExpressionDepth: 8,
  maxExpressionNodes: 32,
  maxTransformOperations: 25,
  maxAiExecutionSteps: 1,
  maxStringLength: 512,
  maxSchemaProperties: 50,
} as const;

export interface WorkflowStep {
  id: string;
  type: WorkflowStepType;
  dependsOn: string[];
  config: Record<string, unknown>;
}

export interface WorkflowGraph {
  start: string;
  steps: WorkflowStep[];
}

export interface WorkflowReferences {
  agentIds: string[];
  topicIds: string[];
  promptIds: string[];
  toolIds: string[];
}

export type GraphValidationResult =
  | { ok: true; graph: WorkflowGraph; references: WorkflowReferences }
  | { ok: false; issues: string[] };

const STEP_ID_RE = /^[a-z][a-z0-9_]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PATH_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+){0,7}$/;
const EVENT_TYPE_RE = /^[a-z][a-z0-9_.]{0,63}$/;
const SECRET_KEY_RE = /(password|passwd|secret|token|api[_-]?key|credential|authorization|cookie)/i;
const SECRET_VALUE_RE = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}|\bsk-[A-Za-z0-9]{8,}/i;

const OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'and', 'or', 'not', 'exists', 'isEmpty'] as const;
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;

/**
 * Keys that can change an object's prototype when a JSON document is merged or
 * assigned carelessly. They are never a legitimate workflow identifier or
 * schema property name, so the validator rejects them explicitly instead of
 * relying on every future consumer to sanitise the document.
 */
const RESERVED_KEYS = ['__proto__', 'constructor', 'prototype'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownKeys(record: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(record).filter((key) => !allowed.includes(key));
}

function jsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function workflowDigest(input: {
  graph: unknown;
  inputSchema: unknown;
  outputSchema: unknown;
  references: unknown;
}): string {
  return createHash('sha256').update(canonical(input)).digest('hex');
}

function validatePath(value: unknown, field: string, issues: string[]): void {
  if (typeof value !== 'string' || !PATH_RE.test(value)) {
    issues.push(`${field} must be a dotted path without wildcards`);
  }
}

/** Closed expression grammar. No code, no regex, no function calls. */
function validateExpression(value: unknown, depth: number, counter: { nodes: number }, field: string, issues: string[]): void {
  if (depth > WORKFLOW_GRAPH_LIMITS.maxExpressionDepth) {
    issues.push(`${field} exceeds the maximum expression depth`);
    return;
  }
  counter.nodes += 1;
  if (counter.nodes > WORKFLOW_GRAPH_LIMITS.maxExpressionNodes) {
    issues.push(`${field} exceeds the maximum expression size`);
    return;
  }
  if (!isRecord(value)) {
    issues.push(`${field} must be a closed expression object`);
    return;
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || !OPERATORS.includes(keys[0] as (typeof OPERATORS)[number])) {
    issues.push(`${field} must use exactly one supported operator`);
    return;
  }
  const operator = keys[0] as (typeof OPERATORS)[number];
  const argument = value[operator];

  if (operator === 'not') {
    validateExpression(argument, depth + 1, counter, `${field}.not`, issues);
    return;
  }
  if (operator === 'and' || operator === 'or') {
    if (!Array.isArray(argument) || argument.length < 2 || argument.length > 8) {
      issues.push(`${field}.${operator} must be an array of 2 to 8 expressions`);
      return;
    }
    argument.forEach((entry, index) =>
      validateExpression(entry, depth + 1, counter, `${field}.${operator}[${index}]`, issues),
    );
    return;
  }
  if (operator === 'exists' || operator === 'isEmpty') {
    if (!isRecord(argument)) {
      issues.push(`${field}.${operator} requires an operand object`);
      return;
    }
    const operandKeys = unknownKeys(argument, ['path', 'literal']);
    if (operandKeys.length > 0) issues.push(`${field}.${operator} has unknown operand keys`);
    if ('path' in argument) validatePath(argument.path, `${field}.${operator}.path`, issues);
    return;
  }
  // Comparison: [operand, operand]
  if (!Array.isArray(argument) || argument.length !== 2) {
    issues.push(`${field}.${operator} must compare exactly two operands`);
    return;
  }
  argument.forEach((operand, index) => {
    if (!isRecord(operand)) {
      issues.push(`${field}.${operator}[${index}] must be an operand object`);
      return;
    }
    const keys = unknownKeys(operand, ['path', 'literal']);
    if (keys.length > 0) issues.push(`${field}.${operator}[${index}] has unknown operand keys`);
    if ('path' in operand) validatePath(operand.path, `${field}.${operator}[${index}].path`, issues);
    if ('literal' in operand) {
      const literal = operand.literal;
      const primitive =
        literal === null ||
        typeof literal === 'boolean' ||
        (typeof literal === 'number' && Number.isFinite(literal)) ||
        (typeof literal === 'string' && literal.length <= WORKFLOW_GRAPH_LIMITS.maxStringLength);
      if (!primitive) {
        issues.push(`${field}.${operator}[${index}].literal must be a bounded primitive`);
      }
    }
    if (!('path' in operand) && !('literal' in operand)) {
      issues.push(`${field}.${operator}[${index}] requires path or literal`);
    }
  });
}

/** Validates a bounded, declarative JSON-schema subset. */
export function validateSchemaObject(value: unknown, field: string, issues: string[]): void {
  if (!isRecord(value)) {
    issues.push(`${field} must be an object schema`);
    return;
  }
  const keys = unknownKeys(value, ['type', 'properties', 'required', 'additionalProperties']);
  if (keys.length > 0) issues.push(`${field} has unsupported schema keys: ${keys.join(', ')}`);
  if (value.type !== 'object') issues.push(`${field}.type must be "object"`);
  if (value.additionalProperties !== undefined && value.additionalProperties !== false) {
    issues.push(`${field}.additionalProperties must be false when present`);
  }
  if (!isRecord(value.properties)) {
    issues.push(`${field}.properties must be an object`);
    return;
  }
  const names = Object.keys(value.properties);
  if (names.length > WORKFLOW_GRAPH_LIMITS.maxSchemaProperties) {
    issues.push(`${field}.properties exceeds the maximum property count`);
  }
  for (const name of names) {
    if ((RESERVED_KEYS as readonly string[]).includes(name)) {
      issues.push(`${field}.properties.${name} uses a reserved key`);
      continue;
    }
    const property = value.properties[name];
    if (!isRecord(property)) {
      issues.push(`${field}.properties.${name} must be an object`);
      continue;
    }
    const propertyKeys = unknownKeys(property, ['type', 'format', 'maxLength', 'enum', 'items']);
    if (propertyKeys.length > 0) {
      issues.push(`${field}.properties.${name} has unsupported keys: ${propertyKeys.join(', ')}`);
    }
    if (!PRIMITIVE_TYPES.includes(property.type as (typeof PRIMITIVE_TYPES)[number])) {
      issues.push(`${field}.properties.${name}.type is not a supported primitive`);
    }
    if (property.format !== undefined && (typeof property.format !== 'string' || property.format.length > 40)) {
      issues.push(`${field}.properties.${name}.format must be a short string`);
    }
    if (property.maxLength !== undefined) {
      if (typeof property.maxLength !== 'number' || property.maxLength < 1 || property.maxLength > 4096) {
        issues.push(`${field}.properties.${name}.maxLength is out of range`);
      }
    }
    if (property.enum !== undefined) {
      if (!Array.isArray(property.enum) || property.enum.length === 0 || property.enum.length > 20) {
        issues.push(`${field}.properties.${name}.enum must be a bounded array`);
      }
    }
    if (property.items !== undefined) {
      if (property.type !== 'array' || !isRecord(property.items)) {
        issues.push(`${field}.properties.${name}.items requires an array type`);
      } else {
        const itemKeys = unknownKeys(property.items, ['type']);
        if (itemKeys.length > 0 || !PRIMITIVE_TYPES.includes(property.items.type as (typeof PRIMITIVE_TYPES)[number])) {
          issues.push(`${field}.properties.${name}.items must be a primitive type`);
        }
      }
    }
  }
  if (value.required !== undefined) {
    if (!Array.isArray(value.required) || value.required.some((entry) => typeof entry !== 'string')) {
      issues.push(`${field}.required must be an array of strings`);
    } else if (value.required.some((entry) => !names.includes(entry as string))) {
      issues.push(`${field}.required references an unknown property`);
    }
  }
}

function rejectSecrets(value: unknown, field: string, issues: string[], depth = 0): void {
  if (depth > 12) return;
  if (typeof value === 'string') {
    if (SECRET_VALUE_RE.test(value)) issues.push(`${field} looks like a credential`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectSecrets(entry, `${field}[${index}]`, issues, depth + 1));
    return;
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(key)) issues.push(`${field}.${key} is a secret-bearing key`);
      rejectSecrets(entry, `${field}.${key}`, issues, depth + 1);
    }
  }
}

function validateConfig(
  type: WorkflowStepType,
  config: Record<string, unknown>,
  field: string,
  issues: string[],
): void {
  const closed = (allowed: readonly string[]): boolean => {
    const extra = unknownKeys(config, allowed);
    if (extra.length > 0) issues.push(`${field} has unsupported keys: ${extra.join(', ')}`);
    return extra.length === 0;
  };

  switch (type) {
    case 'validate_input':
      if (!closed(['schema'])) return;
      validateSchemaObject(config.schema, `${field}.schema`, issues);
      return;
    case 'transform_data': {
      if (!closed(['operations'])) return;
      if (!Array.isArray(config.operations) || config.operations.length === 0) {
        issues.push(`${field}.operations must be a non-empty array`);
        return;
      }
      if (config.operations.length > WORKFLOW_GRAPH_LIMITS.maxTransformOperations) {
        issues.push(`${field}.operations exceeds the maximum operation count`);
      }
      config.operations.forEach((operation, index) => {
        const opField = `${field}.operations[${index}]`;
        if (!isRecord(operation)) {
          issues.push(`${opField} must be an object`);
          return;
        }
        const extra = unknownKeys(operation, ['op', 'target', 'value', 'from']);
        if (extra.length > 0) issues.push(`${opField} has unsupported keys: ${extra.join(', ')}`);
        if (!['set', 'copy', 'default'].includes(operation.op as string)) {
          issues.push(`${opField}.op is not a supported operation`);
        }
        validatePath(operation.target, `${opField}.target`, issues);
        if (operation.op === 'copy') validatePath(operation.from, `${opField}.from`, issues);
        if (operation.op === 'set' && !('value' in operation)) {
          issues.push(`${opField} set requires a value`);
        }
      });
      return;
    }
    case 'condition':
      if (!closed(['when', 'onTrue', 'onFalse'])) return;
      validateExpression(config.when, 0, { nodes: 0 }, `${field}.when`, issues);
      for (const branch of ['onTrue', 'onFalse'] as const) {
        if (typeof config[branch] !== 'string' || !STEP_ID_RE.test(config[branch] as string)) {
          issues.push(`${field}.${branch} must be a step id`);
        }
      }
      return;
    case 'ai_execution':
      if (!closed(['agentId', 'topicId', 'promptId', 'inputPath'])) return;
      for (const key of ['agentId', 'topicId', 'promptId'] as const) {
        if (typeof config[key] !== 'string' || !UUID_RE.test(config[key] as string)) {
          issues.push(`${field}.${key} must be a UUID reference`);
        }
      }
      if (config.inputPath !== undefined) validatePath(config.inputPath, `${field}.inputPath`, issues);
      return;
    case 'domain_tool':
      if (!closed(['toolId', 'inputPath'])) return;
      if (typeof config.toolId !== 'string' || !UUID_RE.test(config.toolId)) {
        issues.push(`${field}.toolId must be a UUID reference`);
      }
      if (config.inputPath !== undefined) validatePath(config.inputPath, `${field}.inputPath`, issues);
      return;
    case 'wait_for_event':
      // Declarative only: an event name, a bounded schema and a bounded
      // timeout. A definition never chooses credentials, scopes, a tenant or a
      // free correlation expression.
      if (!closed(['eventType', 'timeoutSeconds', 'inputSchema'])) return;
      if (typeof config.eventType !== 'string' || !EVENT_TYPE_RE.test(config.eventType)) {
        issues.push(`${field}.eventType must be a closed event identifier`);
      }
      if (
        typeof config.timeoutSeconds !== 'number' ||
        !Number.isInteger(config.timeoutSeconds) ||
        config.timeoutSeconds < 1 ||
        config.timeoutSeconds > 86_400
      ) {
        issues.push(`${field}.timeoutSeconds must be between 1 and 86400`);
      }
      if (config.inputSchema !== undefined) {
        validateSchemaObject(config.inputSchema, `${field}.inputSchema`, issues);
      }
      return;
    case 'finish':
      if (!closed(['outputPath'])) return;
      if (config.outputPath !== undefined) validatePath(config.outputPath, `${field}.outputPath`, issues);
      return;
    default:
      issues.push(`${field} uses an unsupported step type`);
  }
}

function treatBlockedType(type: unknown, field: string, issues: string[]): boolean {
  if (typeof type === 'string' && (BLOCKED_STEP_TYPES as readonly string[]).includes(type)) {
    issues.push(`${field}.type "${type}" is blocked: external tools are not available`);
    return true;
  }
  return false;
}

function collectReferences(steps: WorkflowStep[]): WorkflowReferences {
  const refs = {
    agentIds: new Set<string>(),
    topicIds: new Set<string>(),
    promptIds: new Set<string>(),
    toolIds: new Set<string>(),
  };
  for (const step of steps) {
    if (step.type === 'ai_execution') {
      refs.agentIds.add(step.config.agentId as string);
      refs.topicIds.add(step.config.topicId as string);
      refs.promptIds.add(step.config.promptId as string);
    }
    if (step.type === 'domain_tool') refs.toolIds.add(step.config.toolId as string);
  }
  return {
    agentIds: [...refs.agentIds].sort(),
    topicIds: [...refs.topicIds].sort(),
    promptIds: [...refs.promptIds].sort(),
    toolIds: [...refs.toolIds].sort(),
  };
}

export function validateWorkflowGraph(input: unknown): GraphValidationResult {
  const issues: string[] = [];
  if (!isRecord(input)) return { ok: false, issues: ['graph must be an object'] };
  const extra = unknownKeys(input, ['start', 'steps']);
  if (extra.length > 0) issues.push(`graph has unsupported keys: ${extra.join(', ')}`);
  if (jsonBytes(input) > WORKFLOW_GRAPH_LIMITS.maxJsonBytes) {
    return { ok: false, issues: ['graph exceeds the maximum serialized size'] };
  }
  if (typeof input.start !== 'string' || !STEP_ID_RE.test(input.start)) {
    issues.push('graph.start must be a step id');
  }
  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    return { ok: false, issues: [...issues, 'graph.steps must be a non-empty array'] };
  }
  if (input.steps.length > WORKFLOW_GRAPH_LIMITS.maxSteps) {
    issues.push('graph.steps exceeds the maximum step count');
  }

  const steps: WorkflowStep[] = [];
  const byId = new Map<string, WorkflowStep>();
  let aiExecutionSteps = 0;

  input.steps.forEach((raw, index) => {
    const field = `graph.steps[${index}]`;
    if (!isRecord(raw)) {
      issues.push(`${field} must be an object`);
      return;
    }
    const extraKeys = unknownKeys(raw, ['id', 'type', 'dependsOn', 'config']);
    if (extraKeys.length > 0) issues.push(`${field} has unsupported keys: ${extraKeys.join(', ')}`);
    if (typeof raw.id !== 'string' || !STEP_ID_RE.test(raw.id)) {
      issues.push(`${field}.id is invalid`);
      return;
    }
    if (byId.has(raw.id)) {
      issues.push(`${field}.id "${raw.id}" is duplicated`);
      return;
    }
    if (treatBlockedType(raw.type, field, issues)) return;
    if (!WORKFLOW_STEP_TYPES.includes(raw.type as WorkflowStepType)) {
      issues.push(`${field}.type is not a supported step type`);
      return;
    }
    const type = raw.type as WorkflowStepType;
    if (type === 'ai_execution') aiExecutionSteps += 1;

    const dependsOn = raw.dependsOn === undefined ? [] : raw.dependsOn;
    if (!Array.isArray(dependsOn) || dependsOn.some((entry) => typeof entry !== 'string')) {
      issues.push(`${field}.dependsOn must be an array of step ids`);
      return;
    }
    if (dependsOn.length > WORKFLOW_GRAPH_LIMITS.maxDependenciesPerStep) {
      issues.push(`${field}.dependsOn exceeds the maximum dependency count`);
    }
    if (new Set(dependsOn).size !== dependsOn.length) {
      issues.push(`${field}.dependsOn contains duplicates`);
    }
    if (dependsOn.includes(raw.id)) issues.push(`${field}.dependsOn cannot reference itself`);

    const config = raw.config === undefined ? {} : raw.config;
    if (!isRecord(config)) {
      issues.push(`${field}.config must be an object`);
      return;
    }
    validateConfig(type, config, `${field}.config`, issues);
    rejectSecrets(config, `${field}.config`, issues);

    const step: WorkflowStep = {
      id: raw.id,
      type,
      dependsOn: dependsOn as string[],
      config,
    };
    steps.push(step);
    byId.set(step.id, step);
  });

  if (issues.length > 0) return { ok: false, issues };

  if (aiExecutionSteps > WORKFLOW_GRAPH_LIMITS.maxAiExecutionSteps) {
    issues.push('the MVP allows at most one ai_execution step per workflow');
  }

  // Dependencies must exist and be acyclic.
  const children = new Map<string, string[]>();
  for (const step of steps) children.set(step.id, []);
  let edges = 0;
  for (const step of steps) {
    for (const dependency of step.dependsOn) {
      if (!byId.has(dependency)) {
        issues.push(`step "${step.id}" depends on unknown step "${dependency}"`);
        continue;
      }
      children.get(dependency)!.push(step.id);
      edges += 1;
    }
    if (step.type === 'condition') {
      for (const branch of ['onTrue', 'onFalse'] as const) {
        const target = step.config[branch] as string;
        if (!byId.has(target)) {
          issues.push(`step "${step.id}" branches to unknown step "${target}"`);
          continue;
        }
        if (target === step.id) issues.push(`step "${step.id}" cannot branch to itself`);
        children.get(step.id)!.push(target);
        edges += 1;
      }
    }
  }
  if (edges > WORKFLOW_GRAPH_LIMITS.maxEdges) issues.push('graph exceeds the maximum edge count');

  const start = typeof input.start === 'string' ? byId.get(input.start) : undefined;
  if (!start) {
    issues.push('graph.start must reference an existing step');
    return { ok: false, issues };
  }
  if (start.dependsOn.length > 0) issues.push('graph.start cannot declare dependencies');
  if (start.type !== 'validate_input') {
    issues.push('graph.start must be a validate_input step');
  }

  // Cycle detection (DFS colouring over forward edges).
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (id: string): boolean => {
    const current = state.get(id) ?? 0;
    if (current === 1) return false;
    if (current === 2) return true;
    state.set(id, 1);
    for (const child of children.get(id) ?? []) {
      if (!visit(child)) return false;
    }
    state.set(id, 2);
    return true;
  };
  if (!visit(start.id)) issues.push('graph contains a cycle');

  // Reachability from start over forward edges.
  const reachable = new Set<string>();
  const queue = [start.id];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    for (const child of children.get(id) ?? []) queue.push(child);
  }
  for (const step of steps) {
    if (!reachable.has(step.id)) issues.push(`step "${step.id}" is unreachable from start`);
  }

  // Terminals: every sink must be finish/wait_for_event and at least one finish.
  let finishes = 0;
  for (const step of steps) {
    const outgoing = children.get(step.id) ?? [];
    if (outgoing.length === 0) {
      if (step.type !== 'finish' && step.type !== 'wait_for_event') {
        issues.push(`terminal step "${step.id}" must be finish or wait_for_event`);
      }
      if (step.type === 'finish') finishes += 1;
    }
    if (step.type === 'finish' && outgoing.length > 0) {
      issues.push(`finish step "${step.id}" cannot have outgoing edges`);
    }
  }
  if (finishes === 0) issues.push('graph must contain at least one reachable finish step');

  // Depth: longest path from start.
  const depth = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const parents = steps.filter((step) => step.dependsOn.includes(id) || branchesTo(step, id));
    const value = parents.length === 0 ? 0 : 1 + Math.max(...parents.map((p) => depthOf(p.id, seen)));
    depth.set(id, value);
    return value;
  };
  const maxDepth = Math.max(...steps.map((step) => depthOf(step.id, new Set())));
  if (maxDepth > WORKFLOW_GRAPH_LIMITS.maxDepth) {
    issues.push('graph exceeds the maximum depth');
  }

  if (issues.length > 0) return { ok: false, issues };

  return {
    ok: true,
    graph: { start: start.id, steps },
    references: collectReferences(steps),
  };
}

function branchesTo(step: WorkflowStep, target: string): boolean {
  return step.type === 'condition' && (step.config.onTrue === target || step.config.onFalse === target);
}

/**
 * The declared workflow input schema must match the entry step's schema. This is
 * the only schema compatibility the configuration contract can prove without
 * executing a step.
 */
export function declaredInputMatchesStart(graph: WorkflowGraph, inputSchema: unknown): boolean {
  const start = graph.steps.find((step) => step.id === graph.start);
  if (!start || start.type !== 'validate_input') return false;
  return canonical(start.config.schema) === canonical(inputSchema);
}
