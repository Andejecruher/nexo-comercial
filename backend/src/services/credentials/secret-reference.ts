/**
 * Phase 2.8F.5.3 - closed GCP Secret Manager reference format.
 *
 * A logical reference is metadata, never a value and never a platform resource
 * name chosen by a caller. The grammar is deliberately closed and encodes the
 * owner, the provider, the purpose and an opaque secret identifier. The
 * physical GCP resource name is always constructed here, server-side, from a
 * parsed reference; a tenant, model or HTTP payload can never supply
 * `projects/.../secrets/...` directly.
 *
 * Grammar (all lowercase, compatible with the PostgreSQL CHECK of migration 102):
 *
 *   gcp-sm:<project>:<namespace>:<provider>:<purpose>:<secret>
 *   namespace := platform | tenant.<uuid> | line.<uuid>.<uuid>
 *
 * The version is NOT part of the string. It is the persisted numeric
 * `externalVersion`; `latest` and aliases are not representable.
 */

import {
  CREDENTIAL_OPERATIONS,
  CREDENTIAL_PROVIDER_IDS,
  CREDENTIAL_PURPOSES,
  CredentialProviderId,
  CredentialPurposeKey,
  isCredentialProviderId,
  isCredentialPurpose,
} from './credential-catalog';
import { CredentialOwner, isUuid, ownerKey } from './credential-ownership';
import {
  InvalidSecretReferenceError,
  SecretAccessAuthorization,
  assertLogicalSecretReference,
} from './secret-store.port';

export const GCP_SECRET_MANAGER_BACKEND = 'gcp_secret_manager' as const;
export const GCP_SECRET_REFERENCE_SCHEME = 'gcp-sm:';
/** Prefix of every physical secret id created for this platform. */
export const GCP_SECRET_ID_PREFIX = 'nexo';
export const GCP_MAX_VERSION = 2_147_483_647;

const PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const SECRET_ID_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/;
const RESERVED_SEGMENTS = new Set(['latest', 'versions', 'projects', 'secrets']);

export interface GcpSecretReference {
  readonly backend: typeof GCP_SECRET_MANAGER_BACKEND;
  readonly projectId: string;
  readonly owner: CredentialOwner;
  readonly ownerKey: string;
  readonly providerId: CredentialProviderId;
  readonly purpose: CredentialPurposeKey;
  readonly secretId: string;
  readonly version: number;
  /** Canonical logical reference (the persisted form). */
  readonly logicalReference: string;
  /** Server-constructed GCP resource name, never accepted from input. */
  readonly resourceName: string;
}

export interface BuildGcpSecretReferenceInput {
  readonly projectId: string;
  readonly owner: CredentialOwner;
  readonly providerId: CredentialProviderId;
  readonly purpose: CredentialPurposeKey;
  readonly secretId: string;
}

export function isGcpProjectId(value: string): boolean {
  return PROJECT_RE.test(value);
}

/** True when at least one closed operation pairs this provider and purpose. */
export function isCataloguedProviderPurpose(
  providerId: CredentialProviderId,
  purpose: CredentialPurposeKey,
): boolean {
  return Object.values(CREDENTIAL_OPERATIONS).some(
    (policy) => policy.providerId === providerId && policy.purpose === purpose,
  );
}

function namespaceOf(owner: CredentialOwner): string {
  switch (owner.scope) {
    case 'platform':
      return 'platform';
    case 'tenant':
      return `tenant.${owner.tenantId}`;
    case 'line':
      return `line.${owner.tenantId}.${owner.lineId}`;
  }
}

function parseNamespace(segment: string): CredentialOwner {
  if (segment === 'platform') return { scope: 'platform' };
  const parts = segment.split('.');
  if (parts.length === 2 && parts[0] === 'tenant' && isUuid(parts[1])) {
    return { scope: 'tenant', tenantId: parts[1] };
  }
  if (parts.length === 3 && parts[0] === 'line' && isUuid(parts[1]) && isUuid(parts[2])) {
    return { scope: 'line', tenantId: parts[1], lineId: parts[2] };
  }
  throw new InvalidSecretReferenceError('namespace must be platform, tenant.<uuid> or line.<uuid>.<uuid>');
}

/** Physical secret id: deterministic, GCP-legal and free of owner ambiguity. */
function physicalSecretId(input: {
  namespace: string;
  providerId: string;
  purpose: string;
  secretId: string;
}): string {
  const id = [
    GCP_SECRET_ID_PREFIX,
    input.namespace.replace(/\./g, '--'),
    input.providerId.replace(/_/g, '-'),
    input.purpose.replace(/_/g, '-'),
    input.secretId,
  ].join('--');
  if (id.length > 255) {
    throw new InvalidSecretReferenceError('physical secret id exceeds 255 characters');
  }
  return id;
}

function resourceName(projectId: string, secretId: string, version: number): string {
  return `projects/${projectId}/secrets/${secretId}/versions/${version}`;
}

function assertVersion(version: number): void {
  if (!Number.isSafeInteger(version) || version < 1 || version > GCP_MAX_VERSION) {
    throw new InvalidSecretReferenceError('version must be an exact positive integer');
  }
}

/**
 * Parses and validates a persisted logical reference with its persisted exact
 * version. A syntactically valid reference is still not authorization: callers
 * must additionally compare it with the persisted owner/provider/purpose.
 */
export function parseGcpSecretReference(
  reference: string,
  version: number,
): GcpSecretReference {
  assertLogicalSecretReference(reference);
  assertVersion(version);
  if (!reference.startsWith(GCP_SECRET_REFERENCE_SCHEME)) {
    throw new InvalidSecretReferenceError('GCP references must start with gcp-sm:');
  }
  if (reference.includes('versions/') || reference.includes('/secrets/')) {
    throw new InvalidSecretReferenceError('a logical reference must not be a resource name');
  }
  const segments = reference.slice(GCP_SECRET_REFERENCE_SCHEME.length).split(':');
  if (segments.length !== 5) {
    throw new InvalidSecretReferenceError(
      'expected gcp-sm:<project>:<namespace>:<provider>:<purpose>:<secret>',
    );
  }
  const [projectId, namespace, providerId, purpose, secretId] = segments;
  if (!isGcpProjectId(projectId)) {
    throw new InvalidSecretReferenceError('invalid GCP project id');
  }
  const owner = parseNamespace(namespace);
  if (!isCredentialProviderId(providerId)) {
    throw new InvalidSecretReferenceError('unknown credential provider');
  }
  if (!isCredentialPurpose(purpose)) {
    throw new InvalidSecretReferenceError('unknown credential purpose');
  }
  if (!SECRET_ID_RE.test(secretId) || RESERVED_SEGMENTS.has(secretId)) {
    throw new InvalidSecretReferenceError('secret identifier is invalid or reserved');
  }
  if (!isCataloguedProviderPurpose(providerId, purpose)) {
    throw new InvalidSecretReferenceError('provider and purpose are not a catalogued pair');
  }
  const id = physicalSecretId({ namespace, providerId, purpose, secretId });
  return {
    backend: GCP_SECRET_MANAGER_BACKEND,
    projectId,
    owner,
    ownerKey: ownerKey(owner),
    providerId,
    purpose,
    secretId,
    version,
    logicalReference: reference,
    resourceName: resourceName(projectId, id, version),
  };
}

/** Builds the canonical logical reference for a persisted credential. */
export function buildGcpSecretReference(input: BuildGcpSecretReferenceInput): string {
  if (!isGcpProjectId(input.projectId)) {
    throw new InvalidSecretReferenceError('invalid GCP project id');
  }
  if (!CREDENTIAL_PROVIDER_IDS.includes(input.providerId)) {
    throw new InvalidSecretReferenceError('unknown credential provider');
  }
  if (!CREDENTIAL_PURPOSES.includes(input.purpose)) {
    throw new InvalidSecretReferenceError('unknown credential purpose');
  }
  if (!SECRET_ID_RE.test(input.secretId) || RESERVED_SEGMENTS.has(input.secretId)) {
    throw new InvalidSecretReferenceError('secret identifier is invalid or reserved');
  }
  if (!isCataloguedProviderPurpose(input.providerId, input.purpose)) {
    throw new InvalidSecretReferenceError('provider and purpose are not a catalogued pair');
  }
  return [
    `${GCP_SECRET_REFERENCE_SCHEME}${input.projectId}`,
    namespaceOf(input.owner),
    input.providerId,
    input.purpose,
    input.secretId,
  ].join(':');
}

/**
 * Compares a parsed reference with the resolver's persisted context. A
 * mismatch is a cross-tenant/cross-line/owner/provider/purpose attempt, not a
 * reason to try another secret.
 */
export function assertGcpReferenceAuthorization(
  reference: GcpSecretReference,
  authorization: SecretAccessAuthorization | undefined,
): void {
  if (authorization === undefined) {
    throw new InvalidSecretReferenceError('an authorization context is required');
  }
  if (reference.ownerKey !== authorization.ownerKey) {
    throw new InvalidSecretReferenceError('reference owner does not match the authorized owner');
  }
  if (reference.providerId !== authorization.providerId) {
    throw new InvalidSecretReferenceError('reference provider does not match the authorized provider');
  }
  if (reference.purpose !== authorization.purpose) {
    throw new InvalidSecretReferenceError('reference purpose does not match the authorized purpose');
  }
  if (!authorization.operation || !authorization.correlationId) {
    throw new InvalidSecretReferenceError('operation and correlation id are required');
  }
}

/** The project must be explicitly allowed by server configuration. */
export function assertGcpProjectAllowed(
  projectId: string,
  allowedProjects: readonly string[],
): void {
  if (!allowedProjects.includes(projectId)) {
    throw new InvalidSecretReferenceError('GCP project is not allowed by configuration');
  }
}
