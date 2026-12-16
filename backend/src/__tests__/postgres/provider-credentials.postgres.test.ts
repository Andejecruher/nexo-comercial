import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import {
  CredentialVersionState,
  PrismaClient,
  SecretBackend,
  TenantStatus,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import type { PrismaService } from '../../services/prisma.service';
import { CredentialResolver } from '../../services/credentials/credential-resolver';
import { CredentialLifecycleService } from '../../services/credentials/credential-lifecycle.service';
import { FakeSecretStore } from '../../services/credentials/fake-secret-store';
import { createSecretStoreRegistry } from '../../services/credentials/secret-store.registry';
import { StaticCredentialGateRegistry } from '../../services/credentials/credential-gate';
import { FixedCredentialAuthorization } from '../../services/credentials/credential-authorization';
import { RecordingCredentialAuditSink } from '../../services/credentials/credential-audit';
import type { CredentialOwner } from '../../services/credentials/credential-ownership';

/**
 * Phase 2.8F.1 - real PostgreSQL evidence.
 *
 * Two tenants, three real communication lines and synthetic secrets in the fake
 * backend. Exercises composite ownership FKs, CHECKs, single-active-version,
 * terminal revocation, append-only evidence, concurrent activation, rotation,
 * revocation and cache non-revival. No provider is contacted.
 */

const admin = new PrismaClient();
const database = `nexo_credentials_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let db2: PrismaClient;
let url: URL;

let tenantA: string;
let tenantB: string;
let lineA1: string;
let lineA2: string;
let lineB: string;

const PRINCIPAL = { kind: 'user' as const, id: 'admin-1' };
const SENTINEL = 'SYNTHETIC_SENTINEL_credential_value_7c1f';
const REF_V1 = 'fake://tenant-a/meta-token';
const REF_V2 = 'fake://tenant-a/meta-token-v2';

async function makeTenant(name: string): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name,
      slug: `${name}-${randomUUID()}`,
      contactEmail: `${name}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  return tenant.id;
}

async function makeLine(tenantId: string, name: string): Promise<string> {
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `line-${name}-${randomUUID()}`,
      displayName: name,
      isDefault: false,
    },
  });
  return line.id;
}

function dependencies(client: PrismaClient, fake: FakeSecretStore, audit: RecordingCredentialAuditSink) {
  const ownerA: CredentialOwner = { scope: 'line', tenantId: tenantA, lineId: lineA1 };
  const authorization = new FixedCredentialAuthorization();
  const ownerKey = `line:${tenantA}:${lineA1}`;
  // Same-tenant sibling line: authorized, but it owns no credential.
  authorization.grant({
    principalId: PRINCIPAL.id,
    permission: 'tenant.providers.credentials.read',
    ownerKey: `line:${tenantA}:${lineA2}`,
  });
  for (const permission of [
    'tenant.providers.credentials.read',
    'tenant.providers.credentials.manage',
    'tenant.providers.credentials.rotate',
    'tenant.providers.credentials.revoke',
  ]) {
    authorization.grant({ principalId: PRINCIPAL.id, permission, ownerKey });
  }
  const gates = new StaticCredentialGateRegistry([
    'provider_credentials.private_resolution',
    'provider_credentials.platform_resolution',
    'provider_credentials.rotation',
    'provider_credentials.revocation',
  ]);
  const secretStores = createSecretStoreRegistry([fake]);
  const lifecycle = new CredentialLifecycleService({
    prisma: client,
    secretStores,
    gates,
    authorization,
    audit,
  });
  const resolver = new CredentialResolver({
    prisma: client as unknown as PrismaService,
    secretStores,
    gates,
    authorization,
    audit,
  });
  return { lifecycle, resolver, ownerA, authorization };
}

function resolveInput(owner: CredentialOwner) {
  return {
    operation: 'meta.messaging.send' as const,
    owner,
    principal: PRINCIPAL,
    resource:
      owner.scope === 'line'
        ? { kind: 'communication_line', id: owner.lineId }
        : owner.scope === 'tenant'
          ? { kind: 'tenant', id: owner.tenantId }
          : { kind: 'platform', id: 'platform' },
    correlationId: randomUUID(),
  };
}

beforeAll(async () => {
  url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  db2 = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  tenantA = await makeTenant('tenant-a');
  tenantB = await makeTenant('tenant-b');
  lineA1 = await makeLine(tenantA, 'line-a1');
  lineA2 = await makeLine(tenantA, 'line-a2');
  lineB = await makeLine(tenantB, 'line-b');
}, 120_000);

afterAll(async () => {
  await db?.$disconnect();
  await db2?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
}, 60_000);

describe('physical ownership and integrity', () => {
  it('rejects a line credential whose line belongs to another tenant', async () => {
    await expect(
      db.providerCredential.create({
        data: {
          ownerScope: 'line',
          tenantId: tenantA,
          lineId: lineB,
          providerId: 'meta_whatsapp',
          purpose: 'messaging',
          credentialKind: 'access_token',
          createdByPrincipalKind: 'user',
          createdBy: 'admin-1',
        },
      }),
    ).rejects.toBeTruthy();
  });

  it('rejects incoherent owner scopes', async () => {
    await expect(
      db.providerCredential.create({
        data: {
          ownerScope: 'platform',
          tenantId: tenantA,
          providerId: 'openai',
          purpose: 'llm',
          credentialKind: 'api_key',
          createdByPrincipalKind: 'user',
          createdBy: 'admin-1',
        },
      }),
    ).rejects.toBeTruthy();
    await expect(
      db.providerCredential.create({
        data: {
          ownerScope: 'tenant',
          tenantId: tenantA,
          lineId: lineA1,
          providerId: 'openai',
          purpose: 'llm',
          credentialKind: 'api_key',
          createdByPrincipalKind: 'user',
          createdBy: 'admin-1',
        },
      }),
    ).rejects.toBeTruthy();
  });

  it('enforces one identity per exact owner tuple, including platform NULLs', async () => {
    const data = {
      ownerScope: 'platform' as const,
      providerId: 'openai',
      purpose: 'llm' as const,
      credentialKind: 'api_key',
      createdByPrincipalKind: 'user' as const,
      createdBy: 'admin-1',
    };
    await db.providerCredential.create({ data });
    await expect(db.providerCredential.create({ data })).rejects.toBeTruthy();
  });

  it('allows at most one active version and forbids reactivating a revoked one', async () => {
    const credential = await db.providerCredential.create({
      data: {
        ownerScope: 'tenant',
        tenantId: tenantA,
        providerId: 'multicotizador',
        purpose: 'quotation',
        credentialKind: 'api_key',
        createdByPrincipalKind: 'user',
        createdBy: 'admin-1',
      },
    });
    const base = {
      credentialId: credential.id,
      secretBackend: SecretBackend.fake,
      externalReference: 'fake://tenant-a/quotation',
      correlationId: randomUUID(),
      createdByPrincipalKind: 'user' as const,
      createdBy: 'admin-1',
    };
    const v1 = await db.providerCredentialVersion.create({
      data: { ...base, version: 1, state: CredentialVersionState.active, activatedAt: new Date() },
    });
    await expect(
      db.providerCredentialVersion.create({
        data: { ...base, version: 2, state: CredentialVersionState.active, activatedAt: new Date() },
      }),
    ).rejects.toBeTruthy();

    // Revoke is terminal evidence.
    await db.providerCredentialVersion.update({
      where: { id: v1.id },
      data: { state: CredentialVersionState.revoked, revokedAt: new Date() },
    });
    await expect(
      db.providerCredentialVersion.update({
        where: { id: v1.id },
        data: { state: CredentialVersionState.active, activatedAt: new Date() },
      }),
    ).rejects.toBeTruthy();
  });

  it('rejects secret material shaped as a reference', async () => {
    const credential = await db.providerCredential.create({
      data: {
        ownerScope: 'tenant',
        tenantId: tenantA,
        providerId: 'smtp',
        purpose: 'external_tool',
        credentialKind: 'api_key',
        createdByPrincipalKind: 'user',
        createdBy: 'admin-1',
      },
    });
    await expect(
      db.providerCredentialVersion.create({
        data: {
          credentialId: credential.id,
          version: 1,
          secretBackend: SecretBackend.fake,
          externalReference: 'fake://token=abc123',
          correlationId: randomUUID(),
          createdByPrincipalKind: 'user',
          createdBy: 'admin-1',
        },
      }),
    ).rejects.toBeTruthy();
  });

  it('keeps lifecycle evidence append-only and bound to its own credential', async () => {
    const credential = await db.providerCredential.create({
      data: {
        ownerScope: 'tenant',
        tenantId: tenantA,
        providerId: 'nvidia',
        purpose: 'llm',
        credentialKind: 'api_key',
        createdByPrincipalKind: 'user',
        createdBy: 'admin-1',
      },
    });
    const version = await db.providerCredentialVersion.create({
      data: {
        credentialId: credential.id,
        version: 1,
        secretBackend: SecretBackend.fake,
        externalReference: 'fake://tenant-a/nvidia',
        correlationId: randomUUID(),
        createdByPrincipalKind: 'user',
        createdBy: 'admin-1',
      },
    });
    const event = await db.credentialLifecycleEvent.create({
      data: {
        credentialId: credential.id,
        versionId: version.id,
        eventType: 'registered',
        toState: CredentialVersionState.registered,
        actorPrincipalKind: 'user',
        actor: 'admin-1',
        correlationId: randomUUID(),
      },
    });
    await expect(
      db.credentialLifecycleEvent.update({ where: { id: event.id }, data: { reason: 'tamper' } }),
    ).rejects.toBeTruthy();

    const other = await db.providerCredential.create({
      data: {
        ownerScope: 'tenant',
        tenantId: tenantA,
        providerId: 'anthropic',
        purpose: 'llm',
        credentialKind: 'api_key',
        createdByPrincipalKind: 'user',
        createdBy: 'admin-1',
      },
    });
    await expect(
      db.credentialLifecycleEvent.create({
        data: {
          credentialId: other.id,
          versionId: version.id,
          eventType: 'registered',
          actorPrincipalKind: 'user',
          actor: 'admin-1',
          correlationId: randomUUID(),
        },
      }),
    ).rejects.toBeTruthy();
  });
});

describe('lifecycle, resolution, rotation and revocation', () => {
  it('resolves only the exact owner, rotates and never revives a revoked version', async () => {
    const fake = new FakeSecretStore({
      [REF_V1]: { 1: { value: SENTINEL, enabled: true } },
      [REF_V2]: { 1: { value: `${SENTINEL}_v2`, enabled: true } },
    });
    const audit = new RecordingCredentialAuditSink();
    const { lifecycle, resolver, ownerA } = dependencies(db, fake, audit);

    const v1 = await lifecycle.register({
      owner: ownerA,
      providerId: 'meta_whatsapp',
      purpose: 'messaging',
      credentialKind: 'access_token',
      secretBackend: 'fake',
      externalReference: REF_V1,
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });
    await lifecycle.verify(v1.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });
    await lifecycle.activate(v1.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });

    const lease = await resolver.resolve(resolveInput(ownerA));
    await expect(lease.use(async (secret) => secret)).resolves.toBe(SENTINEL);
    lease.dispose();

    // Another line of the same tenant has no credential: no fallback.
    const foreignLineOwner: CredentialOwner = { scope: 'line', tenantId: tenantA, lineId: lineA2 };
    await expect(resolver.resolve(resolveInput(foreignLineOwner))).rejects.toMatchObject({
      reason: 'no_active_credential',
    });
    // Another tenant is denied.
    const otherTenantOwner: CredentialOwner = { scope: 'line', tenantId: tenantB, lineId: lineB };
    await expect(resolver.resolve(resolveInput(otherTenantOwner))).rejects.toMatchObject({
      reason: 'unauthorized',
    });

    // Rotation: new verified version becomes active, previous is revoked.
    const v2 = await lifecycle.register({
      owner: ownerA,
      providerId: 'meta_whatsapp',
      purpose: 'messaging',
      credentialKind: 'access_token',
      secretBackend: 'fake',
      externalReference: REF_V2,
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });
    await lifecycle.verify(v2.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });
    await lifecycle.rotate(v1.credentialId, v2.versionId, {
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });
    const rotated = await resolver.resolve(resolveInput(ownerA));
    await expect(rotated.use(async (secret) => secret)).resolves.toBe(`${SENTINEL}_v2`);
    rotated.dispose();
    expect(
      await db.providerCredentialVersion.findUniqueOrThrow({ where: { id: v1.versionId } }),
    ).toMatchObject({ state: CredentialVersionState.revoked });

    // Revocation stops future resolutions even with a warm resolver cache.
    await lifecycle.revoke(v2.versionId, { actor: PRINCIPAL, correlationId: randomUUID() }, 'compromise');
    await expect(resolver.resolve(resolveInput(ownerA))).rejects.toMatchObject({
      reason: 'no_active_credential',
    });

    // The sentinel value was never persisted or audited.
    const versions = await db.providerCredentialVersion.findMany();
    const events = await db.credentialLifecycleEvent.findMany();
    expect(JSON.stringify(versions)).not.toContain(SENTINEL);
    expect(JSON.stringify(events)).not.toContain(SENTINEL);
    expect(JSON.stringify(audit.events)).not.toContain(SENTINEL);
  }, 60_000);

  it('allows exactly one of two concurrent activations', async () => {
    const fake = new FakeSecretStore({
      [REF_V1]: { 1: { value: SENTINEL, enabled: true } },
    });
    const audit = new RecordingCredentialAuditSink();
    const { lifecycle, ownerA, authorization } = dependencies(db, fake, audit);

    const first = await lifecycle.register({
      owner: ownerA,
      providerId: 'multicotizador',
      purpose: 'quotation',
      credentialKind: 'api_key',
      secretBackend: 'fake',
      externalReference: REF_V1,
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });
    const second = await lifecycle.register({
      owner: ownerA,
      providerId: 'multicotizador',
      purpose: 'quotation',
      credentialKind: 'client_secret',
      secretBackend: 'fake',
      externalReference: REF_V1,
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });
    // register() reuses the identity row; versions are 1 and 2.
    expect(second.credentialId).toBe(first.credentialId);
    await lifecycle.verify(first.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });
    await lifecycle.verify(second.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });

    const lifecycle2 = new CredentialLifecycleService({
      prisma: db2,
      secretStores: createSecretStoreRegistry([fake]),
      gates: new StaticCredentialGateRegistry([
        'provider_credentials.rotation',
        'provider_credentials.revocation',
      ]),
      authorization,
      audit,
    });

    const results = await Promise.allSettled([
      lifecycle.activate(first.versionId, { actor: PRINCIPAL, correlationId: randomUUID() }),
      lifecycle2.activate(second.versionId, { actor: PRINCIPAL, correlationId: randomUUID() }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const active = await db.providerCredentialVersion.findMany({
      where: { credentialId: first.credentialId, state: CredentialVersionState.active },
    });
    expect(active).toHaveLength(1);
  }, 60_000);

  it('serializes two concurrent rotations without duplicating versions or active rows', async () => {
    const fake = new FakeSecretStore({
      [REF_V1]: { 1: { value: SENTINEL, enabled: true } },
      [REF_V2]: { 1: { value: `${SENTINEL}_v2`, enabled: true } },
    });
    const audit = new RecordingCredentialAuditSink();
    const { lifecycle, ownerA, authorization } = dependencies(db, fake, audit);

    const v1 = await lifecycle.register({
      owner: ownerA,
      providerId: 'meta_whatsapp',
      purpose: 'messaging',
      credentialKind: 'access_token',
      secretBackend: 'fake',
      externalReference: REF_V1,
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });
    await lifecycle.verify(v1.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });
    await lifecycle.activate(v1.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });

    const v2 = await lifecycle.register({
      owner: ownerA,
      providerId: 'meta_whatsapp',
      purpose: 'messaging',
      credentialKind: 'access_token',
      secretBackend: 'fake',
      externalReference: REF_V2,
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });
    const v3 = await lifecycle.register({
      owner: ownerA,
      providerId: 'meta_whatsapp',
      purpose: 'messaging',
      credentialKind: 'access_token',
      secretBackend: 'fake',
      externalReference: REF_V2,
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });
    await lifecycle.verify(v2.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });
    await lifecycle.verify(v3.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });

    const lifecycle2 = new CredentialLifecycleService({
      prisma: db2,
      secretStores: createSecretStoreRegistry([fake]),
      gates: new StaticCredentialGateRegistry([
        'provider_credentials.rotation',
        'provider_credentials.revocation',
      ]),
      authorization,
      audit,
    });

    const countBeforeRotation = await db.providerCredentialVersion.count({
      where: { credentialId: v1.credentialId },
    });
    await Promise.allSettled([
      lifecycle.rotate(v1.credentialId, v2.versionId, { actor: PRINCIPAL, correlationId: randomUUID() }),
      lifecycle2.rotate(v1.credentialId, v3.versionId, { actor: PRINCIPAL, correlationId: randomUUID() }),
    ]);

    const versions = await db.providerCredentialVersion.findMany({
      where: { credentialId: v1.credentialId },
    });
    // No rotation created a duplicate version row.
    expect(versions).toHaveLength(countBeforeRotation);
    expect(new Set(versions.map((version) => version.version)).size).toBe(versions.length);
    // Exactly one active version survives any interleaving.
    expect(versions.filter((version) => version.state === CredentialVersionState.active)).toHaveLength(1);
    // A revoked version is never reactivated by the losing rotation.
    expect(
      versions.filter(
        (version) => version.revokedAt !== null && version.state === CredentialVersionState.active,
      ),
    ).toHaveLength(0);
  }, 60_000);
});
