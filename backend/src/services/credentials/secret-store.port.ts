/**
 * Phase 2.8F.1 - SecretStore port.
 *
 * The port separates four things that are often conflated:
 *   - a reference (where the secret lives, never the value),
 *   - a version (which immutable revision),
 *   - metadata (existence, enabled state, availability),
 *   - the value (only ever returned to an authorized adapter call).
 *
 * A store that is not authorized or not configured must fail closed. There is
 * no "return empty string" or "fall back to environment" behaviour.
 */

export const SECRET_BACKEND_IDS = ['fake', 'gcp_secret_manager'] as const;
export type SecretBackendId = (typeof SECRET_BACKEND_IDS)[number];

/**
 * Phase 2.8F.5.3 - additive operation binding for a store access.
 *
 * A backend that can address more than one logical secret validates this
 * context against the reference it was given. It is evidence from the
 * resolver, never authority by itself: the persisted owner tuple remains the
 * source of truth and the store never selects a credential.
 */
export interface SecretAccessAuthorization {
  readonly ownerKey: string;
  readonly providerId: string;
  readonly purpose: string;
  readonly operation: string;
  readonly correlationId: string;
}

export interface SecretReference {
  readonly backend: SecretBackendId;
  readonly externalReference: string;
  readonly version: number;
  /** Optional in the port; required by the GCP adapter for private access. */
  readonly authorization?: SecretAccessAuthorization;
}

export interface SecretDescriptorRequest {
  readonly backend: SecretBackendId;
  readonly externalReference: string;
  /**
   * Exact version. The fake backend may report the latest when omitted; the
   * GCP adapter refuses to omit it because `latest` is an alias, not a pinned
   * revision.
   */
  readonly version?: number;
  readonly authorization?: SecretAccessAuthorization;
}

export type SecretVersionStatus = 'enabled' | 'disabled' | 'destroyed';

export interface SecretDescriptor {
  readonly backend: SecretBackendId;
  readonly externalReference: string;
  readonly version: number;
  readonly status: SecretVersionStatus;
  readonly available: boolean;
}

export interface ResolvedSecret {
  readonly backend: SecretBackendId;
  readonly externalReference: string;
  readonly version: number;
  readonly value: string;
}

export interface SecretStore {
  readonly backend: SecretBackendId;
  /** False means the store cannot be used in this process: fail closed. */
  readonly available: boolean;
  describe(request: SecretDescriptorRequest): Promise<SecretDescriptor>;
  access(reference: SecretReference): Promise<ResolvedSecret>;
}

export type SecretStoreErrorCode =
  | 'unavailable'
  | 'not_found'
  | 'version_not_found'
  | 'version_disabled'
  | 'permission_denied'
  | 'timeout'
  | 'invalid_reference'
  | 'integrity_failure'
  | 'invalid_response';

export class SecretStoreError extends Error {
  constructor(
    readonly code: SecretStoreErrorCode,
    message: string,
    readonly backend?: SecretBackendId,
  ) {
    super(message);
    this.name = 'SecretStoreError';
  }
}

export class SecretStoreUnavailableError extends SecretStoreError {
  constructor(backend: SecretBackendId, detail: string) {
    super('unavailable', `Secret backend ${backend} is unavailable: ${detail}`, backend);
    this.name = 'SecretStoreUnavailableError';
  }
}

export class SecretNotFoundError extends SecretStoreError {
  constructor(backend: SecretBackendId, reference: string) {
    super('not_found', `Secret ${reference} was not found in ${backend}`, backend);
    this.name = 'SecretNotFoundError';
  }
}

export class SecretVersionNotFoundError extends SecretStoreError {
  constructor(backend: SecretBackendId, reference: string, version: number) {
    super('version_not_found', `Secret ${reference} version ${version} was not found in ${backend}`, backend);
    this.name = 'SecretVersionNotFoundError';
  }
}

export class SecretVersionDisabledError extends SecretStoreError {
  constructor(backend: SecretBackendId, reference: string, version: number) {
    super('version_disabled', `Secret ${reference} version ${version} is disabled in ${backend}`, backend);
    this.name = 'SecretVersionDisabledError';
  }
}

export class SecretAccessDeniedError extends SecretStoreError {
  constructor(backend: SecretBackendId, reference: string) {
    super('permission_denied', `Access to secret ${reference} was denied by ${backend}`, backend);
    this.name = 'SecretAccessDeniedError';
  }
}

export class SecretTimeoutError extends SecretStoreError {
  constructor(backend: SecretBackendId, reference: string) {
    super('timeout', `Access to secret ${reference} timed out in ${backend}`, backend);
    this.name = 'SecretTimeoutError';
  }
}

export class InvalidSecretReferenceError extends SecretStoreError {
  constructor(detail: string) {
    super('invalid_reference', `Invalid secret reference: ${detail}`);
    this.name = 'InvalidSecretReferenceError';
  }
}

/** The payload did not match its declared checksum or its expected shape. */
export class SecretIntegrityError extends SecretStoreError {
  constructor(backend: SecretBackendId, detail: string) {
    super('integrity_failure', `Secret payload integrity failure in ${backend}: ${detail}`, backend);
    this.name = 'SecretIntegrityError';
  }
}

/** The backend answered, but not with a contract-compatible response. */
export class SecretResponseInvalidError extends SecretStoreError {
  constructor(backend: SecretBackendId, detail: string) {
    super('invalid_response', `Invalid ${backend} response: ${detail}`, backend);
    this.name = 'SecretResponseInvalidError';
  }
}

/**
 * A logical reference is a resource name, never a value. The same grammar is
 * enforced physically by migration 102.
 */
const REFERENCE_RE = /^[a-z0-9][a-z0-9._:/-]*$/;

export function assertLogicalSecretReference(reference: string): void {
  if (reference.length < 3 || reference.length > 512) {
    throw new InvalidSecretReferenceError('length must be between 3 and 512');
  }
  if (!REFERENCE_RE.test(reference)) {
    throw new InvalidSecretReferenceError(
      'only lowercase letters, digits and . _ : / - are allowed',
    );
  }
  // Defensive: a value pasted into a reference often contains '=' or '@'.
  if (reference.includes('=') || reference.includes('@') || /\s/.test(reference)) {
    throw new InvalidSecretReferenceError('reference must not contain secret material');
  }
}
