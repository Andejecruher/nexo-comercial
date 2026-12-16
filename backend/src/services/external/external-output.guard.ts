import type { ExternalOutputSchema } from './external-operation.catalog';

/**
 * Phase 2.8F.3 - untrusted provider output guard.
 *
 * Provider responses are untrusted data. Authority-shaped fields are removed
 * recursively BEFORE schema validation (a provider cannot inject a tenant id,
 * role, endpoint, credential or reservation reference into state), and the
 * remaining document must match the catalogued closed schema exactly: unknown
 * object keys are rejected, never ignored.
 */
export const FORBIDDEN_OUTPUT_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'providerid',
  'operation',
  'credentialreferenceid',
  'credentialversion',
  'budgetreservationid',
  'reservationid',
  'usagereservationid',
  'effectid',
  'effectkind',
  'bindingid',
  'attempttoken',
  'permissions',
  'permission',
  'role',
  'roles',
  'isadmin',
  'issystem',
  'isplatform',
  'authorization',
  'headers',
  'endpoint',
  'externalurl',
  'url',
  'toolid',
  'runid',
  'workflowexecutionid',
  'credential',
  'token',
  'accesstoken',
  'apikey',
  'secret',
  'password',
]);

const normalizeKey = (key: string): string => key.replace(/[-_\s]/g, '').toLowerCase();

export type OutputPolicyErrorCode =
  | 'invalid_json'
  | 'not_object'
  | 'schema_violation'
  | 'too_large';

export class OutputPolicyError extends Error {
  constructor(
    readonly code: OutputPolicyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OutputPolicyError';
  }
}

/** Parses response text as a JSON object; any other JSON shape is rejected. */
export function parseUntrustedJson(body: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new OutputPolicyError('invalid_json', 'Provider response is not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OutputPolicyError('not_object', 'Provider response must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

export function stripAuthorityFields(
  value: Record<string, unknown>,
): { value: Record<string, unknown>; stripped: boolean } {
  let stripped = false;
  const visit = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map((item) => visit(item));
    if (input === null || typeof input !== 'object') return input;
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(input as Record<string, unknown>)) {
      if (FORBIDDEN_OUTPUT_KEYS.has(normalizeKey(key))) {
        stripped = true;
        continue;
      }
      output[key] = visit(child);
    }
    return output;
  };
  const result = visit(value) as Record<string, unknown>;
  return { value: result, stripped };
}

function validateAgainstSchema(value: unknown, schema: ExternalOutputSchema, path: string): void {
  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') {
        throw new OutputPolicyError('schema_violation', `${path} must be a string`);
      }
      if (value.length > schema.maxLength) {
        throw new OutputPolicyError('schema_violation', `${path} exceeds the allowed length`);
      }
      return;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new OutputPolicyError('schema_violation', `${path} must be a finite number`);
      }
      return;
    }
    case 'boolean': {
      if (typeof value !== 'boolean') {
        throw new OutputPolicyError('schema_violation', `${path} must be a boolean`);
      }
      return;
    }
    case 'array': {
      if (!Array.isArray(value)) {
        throw new OutputPolicyError('schema_violation', `${path} must be an array`);
      }
      if (value.length > schema.maxItems) {
        throw new OutputPolicyError('schema_violation', `${path} exceeds the allowed item count`);
      }
      value.forEach((item, index) => {
        validateAgainstSchema(item, schema.items, `${path}[${index}]`);
      });
      return;
    }
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new OutputPolicyError('schema_violation', `${path} must be an object`);
      }
      const record = value as Record<string, unknown>;
      for (const requiredKey of schema.required ?? []) {
        if (!Object.prototype.hasOwnProperty.call(record, requiredKey)) {
          throw new OutputPolicyError('schema_violation', `${path}.${requiredKey} is required`);
        }
      }
      for (const key of Object.keys(record)) {
        const child = schema.properties[key];
        if (!child) {
          throw new OutputPolicyError(
            'schema_violation',
            `${path}.${key} is not part of the closed output schema`,
          );
        }
        validateAgainstSchema(record[key], child, `${path}.${key}`);
      }
      return;
    }
  }
}

/**
 * Strips authority fields then enforces the closed output schema. Returns the
 * validated object plus whether any authority field was removed.
 */
export function validateProviderOutput(
  raw: Record<string, unknown>,
  schema: ExternalOutputSchema,
): { readonly value: Record<string, unknown>; readonly strippedAuthorityFields: boolean } {
  const { value, stripped } = stripAuthorityFields(raw);
  validateAgainstSchema(value, schema, '$');
  return { value, strippedAuthorityFields: stripped };
}
