import { describe, expect, it } from '@jest/globals';
import { CredentialResolver } from '../../../services/credentials/credential-resolver';
import { FakeSecretStore } from '../../../services/credentials/fake-secret-store';
import { createSecretStoreRegistry } from '../../../services/credentials/secret-store.registry';
import { StaticCredentialGateRegistry } from '../../../services/credentials/credential-gate';
import { FixedCredentialAuthorization } from '../../../services/credentials/credential-authorization';
import { RecordingCredentialAuditSink } from '../../../services/credentials/credential-audit';
import type { CredentialOwner } from '../../../services/credentials/credential-ownership';

/**
 * Phase 2.8F.1 - exact-owner resolution, no fallback, no cache revival.
 * All credentials are synthetic; no provider is contacted.
 */

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const LINE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LINE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PRINCIPAL = { kind: 'user' as const, id: 'user-1' };
const CORRELATION = '33333333-3333-4333-8333-333333333333';
const SENTINEL = 'SYNTHETIC_SENTINEL_do_not_leak_9f3a';
const REFERENCE = 'fake://tenant-a/meta-token';

interface CredentialRow {
  id: string;
  credentialKind: string;
  versions: Array<{
    id: string;
    version: number;
    secretBackend: 'fake' | 'gcp_secret_manager' | 'legacy_encrypted';
    externalReference: string;
    externalVersion: number;
    state: 'active' | 'revoked';
    activatedAt: Date | null;
    revokedAt: Date | null;
    retiredAt: Date | null;
  }>;
}

function activeCredential(
  overrides: Partial<CredentialRow['versions'][number]> = {},
  credentialKind = 'access_token',
): CredentialRow {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    // meta.messaging.send accepts access_token; credential-specific tests
    // pass another persisted kind explicitly.
    credentialKind,
    versions: [
      {
        id: '55555555-5555-4555-8555-555555555555',
        version: 1,
        secretBackend: 'fake',
        externalReference: REFERENCE,
        externalVersion: 1,
        state: 'active',
        activatedAt: new Date('2026-01-01T00:00:00.000Z'),
        revokedAt: null,
        retiredAt: null,
        ...overrides,
      },
    ],
  };
}

function makePrisma(initial: {
  credential?: CredentialRow | null;
  tenantActive?: boolean;
  lineActive?: boolean;
}) {
  const state = { ...initial };
  // Models an exact-owner lookup: tenant B simply has no credential row.
  const findCredential = jest.fn(async (args?: { where?: { tenantId?: string | null } }) =>
    args?.where?.tenantId === TENANT_B ? null : (state.credential ?? null),
  );
  const findTenant = jest.fn(async () => ({
    id: TENANT_A,
    status: state.tenantActive === false ? 'suspended' : 'active',
  }));
  const findLine = jest.fn(async () => (state.lineActive === false ? null : { id: LINE_A, isActive: true }));
  return {
    state,
    prisma: {
      providerCredential: { findFirst: findCredential },
      tenant: { findFirst: findTenant },
      communicationLine: { findFirst: findLine },
    } as never,
    findCredential,
  };
}

function setup(options: {
  credential?: CredentialRow | null;
  grants?: boolean;
  gates?: boolean;
  storeAvailable?: boolean;
  storeValue?: string;
  tenantActive?: boolean;
  lineActive?: boolean;
  store?: FakeSecretStore;
} = {}) {
  const fake = options.store ?? new FakeSecretStore();
  if (!options.store) {
    fake.set(REFERENCE, 1, { value: options.storeValue ?? SENTINEL, enabled: true });
    fake.setAvailable(options.storeAvailable ?? true);
    if (options.storeAvailable === false) fake.setAvailable(false);
  }
  const prisma = makePrisma({
    credential: options.credential === undefined ? activeCredential() : options.credential,
    tenantActive: options.tenantActive,
    lineActive: options.lineActive,
  });
  const gates = new StaticCredentialGateRegistry(
    options.gates === false
      ? []
      : [
          'provider_credentials.private_resolution',
          'provider_credentials.platform_resolution',
          'provider_credentials.rotation',
          'provider_credentials.revocation',
        ],
  );
  const authorization = new FixedCredentialAuthorization();
  if (options.grants !== false) {
    authorization.grant({
      principalId: PRINCIPAL.id,
      permission: 'tenant.providers.credentials.read',
      ownerKey: `line:${TENANT_A}:${LINE_A}`,
    });
  }
  const audit = new RecordingCredentialAuditSink();
  const resolver = new CredentialResolver({
    prisma: prisma.prisma,
    secretStores: createSecretStoreRegistry([fake]),
    gates,
    authorization,
    audit,
  });
  return { resolver, fake, audit, prisma, gates, authorization };
}

const lineOwnerA: CredentialOwner = { scope: 'line', tenantId: TENANT_A, lineId: LINE_A };
const lineOwnerB: CredentialOwner = { scope: 'line', tenantId: TENANT_B, lineId: LINE_B };
const resourceA = { kind: 'communication_line', id: LINE_A };

/**
 * A fake store whose `access` blocks until the test releases it. It models the
 * real race: the store is already resolving when PostgreSQL revocation
 * commits.
 */
class BlockingFakeSecretStore extends FakeSecretStore {
  private releaseAccess!: () => void;
  private signalEntered!: () => void;
  readonly entered = new Promise<void>((resolve) => {
    this.signalEntered = resolve;
  });
  private readonly blocked = new Promise<void>((resolve) => {
    this.releaseAccess = resolve;
  });

  override async access(reference: Parameters<FakeSecretStore['access']>[0]) {
    this.signalEntered();
    await this.blocked;
    return super.access(reference);
  }

  release(): void {
    this.releaseAccess();
  }
}

function request(owner: CredentialOwner = lineOwnerA) {
  return {
    operation: 'meta.messaging.send' as const,
    owner,
    principal: PRINCIPAL,
    resource: owner.scope === 'line' ? { kind: 'communication_line', id: owner.lineId } : undefined,
    correlationId: CORRELATION,
  };
}

describe('CredentialResolver', () => {
  it('resolves an authorized exact owner and never exposes the value as metadata', async () => {
    const { resolver, audit } = setup();
    const lease = await resolver.resolve(request());
    expect(lease.metadata.owner).toEqual(lineOwnerA);
    expect(lease.metadata.version).toBe(1);
    expect(Object.keys(lease.metadata)).not.toContain('value');
    await expect(lease.use(async (secret) => secret)).resolves.toBe(SENTINEL);
    lease.dispose();
    expect(audit.events[audit.events.length - 1]).toMatchObject({ result: 'resolved', ownerScope: 'line' });
  });

  it('denies another tenant even when a credential for tenant A exists', async () => {
    const { resolver, prisma, authorization } = setup();
    // Authority for B is granted so the test proves the *credential lookup* is
    // exact: there is no fallback to tenant A's credential.
    authorization.grant({
      principalId: PRINCIPAL.id,
      permission: 'tenant.providers.credentials.read',
      ownerKey: `line:${TENANT_B}:${LINE_B}`,
    });
    await expect(resolver.resolve(request(lineOwnerB))).rejects.toMatchObject({
      reason: 'no_active_credential',
    });
    expect(prisma.findCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: TENANT_B, lineId: LINE_B }),
      }),
    );
  });

  it('fails closed when the gate is off', async () => {
    const { resolver } = setup({ gates: false });
    await expect(resolver.resolve(request())).rejects.toMatchObject({ reason: 'gate_disabled' });
  });

  it('denies when the authorization port does not grant the exact owner', async () => {
    const { resolver } = setup({ grants: false });
    await expect(resolver.resolve(request())).rejects.toMatchObject({ reason: 'unauthorized' });
  });

  it('denies a resource binding that does not match the owner', async () => {
    const { resolver } = setup();
    await expect(
      resolver.resolve({ ...request(), resource: { kind: 'communication_line', id: LINE_B } }),
    ).rejects.toMatchObject({ reason: 'owner_resource_mismatch' });
  });

  it('never resolves the legacy encrypted backend through the new boundary', async () => {
    const { resolver } = setup({
      credential: activeCredential({ secretBackend: 'legacy_encrypted' }),
    });
    await expect(resolver.resolve(request())).rejects.toMatchObject({
      reason: 'legacy_backend_not_resolvable',
    });
  });

  it('fails closed when the secret backend is unavailable', async () => {
    const { resolver, audit } = setup({ storeAvailable: false });
    await expect(resolver.resolve(request())).rejects.toMatchObject({ reason: 'backend_unavailable' });
    expect(audit.events[audit.events.length - 1]).toMatchObject({ result: 'unavailable' });
  });

  it('does not revive a revoked credential from a warm cache', async () => {
    const { resolver, prisma, fake } = setup();
    const first = await resolver.resolve(request());
    await first.use(async (secret) => secret);
    first.dispose();

    // Revocation is authoritative in PostgreSQL: the active lookup now fails.
    prisma.state.credential = null;
    fake.revoke(REFERENCE, 1);
    await expect(resolver.resolve(request())).rejects.toMatchObject({
      reason: 'no_active_credential',
    });
  });

  it('rejects a deactivated line owner', async () => {
    const { resolver } = setup({ lineActive: false });
    await expect(resolver.resolve(request())).rejects.toMatchObject({ reason: 'owner_inactive' });
  });

  it('keeps the sentinel out of every audit event', async () => {
    const { resolver, audit } = setup();
    const lease = await resolver.resolve(request());
    lease.dispose();
    expect(JSON.stringify(audit.events)).not.toContain(SENTINEL);
  });

  it('does not deliver a credential revoked while the secret store is resolving', async () => {
    const store = new BlockingFakeSecretStore();
    store.set(REFERENCE, 1, { value: SENTINEL, enabled: true });
    const { resolver, prisma, audit } = setup({ store });

    const pending = resolver.resolve(request());
    await store.entered;
    // Revocation commits in PostgreSQL while access() is still in flight.
    const current = prisma.state.credential!.versions[0]!;
    prisma.state.credential!.versions[0] = {
      ...current,
      state: 'revoked',
      revokedAt: new Date(),
    };
    store.release();

    await expect(pending).rejects.toMatchObject({ reason: 'version_not_active' });
    expect(audit.events[audit.events.length - 1]).toMatchObject({
      result: 'denied',
      reason: 'version_not_active',
    });
  });

  it('rejects use after dispose', async () => {
    const { resolver } = setup();
    const lease = await resolver.resolve(request());
    lease.dispose();
    await expect(lease.use(async (secret) => secret)).rejects.toMatchObject({
      reason: 'lease_disposed',
    });
  });

  describe('P-13 persisted credential kind enforcement', () => {
    const tenantOwnerA: CredentialOwner = { scope: 'tenant', tenantId: TENANT_A };

    function llmRequest() {
      return {
        operation: 'llm.generate' as const,
        owner: tenantOwnerA,
        principal: PRINCIPAL,
        correlationId: CORRELATION,
      };
    }

    function grantTenantOwner(authorization: ReturnType<typeof setup>['authorization']) {
      authorization.grant({
        principalId: PRINCIPAL.id,
        permission: 'tenant.providers.credentials.read',
        ownerKey: `tenant:${TENANT_A}`,
      });
    }

    it('resolves an allowed api_key for llm.generate', async () => {
      const { resolver, authorization, fake } = setup({
        credential: activeCredential({}, 'api_key'),
      });
      grantTenantOwner(authorization);
      const accesses = jest.spyOn(fake, 'access');
      const lease = await resolver.resolve(llmRequest());
      expect(accesses).toHaveBeenCalledTimes(1);
      lease.dispose();
    });

    it('denies session_cookie under llm.generate with zero SecretStore accesses', async () => {
      const { resolver, authorization, fake, audit } = setup({
        credential: activeCredential({}, 'session_cookie'),
      });
      grantTenantOwner(authorization);
      const accesses = jest.spyOn(fake, 'access');
      await expect(resolver.resolve(llmRequest())).rejects.toMatchObject({
        reason: 'credential_kind_not_allowed',
      });
      expect(accesses).not.toHaveBeenCalled();
      expect(audit.events[audit.events.length - 1]).toMatchObject({
        result: 'denied',
        reason: 'credential_kind_not_allowed',
      });
    });

    it('denies a manipulated persisted kind with zero SecretStore accesses', async () => {
      const { resolver, authorization, fake } = setup({
        credential: activeCredential({}, 'api_key_v2'),
      });
      grantTenantOwner(authorization);
      const accesses = jest.spyOn(fake, 'access');
      await expect(resolver.resolve(llmRequest())).rejects.toMatchObject({
        reason: 'credential_kind_not_allowed',
      });
      expect(accesses).not.toHaveBeenCalled();
    });

    it('denies a foreign credential through the exact-owner lookup', async () => {
      const { resolver, authorization, fake } = setup({
        credential: activeCredential({}, 'api_key'),
      });
      grantTenantOwner(authorization);
      // Authority for B is granted so the denial proves the lookup is exact:
      // tenant A's credential is never reused for tenant B.
      authorization.grant({
        principalId: PRINCIPAL.id,
        permission: 'tenant.providers.credentials.read',
        ownerKey: `tenant:${TENANT_B}`,
      });
      const accesses = jest.spyOn(fake, 'access');
      await expect(
        resolver.resolve({
          ...llmRequest(),
          owner: { scope: 'tenant', tenantId: TENANT_B },
        }),
      ).rejects.toMatchObject({ reason: 'no_active_credential' });
      expect(accesses).not.toHaveBeenCalled();
    });

    it('denies a revoked version before touching the store', async () => {
      const { resolver, authorization, fake } = setup({
        credential: activeCredential(
          { state: 'revoked', revokedAt: new Date() },
          'api_key',
        ),
      });
      grantTenantOwner(authorization);
      const accesses = jest.spyOn(fake, 'access');
      await expect(resolver.resolve(llmRequest())).rejects.toMatchObject({
        reason: 'version_not_active',
      });
      expect(accesses).not.toHaveBeenCalled();
    });

    it('denies when the credential gate is off', async () => {
      const { resolver, authorization, fake } = setup({
        gates: false,
        credential: activeCredential({}, 'api_key'),
      });
      grantTenantOwner(authorization);
      const accesses = jest.spyOn(fake, 'access');
      await expect(resolver.resolve(llmRequest())).rejects.toMatchObject({
        reason: 'gate_disabled',
      });
      expect(accesses).not.toHaveBeenCalled();
    });

    it('does not deliver a secret whose kind changes while the store resolves', async () => {
      const store = new BlockingFakeSecretStore();
      store.set(REFERENCE, 1, { value: SENTINEL, enabled: true });
      const { resolver, prisma, authorization } = setup({
        store,
        credential: activeCredential({}, 'api_key'),
      });
      grantTenantOwner(authorization);
      const pending = resolver.resolve(llmRequest());
      await store.entered;
      prisma.state.credential!.credentialKind = 'session_cookie';
      store.release();
      await expect(pending).rejects.toMatchObject({
        reason: 'credential_kind_not_allowed',
      });
    });
  });
});
