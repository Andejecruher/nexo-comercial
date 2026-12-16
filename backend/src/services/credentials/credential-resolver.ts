/**
 * Phase 2.8F.1 - the single private credential resolution boundary.
 *
 * Resolution requires a verified context (exact owner, principal, operation,
 * resource binding, gate, correlation id). A credential id, secret name, URI,
 * environment variable or payload reference is never proof of authority: the
 * lookup is driven by persisted metadata and the closed operation catalogue.
 *
 * There is no fallback. If the exact owner tuple has no active credential, the
 * result is a denial, never another scope's credential and never an env value.
 */

import { CredentialPurpose, CredentialVersionState, PrismaClient, SecretBackend } from '@prisma/client';
import {
  CredentialKind,
  CredentialOperation,
  CREDENTIAL_PROVIDER_IDS,
  isCredentialKind,
  operationPolicy,
} from './credential-catalog';
import { CredentialOwner, ownerBindsResource, ownerColumns, ownerKey } from './credential-ownership';
import {
  CredentialAuditSink,
  CredentialResolutionAuditEvent,
  CredentialResolutionResult,
} from './credential-audit';
import {
  CredentialAuthorizationPort,
  CredentialPrincipal,
} from './credential-authorization';
import { CredentialGateRegistry } from './credential-gate';
import { CredentialDenialReason, CredentialResolutionError } from './credential-errors';
import { CredentialLease } from './credential-lease';
import { SecretBackendId, SecretStoreError } from './secret-store.port';
import { SecretStoreRegistry } from './secret-store.registry';

export interface CredentialResourceBinding {
  /** Known values: `tenant`, `communication_line`. Never used as authority. */
  readonly kind: string;
  readonly id: string;
}

export interface CredentialResolutionRequest {
  readonly operation: CredentialOperation;
  /** Explicit owner. Never derived by trying several scopes. */
  readonly owner: CredentialOwner;
  readonly principal: CredentialPrincipal;
  readonly resource?: CredentialResourceBinding;
  readonly correlationId: string;
  readonly deadlineMs?: number;
  readonly bypassCache?: boolean;
}

interface CacheEntry {
  readonly value: string;
  readonly expiresAt: number;
}

export interface CredentialResolverDependencies {
  readonly prisma: Pick<
    PrismaClient,
    'providerCredential' | 'communicationLine' | 'tenant'
  >;
  readonly secretStores: SecretStoreRegistry;
  readonly gates: CredentialGateRegistry;
  readonly authorization: CredentialAuthorizationPort;
  readonly audit: CredentialAuditSink;
  /** Max lease lifetime, bounded even if the caller asks for more. */
  readonly maxLeaseMs?: number;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

const DEFAULT_MAX_LEASE_MS = 30_000;
const DEFAULT_CACHE_TTL_MS = 5_000;

export class CredentialResolver {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly maxLeaseMs: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;

  constructor(private readonly deps: CredentialResolverDependencies) {
    this.maxLeaseMs = deps.maxLeaseMs ?? DEFAULT_MAX_LEASE_MS;
    this.cacheTtlMs = deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.now = deps.now ?? (() => Date.now());
  }

  async resolve(request: CredentialResolutionRequest): Promise<CredentialLease> {
    if (!request.correlationId || request.correlationId.length > 128) {
      throw new CredentialResolutionError('invalid_request', 'A bounded correlation id is required');
    }
    if (!request.principal.id) {
      throw new CredentialResolutionError('invalid_request', 'A principal id is required');
    }

    const policy = operationPolicy(request.operation);
    const columns = ownerColumns(request.owner);
    const context = {
      owner: request.owner,
      providerId: policy.providerId,
      purpose: policy.purpose,
      operation: request.operation,
      principal: request.principal,
      correlationId: request.correlationId,
    };

    if (!policy.allowedOwnerScopes.includes(request.owner.scope)) {
      return this.deny(context, 'owner_scope_not_allowed');
    }
    if (
      (policy.requiresResourceBinding && request.resource === undefined) ||
      !ownerBindsResource(request.owner, request.resource)
    ) {
      return this.deny(context, 'owner_resource_mismatch');
    }

    const authorization = await this.deps.authorization.authorize({
      principal: request.principal,
      owner: request.owner,
      permission: policy.permission,
      operation: request.operation,
      correlationId: request.correlationId,
    });
    if (!authorization.authorized) {
      return this.deny(context, 'unauthorized');
    }

    if (!this.deps.gates.isEnabled(policy.gate)) {
      return this.deny(context, 'gate_disabled');
    }

    const credential = await this.deps.prisma.providerCredential.findFirst({
      where: {
        ownerScope: columns.ownerScope,
        tenantId: columns.tenantId,
        lineId: columns.lineId,
        providerId: policy.providerId,
        purpose: policy.purpose as CredentialPurpose,
      },
      select: {
        id: true,
        // The persisted kind is part of the authorization tuple. It is read
        // from PostgreSQL, never from the caller, and checked before any
        // SecretStore access.
        credentialKind: true,
        versions: {
          where: { state: CredentialVersionState.active },
          orderBy: { version: 'desc' },
          take: 1,
          select: {
            id: true,
            version: true,
            secretBackend: true,
            externalReference: true,
            externalVersion: true,
            state: true,
            activatedAt: true,
            revokedAt: true,
            retiredAt: true,
          },
        },
      },
    });

    const version = credential?.versions[0];
    if (!credential || !version) {
      return this.deny(context, 'no_active_credential');
    }
    if (
      version.state !== CredentialVersionState.active ||
      version.revokedAt !== null ||
      version.retiredAt !== null ||
      version.activatedAt === null
    ) {
      return this.deny(context, 'version_not_active');
    }
    // Phase 2.8F.5.4.1 (P-13): the operation policy declares which credential
    // kinds it accepts. A persisted kind outside that set is denied BEFORE the
    // SecretStore is touched, so a session_cookie can never be resolved for an
    // llm.generate operation even though provider/purpose match.
    if (!isCredentialKind(credential.credentialKind)) {
      return this.deny(context, 'credential_kind_not_allowed');
    }
    const credentialKind = credential.credentialKind as CredentialKind;
    if (!policy.credentialKinds.includes(credentialKind)) {
      return this.deny(context, 'credential_kind_not_allowed');
    }

    const ownershipValid = await this.revalidateOwner(request.owner);
    if (!ownershipValid) {
      return this.deny(context, 'owner_inactive');
    }

    if (version.secretBackend === SecretBackend.legacy_encrypted) {
      return this.deny(context, 'legacy_backend_not_resolvable');
    }
    const backend = version.secretBackend as SecretBackendId;
    if (!(CREDENTIAL_PROVIDER_IDS as readonly string[]).includes(policy.providerId)) {
      return this.deny(context, 'invalid_request');
    }
    const store = this.deps.secretStores.get(backend);
    if (!store || !store.available) {
      return this.denyUnavailable(context, 'backend_unavailable');
    }

    const bypassCache = request.bypassCache === true || policy.securitySensitive;
    const cacheKey = `${version.id}:${backend}:${version.externalReference}:${version.externalVersion}`;
    let value: string | undefined;
    if (!bypassCache) {
      const cached = this.cache.get(cacheKey);
      if (cached && cached.expiresAt > this.now()) value = cached.value;
    }

    if (value === undefined) {
      try {
        const resolved = await store.access({
          backend,
          externalReference: version.externalReference,
          version: version.externalVersion,
          // Additive operation binding: the store can verify that the
          // reference it was asked to read belongs to the owner, provider and
          // purpose the resolver just authorized. It is evidence, not a
          // second authority: the PostgreSQL tuple above remains the source.
          authorization: {
            ownerKey: ownerKey(request.owner),
            providerId: policy.providerId,
            purpose: policy.purpose,
            operation: request.operation,
            correlationId: request.correlationId,
          },
        });
        value = resolved.value;
        this.cache.set(cacheKey, {
          value: resolved.value,
          expiresAt: this.now() + this.cacheTtlMs,
        });
      } catch (error) {
        if (error instanceof SecretStoreError) {
          return this.denyUnavailable(context, `store:${error.code}`);
        }
        return this.denyUnavailable(context, 'secret_unavailable');
      }
    }

    const requestedDeadline = request.deadlineMs ?? this.maxLeaseMs;
    const leaseMs = Math.max(1, Math.min(requestedDeadline, this.maxLeaseMs));
    const expiresAt = new Date(this.now() + leaseMs);

    // Revocation and owner deactivation are authoritative in PostgreSQL. They
    // may commit while the secret store is resolving, so the boundary is
    // revalidated AFTER the await and before any value is delivered.
    const revalidated = await this.revalidateVersion(
      credential.id,
      version.id,
      policy.credentialKinds,
    );
    if (revalidated.kind !== 'active') {
      this.cache.delete(cacheKey);
      return this.deny(
        context,
        revalidated.kind === 'kind_mismatch' ? 'credential_kind_not_allowed' : 'version_not_active',
      );
    }
    if (!(await this.revalidateOwner(request.owner))) {
      this.cache.delete(cacheKey);
      return this.deny(context, 'owner_inactive');
    }

    await this.audit(context, {
      referenceId: credential.id,
      version: version.version,
      result: 'resolved',
    });

    return new CredentialLease(value, {
      referenceId: credential.id,
      version: version.version,
      providerId: policy.providerId,
      purpose: policy.purpose,
      operation: request.operation,
      owner: request.owner,
      correlationId: request.correlationId,
      expiresAt,
    });
  }

  /** Drops cached material. The next resolution still revalidates in PostgreSQL. */
  invalidateReference(referenceId: string): void {
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(`${referenceId}:`)) this.cache.delete(key);
    }
  }

  clearCache(): void {
    this.cache.clear();
  }

  private async revalidateOwner(owner: CredentialOwner): Promise<boolean> {
    switch (owner.scope) {
      case 'platform':
        return true;
      case 'tenant': {
        const tenant = await this.deps.prisma.tenant.findFirst({
          where: { id: owner.tenantId },
          select: { id: true, status: true },
        });
        return tenant?.status === 'active';
      }
      case 'line': {
        const line = await this.deps.prisma.communicationLine.findFirst({
          where: { id: owner.lineId, tenantId: owner.tenantId },
          select: { id: true, isActive: true },
        });
        return line?.isActive === true;
      }
    }
  }

  /**
   * Re-reads the exact version after the secret store await. It also rechecks
   * the persisted kind so a concurrent metadata change cannot deliver a secret
   * to an operation that no longer accepts its kind.
   */
  private async revalidateVersion(
    credentialId: string,
    versionId: string,
    allowedKinds: readonly CredentialKind[],
  ): Promise<{ kind: 'active' } | { kind: 'inactive' } | { kind: 'kind_mismatch' }> {
    const credential = await this.deps.prisma.providerCredential.findFirst({
      where: { id: credentialId },
      select: {
        credentialKind: true,
        versions: {
          where: { id: versionId },
          take: 1,
          select: { state: true, revokedAt: true, retiredAt: true },
        },
      },
    });
    const version = credential?.versions[0];
    if (
      version?.state !== CredentialVersionState.active ||
      version.revokedAt !== null ||
      version.retiredAt !== null
    ) {
      return { kind: 'inactive' };
    }
    if (
      !credential ||
      !isCredentialKind(credential.credentialKind) ||
      !allowedKinds.includes(credential.credentialKind)
    ) {
      return { kind: 'kind_mismatch' };
    }
    return { kind: 'active' };
  }

  private async deny(
    context: AuditContext,
    reason: CredentialDenialReason,
  ): Promise<never> {
    await this.audit(context, { referenceId: null, version: null, result: 'denied', reason });
    throw new CredentialResolutionError(reason, `Credential resolution denied: ${reason}`);
  }

  private async denyUnavailable(
    context: AuditContext,
    reason: string,
  ): Promise<never> {
    await this.audit(context, { referenceId: null, version: null, result: 'unavailable', reason });
    throw new CredentialResolutionError('backend_unavailable', 'Credential backend unavailable');
  }

  private async audit(
    context: AuditContext,
    input: {
      referenceId: string | null;
      version: number | null;
      result: CredentialResolutionResult;
      reason?: string;
    },
  ): Promise<void> {
    const columns = ownerColumns(context.owner);
    const event: CredentialResolutionAuditEvent = {
      event: 'credential.resolution',
      referenceId: input.referenceId,
      version: input.version,
      ownerScope: context.owner.scope,
      tenantId: columns.tenantId,
      lineId: columns.lineId,
      providerId: context.providerId,
      purpose: context.purpose,
      operation: context.operation,
      principalKind: context.principal.kind,
      principalId: context.principal.id,
      correlationId: context.correlationId,
      result: input.result,
      ...(input.reason === undefined ? {} : { reason: input.reason.slice(0, 100) }),
      timestamp: new Date(this.now()).toISOString(),
    };
    await this.deps.audit.record(event);
  }
}

interface AuditContext {
  readonly owner: CredentialOwner;
  readonly providerId: string;
  readonly purpose: string;
  readonly operation: string;
  readonly principal: CredentialPrincipal;
  readonly correlationId: string;
}
