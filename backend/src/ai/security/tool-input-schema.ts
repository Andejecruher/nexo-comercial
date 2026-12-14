const MAX_DEPTH = 8;
const MAX_FIELDS = 64;
const MAX_BYTES = 16_384;
const authorityFields = new Set([
  'tenantid',
  'ownertenantid',
  'ownerscope',
  'actorid',
  'actoruserid',
  'userid',
  'scope',
  'principal',
  'permissions',
  'capabilities',
  'authorization',
  'headers',
  'credentials',
  'apikey',
  'accesstoken',
  'refreshtoken',
  'password',
  'secret',
  'token',
  '__proto__',
  'constructor',
  'prototype',
]);
const ignoredAnnotations = new Set(['description', 'title', 'default', 'examples', '$comment']);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

type Scalar = string | number | boolean;
type Schema = {
  type: 'object' | 'array' | 'string' | 'boolean' | 'number' | 'integer';
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: false;
  items?: Schema;
  enum?: Scalar[];
  format?: 'uuid';
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
};

function record(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function bound(value: unknown, fallback: number, upper: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > upper) {
    throw new Error('Unsupported tool schema bound');
  }
  return value;
}

function checkKeywords(schema: Record<string, unknown>, keys: string[]) {
  if (
    Object.keys(schema).some(
      (key) => key !== 'type' && !keys.includes(key) && !ignoredAnnotations.has(key),
    )
  ) {
    throw new Error('Unsupported tool schema keyword');
  }
}

function compile(value: unknown, depth: number): Schema {
  if (!record(value) || depth > MAX_DEPTH) throw new Error('Unsupported tool schema');
  const type = value.type;
  if (type === 'object') {
    checkKeywords(value, ['properties', 'required', 'additionalProperties']);
    if (
      !record(value.properties) ||
      Object.keys(value.properties).length > MAX_FIELDS ||
      (value.additionalProperties !== undefined && value.additionalProperties !== false)
    )
      throw new Error('Unsupported tool object schema');
    const entries = Object.entries(value.properties).map(([key, child]) => {
      if (
        !/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(key) ||
        authorityFields.has(key.toLowerCase().replace(/[-_]/g, '')) ||
        authorityFields.has(key)
      ) {
        throw new Error('Prohibited tool field');
      }
      return [key, compile(child, depth + 1)] as const;
    });
    const properties = Object.fromEntries(entries);
    const required: unknown = value.required ?? [];
    if (
      !Array.isArray(required) ||
      required.length > MAX_FIELDS ||
      required.some(
        (key: unknown) =>
          typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(properties, key),
      )
    ) {
      throw new Error('Unsupported tool required fields');
    }
    return { type, properties, required: [...required] as string[], additionalProperties: false };
  }
  if (type === 'array') {
    checkKeywords(value, ['items', 'minItems', 'maxItems']);
    return {
      type,
      items: compile(value.items, depth + 1),
      minItems: bound(value.minItems, 0, 64),
      maxItems: bound(value.maxItems, 64, 64),
    };
  }
  if (type !== 'string' && type !== 'boolean' && type !== 'integer' && type !== 'number') {
    throw new Error('Unsupported tool schema type');
  }
  const schema: Schema = { type };
  if (type === 'string') {
    checkKeywords(value, ['enum', 'format', 'minLength', 'maxLength']);
    if (value.format !== undefined && value.format !== 'uuid')
      throw new Error('Unsupported tool format');
    schema.format = value.format;
    schema.minLength = bound(value.minLength, 0, 4096);
    schema.maxLength = bound(value.maxLength, 4096, 4096);
  } else if (type === 'number' || type === 'integer') {
    checkKeywords(value, ['enum', 'minimum', 'maximum']);
    for (const key of ['minimum', 'maximum'] as const) {
      const limit = value[key];
      if (limit === undefined) continue;
      if (typeof limit !== 'number' || !Number.isFinite(limit))
        throw new Error('Unsupported tool number bound');
      schema[key] = limit;
    }
  } else {
    checkKeywords(value, ['enum']);
  }
  if (value.enum !== undefined) {
    if (
      !Array.isArray(value.enum) ||
      !value.enum.length ||
      value.enum.length > MAX_FIELDS ||
      !value.enum.every((member: unknown) => matches(schema, member))
    ) {
      throw new Error('Unsupported tool enum');
    }
    schema.enum = [...value.enum] as Scalar[];
  }
  return schema;
}

function matches(schema: Schema, value: unknown): boolean {
  if (schema.enum && !schema.enum.includes(value as Scalar)) return false;
  switch (schema.type) {
    case 'object':
      return (
        record(value) &&
        schema.required!.every((key) => Object.prototype.hasOwnProperty.call(value, key)) &&
        Object.entries(value).every(
          ([key, item]) =>
            Object.prototype.hasOwnProperty.call(schema.properties, key) &&
            matches(schema.properties![key], item),
        )
      );
    case 'array':
      return (
        Array.isArray(value) &&
        value.length >= schema.minItems! &&
        value.length <= schema.maxItems! &&
        value.every((item) => matches(schema.items!, item))
      );
    case 'string':
      return (
        typeof value === 'string' &&
        value.length >= schema.minLength! &&
        value.length <= schema.maxLength! &&
        (schema.format !== 'uuid' || uuid.test(value))
      );
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (schema.type !== 'integer' || Number.isSafeInteger(value)) &&
        (schema.minimum === undefined || value >= schema.minimum) &&
        (schema.maximum === undefined || value <= schema.maximum)
      );
  }
}

export function safeToolInputSchema(value: unknown): Record<string, unknown> | undefined {
  try {
    if (Buffer.byteLength(JSON.stringify(value) ?? '') > MAX_BYTES) return undefined;
    const schema = compile(value, 0);
    return schema.type === 'object' ? schema : undefined;
  } catch {
    return undefined;
  }
}

export function validatesToolInput(
  schema: Record<string, unknown> | undefined,
  input: unknown,
): boolean {
  try {
    return (
      Boolean(schema) &&
      matches(schema as Schema, input) &&
      Buffer.byteLength(JSON.stringify(input)) <= MAX_BYTES
    );
  } catch {
    return false;
  }
}
