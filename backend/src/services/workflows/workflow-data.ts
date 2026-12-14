import { createHash } from 'node:crypto';

/**
 * Phase 2.8D.2E - bounded, deterministic data helpers for the step runtime.
 *
 * Nothing here executes code: paths are dotted identifiers, values are cloned
 * JSON, and the only external effect is a SHA-256 digest. Prototype-polluting
 * segments are rejected before a write, never sanitised silently.
 */

export const WORKFLOW_RUNTIME_LIMITS = {
  /** Execution input accepted at admission (matches the configuration document limit). */
  maxInputBytes: 64 * 1024,
  /** One step output persisted in a checkpoint. */
  maxStepOutputBytes: 32 * 1024,
  /** Sum of every persisted step output of one execution. */
  maxCumulativeOutputBytes: 256 * 1024,
  /** Authorized final result exposed to the tenant. */
  maxResultBytes: 64 * 1024,
  /** Dotted path depth (same bound as the configuration validator). */
  maxPathDepth: 8,
  minLeaseSeconds: 5,
  maxLeaseSeconds: 300,
  defaultLeaseSeconds: 60,
  defaultMaxStepAttempts: 5,
  maxStepAttempts: 20,
  /** Default wall-clock budget of an execution when the caller sets no deadline. */
  defaultExecutionSeconds: 15 * 60,
  maxExecutionSeconds: 60 * 60,
  /** Backpressure: admitted but unfinished executions per tenant. */
  maxOpenExecutionsPerTenant: 25,
  /** Backpressure: concurrently running steps per tenant. */
  maxRunningStepsPerTenant: 5,
  /** Bounded status documents. */
  maxStepsPerExecution: 50,
} as const;

/** Widenable view of the limits for explicit configuration overrides. */
export type WorkflowRuntimeLimits = {
  [K in keyof typeof WORKFLOW_RUNTIME_LIMITS]: number;
};

/** Sentinel returned by {@link readPath} when a path does not exist. */
export const MISSING: unique symbol = Symbol('workflow.missing');
export type Missing = typeof MISSING;

const RESERVED_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const PATH_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+){0,7}$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates and splits a dotted path. Throws on reserved or malformed segments. */
export function parseSafePath(path: string): string[] {
  if (typeof path !== 'string' || !PATH_RE.test(path)) {
    throw new Error('WORKFLOW_PATH_INVALID');
  }
  const segments = path.split('.');
  if (segments.length > WORKFLOW_RUNTIME_LIMITS.maxPathDepth) {
    throw new Error('WORKFLOW_PATH_TOO_DEEP');
  }
  for (const segment of segments) {
    if (RESERVED_SEGMENTS.has(segment)) throw new Error('WORKFLOW_PATH_RESERVED');
  }
  return segments;
}

export function deepClone<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Reads a dotted path. Arrays are addressed by numeric index segments. */
export function readPath(document: unknown, path: string): unknown {
  const segments = parseSafePath(path);
  let current: unknown = document;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      if (!/^(0|[1-9][0-9]{0,3})$/.test(segment)) return MISSING;
      const index = Number(segment);
      if (index >= current.length) return MISSING;
      current = current[index];
      continue;
    }
    if (!isRecord(current)) return MISSING;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return MISSING;
    current = current[segment];
  }
  return current;
}

export type WriteMode = 'set' | 'default';

/**
 * Writes a dotted path on a cloned document. Intermediate objects are created
 * as plain objects; a reserved segment can never reach this function because
 * {@link parseSafePath} rejects it first. `default` never overwrites.
 */
export function writePath(
  document: Record<string, unknown>,
  path: string,
  value: unknown,
  mode: WriteMode,
): void {
  const segments = parseSafePath(path);
  let current: Record<string, unknown> = document;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]!;
    const next = current[segment];
    if (isRecord(next)) {
      current = next;
      continue;
    }
    if (next !== undefined && mode === 'default') return;
    const created: Record<string, unknown> = {};
    current[segment] = created;
    current = created;
  }
  const last = segments[segments.length - 1]!;
  if (mode === 'default' && Object.prototype.hasOwnProperty.call(current, last)) return;
  current[last] = deepClone(value);
}

/** Deterministic JSON with sorted object keys. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function sha256(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function jsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * Rejects documents that carry prototype-polluting keys at any depth. Used for
 * persisted input/output so a later merge can never inherit an attacker key.
 */
export function assertNoReservedKeys(value: unknown, depth = 0): void {
  if (depth > 12) throw new Error('WORKFLOW_DOCUMENT_TOO_DEEP');
  if (Array.isArray(value)) {
    for (const entry of value) assertNoReservedKeys(entry, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (RESERVED_SEGMENTS.has(key)) throw new Error('WORKFLOW_DOCUMENT_RESERVED_KEY');
    assertNoReservedKeys(entry, depth + 1);
  }
}
