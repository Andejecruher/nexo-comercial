import type { ExternalDestinationPolicy } from './external-operation.catalog';

/**
 * Phase 2.8F.3 - controlled request and header policy.
 *
 * The model/caller supplies a JSON payload only. Destination, method, headers
 * and credential are derived from the catalogue. Any authority-shaped key in
 * the payload is rejected outright rather than silently stripped, and the
 * allowed header set is closed with CR/LF injection refused.
 */
export const FORBIDDEN_REQUEST_KEYS: ReadonlySet<string> = new Set([
  'url',
  'uri',
  'endpoint',
  'host',
  'hostname',
  'origin',
  'domain',
  'port',
  'protocol',
  'scheme',
  'method',
  'path',
  'headers',
  'header',
  'authorization',
  'cookie',
  'cookies',
  'token',
  'accesstoken',
  'apikey',
  'secret',
  'password',
  'credential',
  'credentials',
  'credentialid',
  'credentialreferenceid',
  'provider',
  'providerid',
  'operation',
  'budget',
  'budgetreservationid',
  'reservationid',
  'tenantid',
  'effectid',
  'effectkind',
  'attempttoken',
  'idempotencykey',
  'callbackurl',
  'redirect',
  'redirecturl',
  'proxy',
  'useragent',
]);

export const ALLOWED_TRANSPORT_HEADERS: ReadonlySet<string> = new Set([
  'content-type',
  'accept',
  'authorization',
  'x-api-key',
]);

export const MAX_PAYLOAD_DEPTH = 8;
export const MAX_PAYLOAD_NODES = 500;
export const MAX_HEADER_LENGTH = 2048;

export class RequestPolicyError extends Error {
  constructor(
    readonly code:
      | 'forbidden_key'
      | 'payload_too_deep'
      | 'payload_too_many_nodes'
      | 'payload_too_large'
      | 'payload_not_object'
      | 'header_not_allowed'
      | 'header_injection',
    message: string,
  ) {
    super(message);
    this.name = 'RequestPolicyError';
  }
}

const normalizeKey = (key: string): string => key.replace(/[-_\s]/g, '').toLowerCase();

interface WalkState {
  nodes: number;
}

function walkAndReject(
  value: unknown,
  depth: number,
  state: WalkState,
  maxDepth: number,
): void {
  if (depth > maxDepth) {
    throw new RequestPolicyError('payload_too_deep', 'Payload nesting exceeds the allowed depth');
  }
  state.nodes += 1;
  if (state.nodes > MAX_PAYLOAD_NODES) {
    throw new RequestPolicyError(
      'payload_too_many_nodes',
      'Payload exceeds the allowed node count',
    );
  }
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) walkAndReject(item, depth + 1, state, maxDepth);
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_REQUEST_KEYS.has(normalizeKey(key))) {
      throw new RequestPolicyError(
        'forbidden_key',
        `Payload field "${key}" is an authority field and is not accepted`,
      );
    }
    walkAndReject(child, depth + 1, state, maxDepth);
  }
}

/**
 * Validates an untrusted payload against the closed request policy and the
 * server-configured size bound. Returns the canonical JSON body that will be
 * hashed and sent.
 */
export function buildControlledRequestBody(
  payload: Readonly<Record<string, unknown>>,
  destination: ExternalDestinationPolicy,
  options: { readonly maxDepth?: number } = {},
): { readonly body: string; readonly bytes: number } {
  const maxDepth = options.maxDepth ?? MAX_PAYLOAD_DEPTH;
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > 32) {
    throw new RequestPolicyError('payload_too_deep', 'Invalid payload depth bound');
  }
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    Object.getPrototypeOf(payload) !== Object.prototype
  ) {
    throw new RequestPolicyError('payload_not_object', 'Payload must be a plain JSON object');
  }
  walkAndReject(payload, 0, { nodes: 0 }, maxDepth);
  let body: string;
  try {
    body = canonicalizeJson(payload);
  } catch {
    throw new RequestPolicyError('payload_not_object', 'Payload is not JSON serializable');
  }
  const bytes = Buffer.byteLength(body, 'utf8');
  if (bytes > destination.maxRequestBytes) {
    throw new RequestPolicyError('payload_too_large', 'Payload exceeds the configured request bound');
  }
  return { body, bytes };
}

/** Closed header allowlist with CR/LF and control-character rejection. */
export function assertControlledHeaders(headers: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (!ALLOWED_TRANSPORT_HEADERS.has(lower)) {
      throw new RequestPolicyError('header_not_allowed', `Header "${name}" is not allowed`);
    }
    if (
      value.length > MAX_HEADER_LENGTH ||
      /[\r\n\0]/.test(value) ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      throw new RequestPolicyError('header_injection', `Header "${name}" contains forbidden characters`);
    }
  }
}

/**
 * Deterministic JSON serialization used for request hashing. Keys are sorted
 * so logically equal payloads produce the same digest regardless of order.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error('Non-finite number is not valid JSON');
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, child]) => child !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, child]) => `${JSON.stringify(key)}:${canonicalizeJson(child)}`)
    .join(',')}}`;
}
