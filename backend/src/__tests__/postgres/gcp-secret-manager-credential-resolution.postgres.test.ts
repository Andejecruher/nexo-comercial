import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import type { PrismaService } from '../../services/prisma.service';
import { CredentialResolver } from '../../services/credentials/credential-resolver';
import { CredentialLifecycleService } from '../../services/credentials/credential-lifecycle.service';
import { createSecretStoreRegistry } from '../../services/credentials/secret-store.registry';
import { StaticCredentialGateRegistry } from '../../services/credentials/credential-gate';
import { FixedCredentialAuthorization } from '../../services/credentials/credential-authorization';
import { RecordingCredentialAuditSink } from '../../services/credentials/credential-audit';
import { CredentialOwner, ownerKey } from '../../services/credentials/credential-ownership';
import {
  GcpSecretManagerSecretStore,
  GcpSecretManagerAuditEvent,
} from '../../services/credentials/gcp-secret-manager.secret-store';
import {
  GcpAccessSecretVersionRequest,
  GcpAccessSecretVersionResponse,
  GcpCallOptions,
  GcpGetSecretVersionResponse,
  GcpSecretManagerClient,
} from '../../services/credentials/gcp-secret-manager.client';
import {
  buildGcpSecretReference,
  parseGcpSecretReference,
} from '../../services/credentials/secret-reference';
import { crc32c } from '../../services/credentials/crc32c';

/**
 * Phase 2.8F.5.3 - real PostgreSQL evidence for the GCP Secret Manager adapter.
 *
 * CredentialResolver reads persisted ownership metadata, pins the exact
 * version, calls the injected SDK boundary, verifies payload integrity and
 * revalidates revocation after the await. No GCP project is contacted.
 */

const admin = new PrismaClient();
const database = `nexo_gcp_sm_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;

const PRINCIPAL = { kind: 'user' as const, id: 'admin-1' };
const PROJECT = 'nexo-test-proj';
const SENTINEL = 'SYNTHETIC_GCP_SENTINEL_9b3d';
const SENTINEL_V2 = 'SYNTHETIC_GCP_SENTINEL_V2_1c7e';

interface GcpCall {
  readonly request: GcpAccessSecretVersionRequest;
  readonly options?: GcpCallOptions;
}

class InjectedClient implements GcpSecretManagerClient {
  readonly calls: GcpCall[] = [];
  accessHandler: (request: GcpAccessSecretVersionRequest) => Promise<[GcpAccessSecretVersionResponse]> =
    async () => [{}];
  describeHandler: (request: GcpAccessSecretVersionRequest) => Promise<[GcpGetSecretVersionResponse]> =
    async () => [{}];

  async accessSecretVersion(
    request: GcpAccessSecretVersionRequest,
    options?: GcpCallOptions,
  ): Promise<[GcpAccessSecretVersionResponse]> {
    this.calls.push({ request, options });
    return this.accessHandler(request);
  }

  async getSecretVersion(
    request: GcpAccessSecretVersionRequest,
    options?: GcpCallOptions,
  ): Promise<[GcpGetSecretVersionResponse]> {
    this.calls.push({ request, options });
    return this.describeHandler(request);
  }
}

function payload(value: string, crc = crc32c(new TextEncoder().encode(value))) {
  return { data: new TextEncoder().encode(value), dataCrc32c: crc };
}

function ok(name: string, value: string): [GcpAccessSecretVersionResponse] {
  return [{ name, payload: payload(value) }];
}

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

function reference(
  owner: CredentialOwner,
  secretId: string,
  providerId: 'meta_whatsapp' | 'openai' = 'meta_whatsapp',
  purpose: 'messaging' | 'llm' = 'messaging',
): string {
  return buildGcpSecretReference({ projectId: PROJECT, owner, providerId, purpose, secretId });
}

function dependencies(client: InjectedClient, owner: CredentialOwner) {
  const audit = new RecordingCredentialAuditSink();
  const authorization = new FixedCredentialAuthorization();
  const key = ownerKey(owner);
  for (const permission of [
    'tenant.providers.credentials.read',
    'tenant.providers.credentials.manage',
    'tenant.providers.credentials.rotate',
    'tenant.providers.credentials.revoke',
  ]) {
    authorization.grant({ principalId: PRINCIPAL.id, permission, ownerKey: key });
  }
  const gates = new StaticCredentialGateRegistry([
    'provider_credentials.private_resolution',
    'provider_credentials.platform_resolution',
    'provider_credentials.rotation',
    'provider_credentials.revocation',
  ]);
  const storeEvents: GcpSecretManagerAuditEvent[] = [];
  const store = new GcpSecretManagerSecretStore({
    client,
    config: { projectId: PROJECT, timeoutMs: 2_000, maxPayloadBytes: 4096 },
    gate: () => true,
    audit: (event) => storeEvents.push(event),
  });
  const secretStores = createSecretStoreRegistry([store]);
  const lifecycle = new CredentialLifecycleService({
    prisma: db,
    secretStores,
    gates,
    authorization,
    audit,
  });
  const resolver = new CredentialResolver({
    prisma: db as unknown as PrismaService,
    secretStores,
    gates,
    authorization,
    audit,
  });
  return { lifecycle, resolver, audit, storeEvents, authorization };
}

/** A fresh tenant + line per test: the owner tuple is a unique credential identity. */
async function freshOwner(): Promise<{ scope: 'line'; tenantId: string; lineId: string }> {
  const tenantId = await makeTenant(`tenant-${randomUUID()}`);
  const lineId = await makeLine(tenantId, 'line');
  return { scope: 'line', tenantId, lineId };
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

async function registerVerifyActivate(
  lifecycle: CredentialLifecycleService,
  input: {
    owner: CredentialOwner;
    externalReference: string;
    externalVersion: number;
  },
) {
  const registered = await lifecycle.register({
    owner: input.owner,
    providerId: 'meta_whatsapp',
    purpose: 'messaging',
    credentialKind: 'access_token',
    secretBackend: 'gcp_secret_manager',
    externalReference: input.externalReference,
    externalVersion: input.externalVersion,
    actor: PRINCIPAL,
    correlationId: randomUUID(),
  });
  await lifecycle.verify(registered.versionId, {
    actor: PRINCIPAL,
    correlationId: randomUUID(),
  });
  await lifecycle.activate(registered.versionId, {
    actor: PRINCIPAL,
    correlationId: randomUUID(),
  });
  return registered;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
}, 120_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
}, 60_000);

describe('GCP Secret Manager through CredentialResolver', () => {
  it('resolves the exact owner and version through the injected SDK', async () => {
    const owner = await freshOwner();
    const externalReference = reference(owner, 'token-a');
    const resourceName = parseGcpSecretReference(externalReference, 7).resourceName;
    const client = new InjectedClient();
    client.describeHandler = async () => [{ name: resourceName, state: 'ENABLED' }];
    client.accessHandler = async () => ok(resourceName, SENTINEL);
    const { lifecycle, resolver, audit, storeEvents } = dependencies(client, owner);

    await registerVerifyActivate(lifecycle, { owner, externalReference, externalVersion: 7 });
    const lease = await resolver.resolve(resolveInput(owner));
    await expect(lease.use(async (secret) => secret)).resolves.toBe(SENTINEL);
    expect(lease.metadata).toMatchObject({
      version: 1,
      providerId: 'meta_whatsapp',
      purpose: 'messaging',
      operation: 'meta.messaging.send',
      owner,
    });
    lease.dispose();

    const access = client.calls.filter((call) => call.request.name === resourceName);
    expect(access.length).toBeGreaterThanOrEqual(2);
    for (const call of access) {
      expect(call.options).toEqual({ timeout: 2_000, retry: null });
    }
    expect(JSON.stringify(audit.events)).not.toContain(SENTINEL);
    expect(JSON.stringify(storeEvents)).not.toContain(SENTINEL);
  }, 60_000);

  it('denies another tenant and another line without falling back', async () => {
    const owner = await freshOwner();
    const externalReference = reference(owner, 'token-b');
    const resourceName = parseGcpSecretReference(externalReference, 1).resourceName;
    const client = new InjectedClient();
    client.describeHandler = async () => [{ name: resourceName, state: 'ENABLED' }];
    client.accessHandler = async () => ok(resourceName, SENTINEL);
    const { lifecycle, resolver, authorization } = dependencies(client, owner);
    await registerVerifyActivate(lifecycle, { owner, externalReference, externalVersion: 1 });

    const otherTenant = await freshOwner();
    await expect(resolver.resolve(resolveInput(otherTenant))).rejects.toMatchObject({
      reason: 'unauthorized',
    });
    // Same tenant, authorized sibling line, but no credential of its own: no fallback.
    const siblingLine: CredentialOwner = {
      scope: 'line',
      tenantId: owner.tenantId,
      lineId: await makeLine(owner.tenantId, 'sibling'),
    };
    authorization.grant({
      principalId: PRINCIPAL.id,
      permission: 'tenant.providers.credentials.read',
      ownerKey: ownerKey(siblingLine),
    });
    await expect(resolver.resolve(resolveInput(siblingLine))).rejects.toMatchObject({
      reason: 'no_active_credential',
    });
  }, 60_000);

  it('does not deliver a secret revoked while the store is resolving', async () => {
    const owner = await freshOwner();
    const externalReference = reference(owner, 'token-c');
    const resourceName = parseGcpSecretReference(externalReference, 1).resourceName;
    const client = new InjectedClient();
    client.describeHandler = async () => [{ name: resourceName, state: 'ENABLED' }];
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    client.accessHandler = async () => {
      started();
      await released;
      return ok(resourceName, SENTINEL);
    };
    const { lifecycle, resolver } = dependencies(client, owner);
    const registered = await registerVerifyActivate(lifecycle, {
      owner,
      externalReference,
      externalVersion: 1,
    });

    const pending = resolver.resolve(resolveInput(owner));
    await startedPromise;
    await lifecycle.revoke(
      registered.versionId,
      { actor: PRINCIPAL, correlationId: randomUUID() },
      'compromise',
    );
    release();
    await expect(pending).rejects.toMatchObject({ reason: 'version_not_active' });
  }, 60_000);

  it('rotates to a new pinned version and never selects it silently', async () => {
    const owner = await freshOwner();
    const referenceV1 = reference(owner, 'token-d1');
    const referenceV2 = reference(owner, 'token-d2');
    const nameV1 = parseGcpSecretReference(referenceV1, 4).resourceName;
    const nameV2 = parseGcpSecretReference(referenceV2, 9).resourceName;
    const client = new InjectedClient();
    client.describeHandler = async (request) => [
      { name: request.name, state: 'ENABLED' },
    ];
    client.accessHandler = async (request) =>
      ok(request.name, request.name === nameV2 ? SENTINEL_V2 : SENTINEL);
    const { lifecycle, resolver } = dependencies(client, owner);
    const v1 = await registerVerifyActivate(lifecycle, {
      owner,
      externalReference: referenceV1,
      externalVersion: 4,
    });
    const v2 = await lifecycle.register({
      owner,
      providerId: 'meta_whatsapp',
      purpose: 'messaging',
      credentialKind: 'access_token',
      secretBackend: 'gcp_secret_manager',
      externalReference: referenceV2,
      externalVersion: 9,
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });
    await lifecycle.verify(v2.versionId, { actor: PRINCIPAL, correlationId: randomUUID() });
    await lifecycle.rotate(v1.credentialId, v2.versionId, {
      actor: PRINCIPAL,
      correlationId: randomUUID(),
    });

    const lease = await resolver.resolve(resolveInput(owner));
    await expect(lease.use(async (secret) => secret)).resolves.toBe(SENTINEL_V2);
    lease.dispose();
    expect(client.calls.some((call) => call.request.name === nameV2)).toBe(true);
  }, 60_000);

  it('bounds the lease lifetime independently from the provider secret', async () => {
    const owner = await freshOwner();
    const externalReference = reference(owner, 'token-e');
    const resourceName = parseGcpSecretReference(externalReference, 1).resourceName;
    const client = new InjectedClient();
    client.describeHandler = async () => [{ name: resourceName, state: 'ENABLED' }];
    client.accessHandler = async () => ok(resourceName, SENTINEL);
    const { lifecycle, resolver } = dependencies(client, owner);
    await registerVerifyActivate(lifecycle, { owner, externalReference, externalVersion: 1 });
    const lease = await resolver.resolve({ ...resolveInput(owner), deadlineMs: 20 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    await expect(lease.use(async (secret) => secret)).rejects.toMatchObject({
      reason: 'lease_expired',
    });
  }, 60_000);

  it('denies an invalid payload and never falls back to another backend', async () => {
    const owner = await freshOwner();
    const externalReference = reference(owner, 'token-f');
    const resourceName = parseGcpSecretReference(externalReference, 1).resourceName;
    const client = new InjectedClient();
    client.describeHandler = async () => [{ name: resourceName, state: 'ENABLED' }];
    client.accessHandler = async () => [{ name: resourceName, payload: payload(SENTINEL, 0) }];
    const { lifecycle, resolver } = dependencies(client, owner);
    await registerVerifyActivate(lifecycle, { owner, externalReference, externalVersion: 1 });
    await expect(resolver.resolve(resolveInput(owner))).rejects.toMatchObject({
      reason: 'backend_unavailable',
    });
  }, 60_000);
});
