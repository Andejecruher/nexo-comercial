/**
 * Phase 2.8F.1 - durable credential lifecycle.
 *
 * States: registered -> verified -> active -> suspended -> active
 *                                \-> revoked -> retired
 *         active -> retired / revoked ; suspended -> revoked / retired
 *
 * Revoked is terminal evidence: it can only move to retired. Reactivation is
 * physically rejected by migration 102, not only by this service.
 *
 * Distributed honesty: PostgreSQL and the SecretStore are separate systems and
 * there is no atomic commit across them. The value is prepared/verified in the
 * store first; the database transition then commits. A crash between the two
 * leaves the previous active version in place and the new version verified,
 * which is recoverable by replaying the same rotation with the same version id.
 * No external secret is created, rotated or deleted by this service.
 */

import {
  CredentialLifecycleEventType,
  CredentialPrincipalKind as PrismaPrincipalKind,
  CredentialPurpose,
  CredentialVersionState,
  Prisma,
  PrismaClient,
  SecretBackend,
} from '@prisma/client';
import {
  CREDENTIAL_PERMISSIONS,
  CredentialKind,
  CredentialProviderId,
  CredentialPurposeKey,
  isCredentialKind,
  isCredentialProviderId,
  isCredentialPurpose,
} from './credential-catalog';
import { CredentialOwner, ownerColumns, ownerKey } from './credential-ownership';
import {
  CredentialAuditSink,
  CredentialLifecycleAuditAction,
  CredentialLifecycleAuditEvent,
} from './credential-audit';
import {
  CredentialAdministrationAction,
  CredentialAuthorizationPort,
  CredentialPrincipal,
} from './credential-authorization';
import { CredentialGateRegistry } from './credential-gate';
import { CredentialLifecycleError } from './credential-errors';
import {
  SecretBackendId,
  assertLogicalSecretReference,
  SecretStoreError,
} from './secret-store.port';
import { SecretStoreRegistry } from './secret-store.registry';

export interface CredentialLifecycleDependencies {
  readonly prisma: PrismaClient;
  readonly secretStores: SecretStoreRegistry;
  readonly gates: CredentialGateRegistry;
  readonly authorization: CredentialAuthorizationPort;
  readonly audit: CredentialAuditSink;
  readonly now?: () => Date;
}

export interface CredentialActorContext {
  readonly actor: CredentialPrincipal;
  readonly correlationId: string;
}

export interface RegisterCredentialInput extends CredentialActorContext {
  readonly owner: CredentialOwner;
  readonly providerId: CredentialProviderId;
  readonly purpose: CredentialPurposeKey;
  readonly credentialKind: CredentialKind;
  readonly secretBackend: SecretBackendId;
  readonly externalReference: string;
  /** Exact store version. Defaults to 1; "latest" is never implied. */
  readonly externalVersion?: number;
  readonly policyDigest?: string;
}

export interface RegisteredCredentialVersion {
  readonly credentialId: string;
  readonly versionId: string;
  readonly version: number;
}

const PROVIDER_MAP: Record<CredentialProviderId, string> = {
  meta_whatsapp: 'meta_whatsapp',
  openai: 'openai',
  anthropic: 'anthropic',
  nvidia: 'nvidia',
  google_document_ai: 'google_document_ai',
  google_cloud_storage: 'google_cloud_storage',
  google_drive: 'google_drive',
  smtp: 'smtp',
  gcp_pubsub: 'gcp_pubsub',
  gcp_cloud_tasks: 'gcp_cloud_tasks',
  multicotizador: 'multicotizador',
  browser_session: 'browser_session',
};

export class CredentialLifecycleService {
  private readonly now: () => Date;

  constructor(private readonly deps: CredentialLifecycleDependencies) {
    this.now = deps.now ?? (() => new Date());
  }

  async register(input: RegisterCredentialInput): Promise<RegisteredCredentialVersion> {
    this.assertCommon(input.correlationId, input.actor);
    if (
      !isCredentialProviderId(input.providerId) ||
      !isCredentialPurpose(input.purpose) ||
      !isCredentialKind(input.credentialKind)
    ) {
      throw new CredentialLifecycleError('invalid_reference', 'Unknown provider, purpose or kind');
    }
    assertLogicalSecretReference(input.externalReference);
    const externalVersion = input.externalVersion ?? 1;
    if (!Number.isInteger(externalVersion) || externalVersion < 1) {
      throw new CredentialLifecycleError('invalid_reference', 'externalVersion must be a positive integer');
    }
    if (input.policyDigest !== undefined && !/^[0-9a-f]{64}$/.test(input.policyDigest)) {
      throw new CredentialLifecycleError('invalid_reference', 'policyDigest must be 64 hex chars');
    }
    await this.authorize(input, 'register', CREDENTIAL_PERMISSIONS.manage);
    this.requireGate('provider_credentials.rotation');

    const columns = ownerColumns(input.owner);
    const correlationId = assertUuid(input.correlationId);

    try {
      return await this.deps.prisma.$transaction(async (tx) => {
        let credential = await tx.providerCredential.findFirst({
          where: {
            ownerScope: columns.ownerScope,
            tenantId: columns.tenantId,
            lineId: columns.lineId,
            providerId: PROVIDER_MAP[input.providerId],
            purpose: input.purpose as CredentialPurpose,
          },
          select: { id: true },
        });
        if (!credential) {
          credential = await tx.providerCredential.create({
            data: {
              ownerScope: columns.ownerScope,
              tenantId: columns.tenantId,
              lineId: columns.lineId,
              providerId: PROVIDER_MAP[input.providerId],
              purpose: input.purpose as CredentialPurpose,
              credentialKind: input.credentialKind,
              createdByPrincipalKind: input.actor.kind as PrismaPrincipalKind,
              createdBy: input.actor.id,
            },
            select: { id: true },
          });
        }

        const last = await tx.providerCredentialVersion.findFirst({
          where: { credentialId: credential.id },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        const version = (last?.version ?? 0) + 1;

        const created = await tx.providerCredentialVersion.create({
          data: {
            credentialId: credential.id,
            version,
            secretBackend: input.secretBackend as SecretBackend,
            externalReference: input.externalReference,
            externalVersion,
            state: CredentialVersionState.registered,
            policyDigest: input.policyDigest ?? null,
            correlationId,
            createdByPrincipalKind: input.actor.kind as PrismaPrincipalKind,
            createdBy: input.actor.id,
          },
          select: { id: true },
        });

        await tx.credentialLifecycleEvent.create({
          data: {
            credentialId: credential.id,
            versionId: created.id,
            eventType: CredentialLifecycleEventType.registered,
            toState: CredentialVersionState.registered,
            actorPrincipalKind: input.actor.kind as PrismaPrincipalKind,
            actor: input.actor.id,
            correlationId,
          },
        });

        return { credentialId: credential.id, versionId: created.id, version };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CredentialLifecycleError('conflict', 'Concurrent credential registration');
      }
      throw error;
    }
  }

  /** Non-destructive verification that the referenced secret exists and is enabled. */
  async verify(versionId: string, context: CredentialActorContext): Promise<void> {
    this.assertCommon(context.correlationId, context.actor);
    const version = await this.loadVersion(versionId);
    await this.authorizeOwner(version.credential.owner, context, 'verify', CREDENTIAL_PERMISSIONS.manage);
    this.requireGate('provider_credentials.rotation');

    if (version.state === CredentialVersionState.verified) return;
    if (version.state !== CredentialVersionState.registered) {
      throw new CredentialLifecycleError('invalid_state', 'Only a registered version can be verified');
    }
    if (version.secretBackend === SecretBackend.legacy_encrypted) {
      throw new CredentialLifecycleError('invalid_reference', 'Legacy backend is not verifiable here');
    }
    const store = this.deps.secretStores.get(version.secretBackend as SecretBackendId);
    if (!store || !store.available) {
      throw new CredentialLifecycleError('backend_unavailable', 'Secret backend unavailable');
    }
    try {
      const descriptor = await store.describe({
        backend: store.backend,
        externalReference: version.externalReference,
        version: version.externalVersion,
        authorization: {
          ownerKey: ownerKey(version.credential.owner),
          providerId: version.credential.providerId,
          purpose: version.credential.purpose,
          operation: 'credential.verify',
          correlationId: context.correlationId,
        },
      });
      if (descriptor.status !== 'enabled') {
        throw new CredentialLifecycleError('invalid_state', 'Secret version is not enabled');
      }
    } catch (error) {
      if (error instanceof SecretStoreError) {
        throw new CredentialLifecycleError('invalid_reference', `Secret verification failed: ${error.code}`);
      }
      throw error;
    }

    await this.transition({
      versionId,
      expected: CredentialVersionState.registered,
      next: CredentialVersionState.verified,
      actor: context.actor,
      correlationId: context.correlationId,
      eventType: CredentialLifecycleEventType.verified,
      auditAction: 'verified',
    });
  }

  async activate(versionId: string, context: CredentialActorContext): Promise<void> {
    this.assertCommon(context.correlationId, context.actor);
    const version = await this.loadVersion(versionId);
    await this.authorizeOwner(version.credential.owner, context, 'activate', CREDENTIAL_PERMISSIONS.manage);
    this.requireGate('provider_credentials.rotation');

    await this.deps.prisma.$transaction(async (tx) => {
      await lockCredential(tx, version.credentialId);
      const current = await tx.providerCredentialVersion.findUniqueOrThrow({
        where: { id: versionId },
        select: { state: true, version: true, credentialId: true },
      });
      if (current.state === CredentialVersionState.active) return;
      if (current.state !== CredentialVersionState.verified) {
        throw new CredentialLifecycleError('invalid_state', 'Only a verified version can be activated');
      }
      const active = await tx.providerCredentialVersion.findFirst({
        where: { credentialId: version.credentialId, state: CredentialVersionState.active },
        select: { id: true },
      });
      if (active) {
        throw new CredentialLifecycleError('conflict', 'Another version is already active');
      }
      const updated = await tx.providerCredentialVersion.updateMany({
        where: { id: versionId, state: CredentialVersionState.verified },
        data: {
          state: CredentialVersionState.active,
          activatedAt: this.now(),
          suspendedAt: null,
          stateReason: null,
        },
      });
      if (updated.count !== 1) {
        throw new CredentialLifecycleError('conflict', 'Concurrent activation');
      }
      await tx.credentialLifecycleEvent.create({
        data: {
          credentialId: version.credentialId,
          versionId,
          eventType: CredentialLifecycleEventType.activated,
          fromState: CredentialVersionState.verified,
          toState: CredentialVersionState.active,
          actorPrincipalKind: context.actor.kind as PrismaPrincipalKind,
          actor: context.actor.id,
          correlationId: assertUuid(context.correlationId),
        },
      });
    });
    await this.auditLifecycle(
      version.credential.owner,
      { credentialId: version.credentialId, versionId: version.id, version: version.version, providerId: version.credential.providerId, purpose: version.credential.purpose },
      context,
      'activated',
      'succeeded',
    );
  }

  /**
   * Activates an already verified new version and revokes the previous active
   * one in one PostgreSQL transaction. Replaying the same version id after a
   * committed rotation is a no-op.
   */
  async rotate(
    credentialId: string,
    newVersionId: string,
    context: CredentialActorContext,
  ): Promise<void> {
    this.assertCommon(context.correlationId, context.actor);
    const newVersion = await this.loadVersion(newVersionId);
    if (newVersion.credentialId !== credentialId) {
      throw new CredentialLifecycleError('invalid_reference', 'Version does not belong to credential');
    }
    await this.authorizeOwner(newVersion.credential.owner, context, 'rotate', CREDENTIAL_PERMISSIONS.rotate);
    this.requireGate('provider_credentials.rotation');

    await this.deps.prisma.$transaction(async (tx) => {
      await lockCredential(tx, credentialId);
      const target = await tx.providerCredentialVersion.findUniqueOrThrow({
        where: { id: newVersionId },
        select: { state: true, version: true },
      });
      if (target.state === CredentialVersionState.active) return;
      if (target.state !== CredentialVersionState.verified) {
        throw new CredentialLifecycleError('invalid_state', 'New version must be verified');
      }
      const previous = await tx.providerCredentialVersion.findFirst({
        where: { credentialId, state: CredentialVersionState.active },
        select: { id: true, version: true },
      });
      if (previous) {
        const revoked = await tx.providerCredentialVersion.updateMany({
          where: { id: previous.id, state: CredentialVersionState.active },
          data: {
            state: CredentialVersionState.revoked,
            revokedAt: this.now(),
            stateReason: 'rotated',
          },
        });
        if (revoked.count !== 1) {
          throw new CredentialLifecycleError('conflict', 'Concurrent rotation');
        }
        await tx.credentialLifecycleEvent.create({
          data: {
            credentialId,
            versionId: previous.id,
            eventType: CredentialLifecycleEventType.revoked,
            fromState: CredentialVersionState.active,
            toState: CredentialVersionState.revoked,
            actorPrincipalKind: context.actor.kind as PrismaPrincipalKind,
            actor: context.actor.id,
            correlationId: assertUuid(context.correlationId),
            reason: 'rotated',
          },
        });
      }
      const activated = await tx.providerCredentialVersion.updateMany({
        where: { id: newVersionId, state: CredentialVersionState.verified },
        data: {
          state: CredentialVersionState.active,
          activatedAt: this.now(),
          stateReason: null,
        },
      });
      if (activated.count !== 1) {
        throw new CredentialLifecycleError('conflict', 'Concurrent rotation activation');
      }
      await tx.credentialLifecycleEvent.create({
        data: {
          credentialId,
          versionId: newVersionId,
          eventType: CredentialLifecycleEventType.rotated,
          fromState: CredentialVersionState.verified,
          toState: CredentialVersionState.active,
          actorPrincipalKind: context.actor.kind as PrismaPrincipalKind,
          actor: context.actor.id,
          correlationId: assertUuid(context.correlationId),
          reason: previous ? `from:${previous.version}` : undefined,
        },
      });
    });
    await this.auditLifecycle(
      newVersion.credential.owner,
      { credentialId: newVersion.credentialId, versionId: newVersion.id, version: newVersion.version, providerId: newVersion.credential.providerId, purpose: newVersion.credential.purpose },
      context,
      'rotated',
      'succeeded',
    );
  }

  async suspend(versionId: string, context: CredentialActorContext, reason: string): Promise<void> {
    this.assertCommon(context.correlationId, context.actor);
    const version = await this.loadVersion(versionId);
    await this.authorizeOwner(version.credential.owner, context, 'suspend', CREDENTIAL_PERMISSIONS.manage);
    this.requireGate('provider_credentials.revocation');
    await this.transition({
      versionId,
      expected: CredentialVersionState.active,
      next: CredentialVersionState.suspended,
      actor: context.actor,
      correlationId: context.correlationId,
      eventType: CredentialLifecycleEventType.suspended,
      auditAction: 'suspended',
      reason,
      extra: { suspendedAt: this.now(), stateReason: reason },
    });
  }

  async resume(versionId: string, context: CredentialActorContext): Promise<void> {
    this.assertCommon(context.correlationId, context.actor);
    const version = await this.loadVersion(versionId);
    await this.authorizeOwner(version.credential.owner, context, 'resume', CREDENTIAL_PERMISSIONS.manage);
    this.requireGate('provider_credentials.revocation');
    await this.transition({
      versionId,
      expected: CredentialVersionState.suspended,
      next: CredentialVersionState.active,
      actor: context.actor,
      correlationId: context.correlationId,
      eventType: CredentialLifecycleEventType.resumed,
      auditAction: 'resumed',
      extra: { suspendedAt: null, stateReason: null },
    });
  }

  /** Authoritative revocation. It stops future resolutions, never an effect already sent. */
  async revoke(versionId: string, context: CredentialActorContext, reason: string): Promise<void> {
    this.assertCommon(context.correlationId, context.actor);
    const version = await this.loadVersion(versionId);
    await this.authorizeOwner(version.credential.owner, context, 'revoke', CREDENTIAL_PERMISSIONS.revoke);
    this.requireGate('provider_credentials.revocation');

    const current = version.state;
    if (current === CredentialVersionState.revoked || current === CredentialVersionState.retired) return;
    if (
      current !== CredentialVersionState.active &&
      current !== CredentialVersionState.suspended &&
      current !== CredentialVersionState.verified &&
      current !== CredentialVersionState.registered
    ) {
      throw new CredentialLifecycleError('invalid_state', 'Version cannot be revoked from this state');
    }

    await this.deps.prisma.$transaction(async (tx) => {
      const updated = await tx.providerCredentialVersion.updateMany({
        where: { id: versionId, state: current },
        data: {
          state: CredentialVersionState.revoked,
          revokedAt: this.now(),
          stateReason: reason.slice(0, 100),
        },
      });
      if (updated.count !== 1) {
        throw new CredentialLifecycleError('conflict', 'Concurrent revocation');
      }
      await tx.credentialLifecycleEvent.create({
        data: {
          credentialId: version.credentialId,
          versionId,
          eventType: CredentialLifecycleEventType.revoked,
          fromState: current,
          toState: CredentialVersionState.revoked,
          actorPrincipalKind: context.actor.kind as PrismaPrincipalKind,
          actor: context.actor.id,
          correlationId: assertUuid(context.correlationId),
          reason: reason.slice(0, 100),
        },
      });
    });
    await this.auditLifecycle(
      version.credential.owner,
      { credentialId: version.credentialId, versionId: version.id, version: version.version, providerId: version.credential.providerId, purpose: version.credential.purpose },
      context,
      'revoked',
      'succeeded',
      reason,
    );
  }

  async retire(versionId: string, context: CredentialActorContext): Promise<void> {
    this.assertCommon(context.correlationId, context.actor);
    const version = await this.loadVersion(versionId);
    await this.authorizeOwner(version.credential.owner, context, 'retire', CREDENTIAL_PERMISSIONS.manage);
    this.requireGate('provider_credentials.revocation');
    await this.transition({
      versionId,
      expected: CredentialVersionState.revoked,
      next: CredentialVersionState.retired,
      actor: context.actor,
      correlationId: context.correlationId,
      eventType: CredentialLifecycleEventType.retired,
      auditAction: 'retired',
      extra: { retiredAt: this.now() },
    });
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  private async transition(input: {
    versionId: string;
    expected: CredentialVersionState;
    next: CredentialVersionState;
    actor: CredentialPrincipal;
    correlationId: string;
    eventType: CredentialLifecycleEventType;
    auditAction: CredentialLifecycleAuditAction;
    reason?: string;
    extra?: Prisma.ProviderCredentialVersionUpdateManyMutationInput;
  }): Promise<void> {
    const version = await this.loadVersion(input.versionId);
    // The state change and its evidence commit together or not at all.
    await this.deps.prisma.$transaction(async (tx) => {
      const updated = await tx.providerCredentialVersion.updateMany({
        where: { id: input.versionId, state: input.expected },
        data: { state: input.next, ...(input.extra ?? {}) },
      });
      if (updated.count !== 1) {
        throw new CredentialLifecycleError('conflict', 'Concurrent lifecycle transition');
      }
      await tx.credentialLifecycleEvent.create({
        data: {
          credentialId: version.credentialId,
          versionId: input.versionId,
          eventType: input.eventType,
          fromState: input.expected,
          toState: input.next,
          actorPrincipalKind: input.actor.kind as PrismaPrincipalKind,
          actor: input.actor.id,
          correlationId: assertUuid(input.correlationId),
          reason: input.reason?.slice(0, 100),
        },
      });
    });
    await this.auditLifecycle(
      version.credential.owner,
      { credentialId: version.credentialId, versionId: version.id, version: version.version, providerId: version.credential.providerId, purpose: version.credential.purpose },
      { actor: input.actor, correlationId: input.correlationId },
      input.auditAction,
      'succeeded',
      input.reason,
    );
  }

  private async loadVersion(versionId: string) {
    const version = await this.deps.prisma.providerCredentialVersion.findUnique({
      where: { id: versionId },
      select: {
        id: true,
        credentialId: true,
        version: true,
        state: true,
        secretBackend: true,
        externalReference: true,
        externalVersion: true,
        credential: {
          select: {
            id: true,
            ownerScope: true,
            tenantId: true,
            lineId: true,
            providerId: true,
            purpose: true,
          },
        },
      },
    });
    if (!version) throw new CredentialLifecycleError('not_found', 'Credential version not found');
    return {
      ...version,
      credential: {
        ...version.credential,
        owner: ownerFromColumns(version.credential),
      },
    };
  }

  private async authorizeOwner(
    owner: CredentialOwner,
    context: CredentialActorContext,
    action: CredentialAdministrationAction,
    permission: string,
  ): Promise<void> {
    const decision = await this.deps.authorization.authorize({
      principal: context.actor,
      owner,
      permission,
      action,
      correlationId: context.correlationId,
    });
    if (!decision.authorized) {
      throw new CredentialLifecycleError('unauthorized', `Credential ${action} is not authorized`);
    }
  }

  private async authorize(
    input: RegisterCredentialInput,
    action: CredentialAdministrationAction,
    permission: string,
  ): Promise<void> {
    const decision = await this.deps.authorization.authorize({
      principal: input.actor,
      owner: input.owner,
      permission,
      action,
      correlationId: input.correlationId,
    });
    if (!decision.authorized) {
      throw new CredentialLifecycleError('unauthorized', `Credential ${action} is not authorized`);
    }
  }

  private requireGate(key: 'provider_credentials.rotation' | 'provider_credentials.revocation'): void {
    if (!this.deps.gates.isEnabled(key)) {
      throw new CredentialLifecycleError('unauthorized', `Credential gate ${key} is disabled`);
    }
  }

  private assertCommon(correlationId: string, actor: CredentialPrincipal): void {
    if (!correlationId || !actor.id) {
      throw new CredentialLifecycleError('invalid_reference', 'Actor and correlation id are required');
    }
  }

  private async auditLifecycle(
    owner: CredentialOwner,
    version: {
      credentialId: string;
      versionId: string;
      version: number;
      providerId: string;
      purpose: string;
    },
    context: CredentialActorContext,
    action: CredentialLifecycleAuditAction,
    result: 'succeeded' | 'denied' | 'failed',
    reason?: string,
  ): Promise<void> {
    const columns = ownerColumns(owner);
    const event: CredentialLifecycleAuditEvent = {
      event: 'credential.lifecycle',
      credentialId: version.credentialId,
      versionId: version.versionId,
      version: version.version,
      ownerScope: owner.scope,
      tenantId: columns.tenantId,
      lineId: columns.lineId,
      providerId: version.providerId,
      purpose: version.purpose,
      action,
      principalKind: context.actor.kind,
      principalId: context.actor.id,
      correlationId: context.correlationId,
      result,
      ...(reason === undefined ? {} : { reason: reason.slice(0, 100) }),
      timestamp: this.now().toISOString(),
    };
    await this.deps.audit.record(event);
  }
}

function ownerFromColumns(columns: {
  ownerScope: string;
  tenantId: string | null;
  lineId: string | null;
}): CredentialOwner {
  if (columns.ownerScope === 'platform') return { scope: 'platform' };
  if (columns.ownerScope === 'line' && columns.tenantId && columns.lineId) {
    return { scope: 'line', tenantId: columns.tenantId, lineId: columns.lineId };
  }
  if (columns.tenantId) return { scope: 'tenant', tenantId: columns.tenantId };
  // A row that violates owner coherence is not silently reinterpreted.
  throw new CredentialLifecycleError('invalid_reference', 'Incoherent credential owner');
}

async function lockCredential(tx: Prisma.TransactionClient, credentialId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM provider_credentials WHERE id = ${credentialId}::uuid FOR UPDATE`;
}

function assertUuid(value: string): string {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuid.test(value)) {
    throw new CredentialLifecycleError('invalid_reference', 'correlationId must be a UUID');
  }
  return value;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
