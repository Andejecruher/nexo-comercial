/**
 * Phase 2.8F.5.3 - real GCP Secret Manager SecretStore adapter.
 *
 * Design rules enforced here:
 *   - the official SDK, through a narrow injected client boundary;
 *   - Application Default Credentials only (the SDK resolves them);
 *   - an exact numeric version, never `latest`;
 *   - a resource name built server-side from a closed logical reference;
 *   - owner/provider/purpose coherence with the resolver's persisted context;
 *   - CRC32C payload verification, strict UTF-8 and size bounds;
 *   - bounded, value-free error classification with no fallback;
 *   - default-off gate and no network I/O at import or construction time.
 *
 * It is not a general Secret Manager administration client: no create, list,
 * addVersion, enable/disable/destroy, delete or IAM method is reachable.
 */

import { crc32c } from './crc32c';
import {
  GcpAccessSecretVersionResponse,
  GcpCallOptions,
  GcpGetSecretVersionResponse,
  GcpSecretManagerClient,
  GcpSecretManagerClientFactory,
  GcpSecretPayload,
  loadGcpSecretManagerClient,
} from './gcp-secret-manager.client';
import { CredentialOwner, ownerKey } from './credential-ownership';
import {
  GCP_SECRET_MANAGER_BACKEND,
  GcpSecretReference,
  assertGcpProjectAllowed,
  assertGcpReferenceAuthorization,
  isGcpProjectId,
  parseGcpSecretReference,
} from './secret-reference';
import {
  SecretAccessAuthorization,
  SecretAccessDeniedError,
  SecretDescriptor,
  SecretDescriptorRequest,
  SecretIntegrityError,
  SecretNotFoundError,
  SecretReference,
  SecretResponseInvalidError,
  SecretStore,
  SecretStoreError,
  SecretStoreUnavailableError,
  SecretTimeoutError,
  SecretVersionDisabledError,
  SecretVersionNotFoundError,
  ResolvedSecret,
} from './secret-store.port';

export interface GcpSecretManagerStoreConfig {
  readonly projectId: string;
  /** Server-controlled allowlist. Defaults to exactly `projectId`. */
  readonly allowedProjects?: readonly string[];
  /** Per-call deadline in milliseconds. Bounded. */
  readonly timeoutMs?: number;
  readonly maxPayloadBytes?: number;
}

export interface GcpSecretManagerAuditEvent {
  readonly backend: typeof GCP_SECRET_MANAGER_BACKEND;
  readonly referenceId: string | null;
  readonly version: number | null;
  readonly ownerKey: string | null;
  readonly providerId: string | null;
  readonly purpose: string | null;
  readonly operation: string | null;
  readonly correlationId: string | null;
  readonly result: 'resolved' | 'denied' | 'unavailable';
  readonly reason?: string;
  readonly timestamp: string;
}

export interface GcpSecretManagerStoreOptions {
  readonly client?: GcpSecretManagerClient;
  readonly clientFactory?: GcpSecretManagerClientFactory;
  readonly config?: GcpSecretManagerStoreConfig;
  /** Default-off. Enabling it never provisions IAM or a secret. */
  readonly gate?: () => boolean;
  readonly audit?: (event: GcpSecretManagerAuditEvent) => void;
  readonly now?: () => number;
}

export interface GcpSecretManagerEnvConfig {
  readonly enabled: boolean;
  readonly config?: GcpSecretManagerStoreConfig;
}

const DEFAULT_TIMEOUT_MS = 2_000;
const MAX_TIMEOUT_MS = 10_000;
const MIN_TIMEOUT_MS = 100;
const DEFAULT_MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_PAYLOAD_BYTES = 1024 * 1024;

/** Reads only non-secret server configuration from an environment record. */
export function gcpSecretManagerConfigFromEnv(
  env: NodeJS.ProcessEnv,
): GcpSecretManagerEnvConfig {
  const enabled = /^(1|true|yes|on)$/i.test((env.GCP_SECRET_MANAGER_ENABLED ?? '').trim());
  const projectId = (env.GCP_SECRET_MANAGER_PROJECT_ID ?? '').trim();
  if (!isGcpProjectId(projectId)) return { enabled };
  const allowed = (env.GCP_SECRET_MANAGER_ALLOWED_PROJECTS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const timeout = Number(env.GCP_SECRET_MANAGER_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  const maxPayload = Number(env.GCP_SECRET_MANAGER_MAX_PAYLOAD_BYTES ?? DEFAULT_MAX_PAYLOAD_BYTES);
  return {
    enabled,
    config: {
      projectId,
      allowedProjects: allowed.length > 0 ? allowed : [projectId],
      timeoutMs: timeout,
      maxPayloadBytes: maxPayload,
    },
  };
}

const GCP_STATE_ENABLED = new Set<string | number>(['ENABLED', 1]);
const GCP_STATE_DISABLED = new Set<string | number>(['DISABLED', 2]);
const GCP_STATE_DESTROYED = new Set<string | number>(['DESTROYED', 3]);

const GRPC_BY_NAME: Readonly<Record<string, number>> = {
  OK: 0,
  CANCELLED: 1,
  UNKNOWN: 2,
  INVALID_ARGUMENT: 3,
  DEADLINE_EXCEEDED: 4,
  NOT_FOUND: 5,
  ALREADY_EXISTS: 6,
  PERMISSION_DENIED: 7,
  RESOURCE_EXHAUSTED: 8,
  FAILED_PRECONDITION: 9,
  ABORTED: 10,
  OUT_OF_RANGE: 11,
  UNIMPLEMENTED: 12,
  INTERNAL: 13,
  UNAVAILABLE: 14,
  DATA_LOSS: 15,
  UNAUTHENTICATED: 16,
};

export class GcpSecretManagerSecretStore implements SecretStore {
  readonly backend = GCP_SECRET_MANAGER_BACKEND;
  private readonly client?: GcpSecretManagerClient;
  private readonly clientFactory?: GcpSecretManagerClientFactory;
  private readonly config?: GcpSecretManagerStoreConfig;
  private readonly gate: () => boolean;
  private readonly audit?: (event: GcpSecretManagerAuditEvent) => void;
  private readonly now: () => number;
  private lazyClient?: GcpSecretManagerClient;
  private closed = false;

  constructor(options: GcpSecretManagerStoreOptions = {}) {
    this.client = options.client;
    this.clientFactory = options.clientFactory ?? loadGcpSecretManagerClient;
    this.config = normalizeConfig(options.config);
    this.gate = options.gate ?? (() => false);
    this.audit = options.audit;
    this.now = options.now ?? (() => Date.now());
  }

  /** Configured means usable in principle; it never proves cloud connectivity. */
  get available(): boolean {
    return this.gate() && this.config !== undefined && (this.client !== undefined || this.clientFactory !== undefined);
  }

  async describe(request: SecretDescriptorRequest): Promise<SecretDescriptor> {
    if (request.backend !== this.backend) {
      throw new SecretStoreUnavailableError(this.backend, 'request targets another backend');
    }
    const authorization = request.authorization;
    const parsed = this.parse(request.externalReference, request.version, authorization);
    const client = await this.requireClient(parsed, authorization, 'describe');
    let response: GcpGetSecretVersionResponse;
    try {
      const [raw] = await this.callWithDeadline(
        client.getSecretVersion({ name: parsed.resourceName }, this.callOptions()),
        parsed,
      );
      response = raw;
    } catch (error) {
      throw this.fail(parsed, authorization, 'describe', error);
    }
    if (response?.name !== parsed.resourceName) {
      throw this.fail(
        parsed,
        authorization,
        'describe',
        new SecretResponseInvalidError(this.backend, 'resource name mismatch'),
      );
    }
    const state = response.state;
    if (state === undefined || state === null) {
      throw this.fail(
        parsed,
        authorization,
        'describe',
        new SecretResponseInvalidError(this.backend, 'missing version state'),
      );
    }
    const status = GCP_STATE_ENABLED.has(state as string | number)
      ? 'enabled'
      : GCP_STATE_DISABLED.has(state as string | number)
        ? 'disabled'
        : GCP_STATE_DESTROYED.has(state as string | number)
          ? 'destroyed'
          : undefined;
    if (status === undefined) {
      throw this.fail(
        parsed,
        authorization,
        'describe',
        new SecretResponseInvalidError(this.backend, 'unknown version state'),
      );
    }
    const descriptor: SecretDescriptor = {
      backend: this.backend,
      externalReference: parsed.logicalReference,
      version: parsed.version,
      status,
      available: status === 'enabled',
    };
    this.record(parsed, authorization, 'describe', 'resolved');
    return descriptor;
  }

  async access(reference: SecretReference): Promise<ResolvedSecret> {
    if (reference.backend !== this.backend) {
      throw new SecretStoreUnavailableError(this.backend, 'request targets another backend');
    }
    const authorization = reference.authorization;
    const parsed = this.parse(reference.externalReference, reference.version, authorization);
    const client = await this.requireClient(parsed, authorization, 'access');
    let response: GcpAccessSecretVersionResponse;
    try {
      const [raw] = await this.callWithDeadline(
        client.accessSecretVersion({ name: parsed.resourceName }, this.callOptions()),
        parsed,
      );
      response = raw;
    } catch (error) {
      throw this.fail(parsed, authorization, 'access', error);
    }
    let value: string;
    try {
      value = this.verifyResponse(parsed, response);
    } catch (error) {
      throw this.fail(parsed, authorization, 'access', error);
    }
    this.record(parsed, authorization, 'access', 'resolved');
    return {
      backend: this.backend,
      externalReference: parsed.logicalReference,
      version: parsed.version,
      value,
    };
  }

  /** Idempotent shutdown: no connection is created eagerly. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const client = this.lazyClient ?? this.client;
    this.lazyClient = undefined;
    if (client?.close) await client.close();
  }

  private parse(
    reference: string,
    version: number | undefined,
    authorization: SecretAccessAuthorization | undefined,
  ): GcpSecretReference {
    if (version === undefined) {
      throw new SecretStoreUnavailableError(this.backend, 'an exact version is required');
    }
    const parsed = parseGcpSecretReference(reference, version);
    if (this.config !== undefined) {
      assertGcpProjectAllowed(
        parsed.projectId,
        this.config.allowedProjects ?? [this.config.projectId],
      );
    }
    assertGcpReferenceAuthorization(parsed, authorization);
    return parsed;
  }

  private async requireClient(
    parsed: GcpSecretReference,
    authorization: SecretAccessAuthorization | undefined,
    operation: 'access' | 'describe',
  ): Promise<GcpSecretManagerClient> {
    if (!this.available || this.closed) {
      throw this.fail(
        parsed,
        authorization,
        operation,
        new SecretStoreUnavailableError(
          this.backend,
          'gate disabled, configuration incomplete or no client available',
        ),
      );
    }
    if (this.client) return this.client;
    if (this.lazyClient) return this.lazyClient;
    try {
      this.lazyClient = await this.clientFactory!();
      return this.lazyClient;
    } catch {
      throw this.fail(
        parsed,
        authorization,
        operation,
        new SecretStoreUnavailableError(this.backend, 'the official SDK could not be loaded'),
      );
    }
  }

  private callOptions(): GcpCallOptions {
    return { timeout: this.config?.timeoutMs ?? DEFAULT_TIMEOUT_MS, retry: null };
  }

  /**
   * One attempt bounded by the configured deadline. The SDK timeout aborts the
   * RPC; the race is a second, local bound. A late settlement is swallowed so
   * it can neither leak nor become an unhandled rejection.
   */
  private async callWithDeadline<T>(
    call: Promise<T>,
    parsed: GcpSecretReference,
  ): Promise<T> {
    call.catch(() => undefined);
    const timeoutMs = this.config?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        call,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new SecretTimeoutError(this.backend, parsed.logicalReference));
          }, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Validates shape, identity, size, checksum and encoding before returning. */
  private verifyResponse(
    parsed: GcpSecretReference,
    response: GcpAccessSecretVersionResponse,
  ): string {
    if (response === undefined || response === null || typeof response !== 'object') {
      throw new SecretResponseInvalidError(this.backend, 'empty response');
    }
    if (response.name !== parsed.resourceName) {
      throw new SecretResponseInvalidError(this.backend, 'resource name mismatch');
    }
    const payload: GcpSecretPayload | null | undefined = response.payload;
    if (payload === undefined || payload === null || typeof payload !== 'object') {
      throw new SecretResponseInvalidError(this.backend, 'missing payload');
    }
    const data = payload.data;
    if (!(data instanceof Uint8Array)) {
      throw new SecretResponseInvalidError(this.backend, 'payload data is not bytes');
    }
    const maxPayloadBytes = this.config?.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
    if (data.length === 0) {
      throw new SecretIntegrityError(this.backend, 'empty payload');
    }
    if (data.length > maxPayloadBytes) {
      throw new SecretIntegrityError(this.backend, 'payload exceeds the size bound');
    }
    const expected = normalizeCrc32c(payload.dataCrc32c);
    if (expected === undefined) {
      throw new SecretIntegrityError(this.backend, 'missing or malformed checksum');
    }
    if (crc32c(data) !== expected) {
      throw new SecretIntegrityError(this.backend, 'checksum mismatch');
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      throw new SecretIntegrityError(this.backend, 'payload is not valid UTF-8');
    }
    if (text.length === 0) {
      throw new SecretIntegrityError(this.backend, 'payload decodes to an empty value');
    }
    // NUL and C0 controls (except tab/newline/carriage return) are not a
    // credential; service-account JSON legitimately contains newlines.
    for (const character of text) {
      const code = character.codePointAt(0) ?? 0;
      if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
        throw new SecretIntegrityError(this.backend, 'payload contains control characters');
      }
    }
    return text;
  }

  /** Maps any backend failure to a bounded domain error. Never returns it raw. */
  private fail(
    parsed: GcpSecretReference,
    authorization: SecretAccessAuthorization | undefined,
    operation: 'access' | 'describe',
    error: unknown,
  ): SecretStoreError {
    if (error instanceof SecretStoreError) {
      this.record(parsed, authorization, operation, 'unavailable', error.code);
      return error;
    }
    const code = grpcCode(error);
    let mapped: SecretStoreError;
    switch (code) {
      case 5:
        mapped =
          operation === 'describe'
            ? new SecretNotFoundError(this.backend, parsed.logicalReference)
            : new SecretVersionNotFoundError(
                this.backend,
                parsed.logicalReference,
                parsed.version,
              );
        break;
      case 7:
        mapped = new SecretAccessDeniedError(this.backend, parsed.logicalReference);
        break;
      case 16:
        mapped = new SecretStoreUnavailableError(this.backend, 'authentication failed');
        break;
      case 9:
        mapped = new SecretVersionDisabledError(
          this.backend,
          parsed.logicalReference,
          parsed.version,
        );
        break;
      case 3:
        mapped = new SecretStoreUnavailableError(this.backend, 'backend rejected the request');
        break;
      case 8:
        mapped = new SecretStoreUnavailableError(this.backend, 'backend quota exhausted');
        break;
      case 14:
        mapped = new SecretStoreUnavailableError(this.backend, 'backend unavailable');
        break;
      case 4:
        mapped = new SecretTimeoutError(this.backend, parsed.logicalReference);
        break;
      default:
        mapped = new SecretStoreUnavailableError(this.backend, 'unexpected backend failure');
    }
    this.record(parsed, authorization, operation, 'unavailable', mapped.code);
    return mapped;
  }

  private record(
    parsed: GcpSecretReference,
    authorization: SecretAccessAuthorization | undefined,
    operation: 'access' | 'describe',
    result: GcpSecretManagerAuditEvent['result'],
    reason?: string,
  ): void {
    if (!this.audit) return;
    this.audit({
      backend: this.backend,
      referenceId: parsed.logicalReference,
      version: parsed.version,
      ownerKey: parsed.ownerKey,
      providerId: parsed.providerId,
      purpose: parsed.purpose,
      operation: authorization?.operation ?? operation,
      correlationId: authorization?.correlationId ?? null,
      result,
      ...(reason === undefined ? {} : { reason: reason.slice(0, 100) }),
      timestamp: new Date(this.now()).toISOString(),
    });
  }
}

/** Convenience for callers that already hold an owner. */
export function gcpOwnerKey(owner: CredentialOwner): string {
  return ownerKey(owner);
}

function normalizeConfig(
  config: GcpSecretManagerStoreConfig | undefined,
): GcpSecretManagerStoreConfig | undefined {
  if (config === undefined) return undefined;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxPayloadBytes = config.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const allowed = config.allowedProjects ?? [config.projectId];
  if (!isGcpProjectId(config.projectId)) return undefined;
  if (allowed.length === 0 || allowed.some((project) => !isGcpProjectId(project))) return undefined;
  if (!allowed.includes(config.projectId)) return undefined;
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    return undefined;
  }
  if (!Number.isInteger(maxPayloadBytes) || maxPayloadBytes < 1 || maxPayloadBytes > MAX_PAYLOAD_BYTES) {
    return undefined;
  }
  return { projectId: config.projectId, allowedProjects: allowed, timeoutMs, maxPayloadBytes };
}

function normalizeCrc32c(
  value: number | string | { toString(): string } | null | undefined,
): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value >>> 0 : undefined;
  }
  const text = typeof value === 'string' ? value : value?.toString();
  if (text === undefined || !/^\d+$/.test(text)) return undefined;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed >>> 0 : undefined;
}

/** Reads only the numeric gRPC code; never the message or metadata. */
function grpcCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'number' && Number.isInteger(code)) return code;
  if (typeof code === 'string') {
    if (/^\d+$/.test(code)) return Number(code);
    return GRPC_BY_NAME[code];
  }
  return undefined;
}
