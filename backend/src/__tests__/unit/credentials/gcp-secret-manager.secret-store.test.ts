import { describe, expect, it } from '@jest/globals';
import { crc32c } from '../../../services/credentials/crc32c';
import {
  GcpAccessSecretVersionRequest,
  GcpAccessSecretVersionResponse,
  GcpCallOptions,
  GcpGetSecretVersionResponse,
  GcpSecretManagerClient,
  GcpSecretPayload,
} from '../../../services/credentials/gcp-secret-manager.client';
import {
  GcpSecretManagerAuditEvent,
  GcpSecretManagerSecretStore,
} from '../../../services/credentials/gcp-secret-manager.secret-store';
import { CredentialOwner, ownerKey } from '../../../services/credentials/credential-ownership';
import {
  buildGcpSecretReference,
  parseGcpSecretReference,
} from '../../../services/credentials/secret-reference';
import {
  InvalidSecretReferenceError,
  SecretAccessDeniedError,
  SecretAccessAuthorization,
  SecretBackendId,
  SecretIntegrityError,
  SecretNotFoundError,
  SecretResponseInvalidError,
  SecretStoreUnavailableError,
  SecretTimeoutError,
  SecretVersionDisabledError,
  SecretVersionNotFoundError,
} from '../../../services/credentials/secret-store.port';

const PROJECT = 'nexo-test-proj';
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const LINE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LINE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CORRELATION = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SENTINEL = 'SYNTHETIC_SENTINEL_secret_value_5f2a';

const ownerA: CredentialOwner = { scope: 'line', tenantId: TENANT_A, lineId: LINE_A };
const ownerB: CredentialOwner = { scope: 'line', tenantId: TENANT_B, lineId: LINE_B };
const ownerTenantA: CredentialOwner = { scope: 'tenant', tenantId: TENANT_A };
const ownerPlatform: CredentialOwner = { scope: 'platform' };

function authorizationFor(
  owner: CredentialOwner,
  overrides: Partial<SecretAccessAuthorization> = {},
): SecretAccessAuthorization {
  return {
    ownerKey: ownerKey(owner),
    providerId: 'meta_whatsapp',
    purpose: 'messaging',
    operation: 'meta.messaging.send',
    correlationId: CORRELATION,
    ...overrides,
  };
}

function referenceFor(
  owner: CredentialOwner = ownerA,
  providerId: 'meta_whatsapp' | 'openai' = 'meta_whatsapp',
  purpose: 'messaging' | 'llm' = 'messaging',
): string {
  return buildGcpSecretReference({
    projectId: PROJECT,
    owner,
    providerId,
    purpose,
    secretId: 'token-a',
  });
}

function payload(
  value: string,
  overrides: { data?: Uint8Array; crc?: GcpSecretPayload['dataCrc32c'] } = {},
): GcpSecretPayload {
  const data = overrides.data ?? new TextEncoder().encode(value);
  return {
    data,
    dataCrc32c: overrides.crc === undefined ? crc32c(data) : overrides.crc,
  };
}

class RecordingClient implements GcpSecretManagerClient {
  readonly accessCalls: Array<{ request: GcpAccessSecretVersionRequest; options?: GcpCallOptions }> = [];
  readonly describeCalls: Array<{ request: GcpAccessSecretVersionRequest; options?: GcpCallOptions }> = [];
  closeCalls = 0;
  accessHandler: (request: GcpAccessSecretVersionRequest) => Promise<[GcpAccessSecretVersionResponse]> = async () => [
    {},
  ];
  describeHandler: (request: GcpAccessSecretVersionRequest) => Promise<[GcpGetSecretVersionResponse]> = async () => [
    {},
  ];

  async accessSecretVersion(
    request: GcpAccessSecretVersionRequest,
    options?: GcpCallOptions,
  ): Promise<[GcpAccessSecretVersionResponse]> {
    this.accessCalls.push({ request, options });
    return this.accessHandler(request);
  }

  async getSecretVersion(
    request: GcpAccessSecretVersionRequest,
    options?: GcpCallOptions,
  ): Promise<[GcpGetSecretVersionResponse]> {
    this.describeCalls.push({ request, options });
    return this.describeHandler(request);
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
  }
}

function setup(
  options: {
    gate?: boolean;
    config?: {
      projectId: string;
      allowedProjects?: readonly string[];
      timeoutMs?: number;
      maxPayloadBytes?: number;
    };
    client?: RecordingClient;
    clientFactory?: () => Promise<GcpSecretManagerClient>;
  } = {},
) {
  const client = options.client ?? new RecordingClient();
  const events: GcpSecretManagerAuditEvent[] = [];
  const store = new GcpSecretManagerSecretStore({
    client,
    clientFactory: options.clientFactory,
    config: options.config ?? { projectId: PROJECT, timeoutMs: 250, maxPayloadBytes: 1024 },
    gate: () => options.gate ?? true,
    audit: (event) => events.push(event),
  });
  return { store, client, events };
}

function accessInput(
  externalReference: string,
  version = 3,
  authorization: SecretAccessAuthorization = authorizationFor(ownerA),
) {
  return {
    backend: 'gcp_secret_manager' as SecretBackendId,
    externalReference,
    version,
    authorization,
  };
}

function grpcError(code: number): Error {
  return Object.assign(new Error(`backend detail ${SENTINEL}`), { code });
}

describe('crc32c', () => {
  it('matches the Castagnoli reference vector', () => {
    expect(crc32c(new TextEncoder().encode('123456789'))).toBe(0xe3069283);
  });
});

describe('GCP reference format', () => {
  it('round-trips and builds a server-side resource name', () => {
    const reference = referenceFor();
    const parsed = parseGcpSecretReference(reference, 3);
    expect(parsed.owner).toEqual(ownerA);
    expect(parsed.version).toBe(3);
    expect(parsed.resourceName).toBe(
      `projects/${PROJECT}/secrets/nexo--line--${TENANT_A}--${LINE_A}--meta-whatsapp--messaging--token-a/versions/3`,
    );
  });

  it('rejects a reference that is a platform resource name', () => {
    expect(() =>
      parseGcpSecretReference(
        `gcp-sm:${PROJECT}:platform:openai:llm:projects/other/secrets/x`,
        1,
      ),
    ).toThrow(InvalidSecretReferenceError);
  });

  it('rejects latest inside the logical reference', () => {
    expect(() =>
      parseGcpSecretReference(`gcp-sm:${PROJECT}:platform:openai:llm:latest`, 1),
    ).toThrow(InvalidSecretReferenceError);
  });

  it('rejects an uncatalogued provider/purpose pair', () => {
    expect(() =>
      buildGcpSecretReference({
        projectId: PROJECT,
        owner: ownerA,
        providerId: 'openai',
        purpose: 'messaging',
        secretId: 'token-a',
      }),
    ).toThrow(InvalidSecretReferenceError);
  });
});

describe('GcpSecretManagerSecretStore access', () => {
  it('resolves an authorized exact version through the injected SDK boundary', async () => {
    const { store, client, events } = setup();
    const reference = referenceFor();
    const resourceName = parseGcpSecretReference(reference, 3).resourceName;
    client.accessHandler = async () => [{ name: resourceName, payload: payload(SENTINEL) }];

    const resolved = await store.access(accessInput(reference));
    expect(resolved).toEqual({
      backend: 'gcp_secret_manager',
      externalReference: reference,
      version: 3,
      value: SENTINEL,
    });
    expect(client.accessCalls).toHaveLength(1);
    expect(client.accessCalls[0].request.name).toBe(resourceName);
    expect(client.accessCalls[0].options).toEqual({ timeout: 250, retry: null });
    expect(JSON.stringify(events)).not.toContain(SENTINEL);
    expect(events[events.length - 1]).toMatchObject({ result: 'resolved', backend: 'gcp_secret_manager' });
  });

  it('does not touch the client at construction time', () => {
    const { client } = setup();
    expect(client.accessCalls).toHaveLength(0);
    expect(client.describeCalls).toHaveLength(0);
  });

  it.each([
    ['cross-tenant owner', referenceFor(ownerA), authorizationFor(ownerB)],
    ['cross-line owner', referenceFor(ownerA), authorizationFor({ scope: 'line', tenantId: TENANT_A, lineId: LINE_B })],
    ['platform secret with tenant authority', referenceFor(ownerPlatform, 'openai', 'llm'), authorizationFor(ownerTenantA, { providerId: 'openai', purpose: 'llm' })],
    ['provider mismatch', referenceFor(ownerA), authorizationFor(ownerA, { providerId: 'openai' })],
    ['purpose mismatch', referenceFor(ownerA), authorizationFor(ownerA, { purpose: 'webhook_verification' })],
    ['fabricated scope', referenceFor(ownerTenantA), authorizationFor(ownerA)],
  ])('denies %s before any backend call', async (_label, reference, authorization) => {
    const { store, client } = setup();
    await expect(store.access(accessInput(reference, 3, authorization))).rejects.toBeInstanceOf(
      InvalidSecretReferenceError,
    );
    expect(client.accessCalls).toHaveLength(0);
  });

  it('requires an authorization context', async () => {
    const { store, client } = setup();
    const input = accessInput(referenceFor());
    await expect(
      store.access({ ...input, authorization: undefined }),
    ).rejects.toBeInstanceOf(InvalidSecretReferenceError);
    expect(client.accessCalls).toHaveLength(0);
  });

  it.each([0, -1, 1.5, Number.NaN, 2_147_483_648])(
    'rejects a non-exact version %s',
    async (version) => {
      const { store, client } = setup();
      await expect(store.access(accessInput(referenceFor(), version))).rejects.toBeInstanceOf(
        InvalidSecretReferenceError,
      );
      expect(client.accessCalls).toHaveLength(0);
    },
  );

  it.each([
    ['a project outside the allowlist', 'gcp-sm:other-project:platform:openai:llm:token-a'],
    ['an @ endpoint injection', `gcp-sm:${PROJECT}:platform:openai:llm:token@evil`],
    ['a version alias', `gcp-sm:${PROJECT}:platform:openai:llm:token-a:latest`],
    ['an unknown provider', `gcp-sm:${PROJECT}:platform:unknown:llm:token-a`],
    ['an unknown purpose', `gcp-sm:${PROJECT}:platform:openai:unknown:token-a`],
    ['a malformed namespace', `gcp-sm:${PROJECT}:tenant:openai:llm:token-a`],
  ])('rejects %s', async (_label, reference) => {
    const { store, client } = setup();
    await expect(
      store.access(accessInput(reference, 1, authorizationFor(ownerPlatform, { providerId: 'openai', purpose: 'llm' }))),
    ).rejects.toBeInstanceOf(InvalidSecretReferenceError);
    expect(client.accessCalls).toHaveLength(0);
  });

  it('rejects a reference for another backend id', async () => {
    const { store } = setup();
    await expect(
      store.access({ ...accessInput(referenceFor()), backend: 'fake' }),
    ).rejects.toBeInstanceOf(SecretStoreUnavailableError);
  });

  it('is unavailable when the gate is off and makes no call', async () => {
    const { store, client } = setup({ gate: false });
    expect(store.available).toBe(false);
    await expect(store.access(accessInput(referenceFor()))).rejects.toBeInstanceOf(
      SecretStoreUnavailableError,
    );
    expect(client.accessCalls).toHaveLength(0);
  });

  it('is unavailable without project configuration', async () => {
    const client = new RecordingClient();
    const store = new GcpSecretManagerSecretStore({ client, gate: () => true });
    expect(store.available).toBe(false);
  });

  it('fails closed when the SDK factory cannot load the package', async () => {
    const store = new GcpSecretManagerSecretStore({
      clientFactory: async () => {
        throw new Error('module not found');
      },
      config: { projectId: PROJECT },
      gate: () => true,
    });
    await expect(store.access(accessInput(referenceFor()))).rejects.toBeInstanceOf(
      SecretStoreUnavailableError,
    );
  });
});

describe('GcpSecretManagerSecretStore payload integrity', () => {
  async function accessWith(payloadValue: GcpSecretPayload | null | undefined, name?: string) {
    const { store, client } = setup();
    const reference = referenceFor();
    const resourceName = parseGcpSecretReference(reference, 3).resourceName;
    client.accessHandler = async () => [{ name: name ?? resourceName, payload: payloadValue }];
    return { store, reference };
  }

  it('rejects a wrong checksum', async () => {
    const { store, reference } = await accessWith(payload(SENTINEL, { crc: 0 }));
    await expect(store.access(accessInput(reference))).rejects.toBeInstanceOf(SecretIntegrityError);
  });

  it('rejects a missing checksum', async () => {
    const { store, reference } = await accessWith({ data: new TextEncoder().encode(SENTINEL) });
    await expect(store.access(accessInput(reference))).rejects.toBeInstanceOf(SecretIntegrityError);
  });

  it('rejects a missing payload', async () => {
    const { store, reference } = await accessWith(null);
    await expect(store.access(accessInput(reference))).rejects.toBeInstanceOf(
      SecretResponseInvalidError,
    );
  });

  it('rejects an empty payload', async () => {
    const { store, reference } = await accessWith(payload('', { data: new Uint8Array() }));
    await expect(store.access(accessInput(reference))).rejects.toBeInstanceOf(SecretIntegrityError);
  });

  it('rejects an oversized payload', async () => {
    const { store, client } = setup({ config: { projectId: PROJECT, maxPayloadBytes: 8 } });
    const reference = referenceFor();
    const resourceName = parseGcpSecretReference(reference, 3).resourceName;
    client.accessHandler = async () => [{ name: resourceName, payload: payload(SENTINEL) }];
    await expect(store.access(accessInput(reference))).rejects.toBeInstanceOf(SecretIntegrityError);
  });

  it('rejects invalid UTF-8 bytes', async () => {
    const invalid = new Uint8Array([0xff, 0xfe, 0xfd]);
    const { store, reference } = await accessWith(payload('', { data: invalid }));
    await expect(store.access(accessInput(reference))).rejects.toBeInstanceOf(SecretIntegrityError);
  });

  it('rejects control characters', async () => {
    const { store, reference } = await accessWith(payload('abc\u0000def'));
    await expect(store.access(accessInput(reference))).rejects.toBeInstanceOf(SecretIntegrityError);
  });

  it('rejects a non-byte payload', async () => {
    const { store, reference } = await accessWith({ data: SENTINEL, dataCrc32c: 1 });
    await expect(store.access(accessInput(reference))).rejects.toBeInstanceOf(
      SecretResponseInvalidError,
    );
  });

  it('rejects a response for another resource', async () => {
    const { store, reference } = await accessWith(
      payload(SENTINEL),
      `projects/${PROJECT}/secrets/nexo--platform--openai--llm--token-a/versions/3`,
    );
    await expect(store.access(accessInput(reference))).rejects.toBeInstanceOf(
      SecretResponseInvalidError,
    );
  });
});

describe('GcpSecretManagerSecretStore error classification', () => {
  it.each([
    [5, SecretVersionNotFoundError],
    [7, SecretAccessDeniedError],
    [16, SecretStoreUnavailableError],
    [9, SecretVersionDisabledError],
    [3, SecretStoreUnavailableError],
    [8, SecretStoreUnavailableError],
    [14, SecretStoreUnavailableError],
    [4, SecretTimeoutError],
    [99, SecretStoreUnavailableError],
  ])('maps gRPC %s without leaking the backend message', async (code, expected) => {
    const { store, client, events } = setup();
    client.accessHandler = async () => {
      throw grpcError(code);
    };
    const error = await store.access(accessInput(referenceFor())).catch((caught) => caught);
    expect(error).toBeInstanceOf(expected);
    expect(String(error.message)).not.toContain(SENTINEL);
    expect(JSON.stringify(events)).not.toContain(SENTINEL);
  });

  it('bounds a hanging call by the configured deadline', async () => {
    const { store, client } = setup({ config: { projectId: PROJECT, timeoutMs: 100 } });
    client.accessHandler = () => new Promise(() => undefined);
    const started = Date.now();
    await expect(store.access(accessInput(referenceFor()))).rejects.toBeInstanceOf(
      SecretTimeoutError,
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('never falls back to an environment variable', async () => {
    const previous = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = SENTINEL;
    try {
      const { store, client } = setup();
      client.accessHandler = async () => {
        throw grpcError(5);
      };
      const error = await store.access(accessInput(referenceFor())).catch((caught) => caught);
      expect(error).toBeInstanceOf(SecretVersionNotFoundError);
      expect(String(error)).not.toContain(SENTINEL);
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    }
  });
});

describe('GcpSecretManagerSecretStore describe and shutdown', () => {
  it.each([
    ['ENABLED', 'enabled', true],
    ['DISABLED', 'disabled', false],
    ['DESTROYED', 'destroyed', false],
  ])('reports state %s', async (state, status, available) => {
    const { store, client } = setup();
    const reference = referenceFor();
    const resourceName = parseGcpSecretReference(reference, 3).resourceName;
    client.describeHandler = async () => [{ name: resourceName, state: String(state) }];
    const descriptor = await store.describe({
      backend: 'gcp_secret_manager',
      externalReference: reference,
      version: 3,
      authorization: authorizationFor(ownerA),
    });
    expect(descriptor).toMatchObject({ status, available, version: 3 });
  });

  it('refuses to describe without an exact version', async () => {
    const { store, client } = setup();
    await expect(
      store.describe({
        backend: 'gcp_secret_manager',
        externalReference: referenceFor(),
        authorization: authorizationFor(ownerA),
      }),
    ).rejects.toBeInstanceOf(SecretStoreUnavailableError);
    expect(client.describeCalls).toHaveLength(0);
  });

  it('maps a missing secret on describe', async () => {
    const { store, client } = setup();
    client.describeHandler = async () => {
      throw grpcError(5);
    };
    await expect(
      store.describe({
        backend: 'gcp_secret_manager',
        externalReference: referenceFor(),
        version: 3,
        authorization: authorizationFor(ownerA),
      }),
    ).rejects.toBeInstanceOf(SecretNotFoundError);
  });

  it('rejects a describe response for another resource', async () => {
    const { store, client } = setup();
    client.describeHandler = async () => [{ name: 'projects/other/secrets/x/versions/3', state: 'ENABLED' }];
    await expect(
      store.describe({
        backend: 'gcp_secret_manager',
        externalReference: referenceFor(),
        version: 3,
        authorization: authorizationFor(ownerA),
      }),
    ).rejects.toBeInstanceOf(SecretResponseInvalidError);
  });

  it('closes the client at most once', async () => {
    const { store, client } = setup();
    await store.close();
    await store.close();
    expect(client.closeCalls).toBe(1);
  });
});
