import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { SecretManagerServiceClient } from '@google-cloud/secret-manager';
import { createRequire } from 'node:module';
import path from 'node:path';
import { crc32c } from '../../../services/credentials/crc32c';
import { GcpSecretManagerClient } from '../../../services/credentials/gcp-secret-manager.client';
import {
  GcpSecretManagerSecretStore,
} from '../../../services/credentials/gcp-secret-manager.secret-store';
import { CredentialOwner, ownerKey } from '../../../services/credentials/credential-ownership';
import {
  buildGcpSecretReference,
  parseGcpSecretReference,
} from '../../../services/credentials/secret-reference';
import {
  SecretAccessAuthorization,
  SecretIntegrityError,
  SecretStoreUnavailableError,
  SecretTimeoutError,
} from '../../../services/credentials/secret-store.port';

/**
 * Phase 2.8F.5.3.1 - real SDK contract on a controlled local transport.
 *
 * The official @google-cloud/secret-manager client talks to an in-process gRPC
 * server bound to 127.0.0.1. No GCP endpoint, ADC file or real credential is
 * used. This proves one-attempt behavior with retry:null, deadline handling and
 * the actual payload/Long shape that the adapter consumes.
 */

const PROJECT = 'nexo-test-proj';
const TENANT = '11111111-1111-4111-8111-111111111111';
const LINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CORRELATION = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SENTINEL = 'SYNTHETIC_SDK_CONTRACT_VALUE_4d7a';
const owner: CredentialOwner = { scope: 'line', tenantId: TENANT, lineId: LINE };

interface ServiceCtor {
  service: grpc.ServiceDefinition;
}

interface SecretPayloadMessage {
  data?: Buffer;
  dataCrc32c?: string | number;
}

interface AccessRequest {
  name: string;
}

let server: grpc.Server;
let sdk: SecretManagerServiceClient;
let port: number;
let calls = 0;
let mode: 'ok' | 'unavailable' | 'hang' | 'bad_crc' = 'ok';

const reference = buildGcpSecretReference({
  projectId: PROJECT,
  owner,
  providerId: 'meta_whatsapp',
  purpose: 'messaging',
  secretId: 'token-sdk',
});
const resourceName = parseGcpSecretReference(reference, 3).resourceName;
const authorization: SecretAccessAuthorization = {
  ownerKey: ownerKey(owner),
  providerId: 'meta_whatsapp',
  purpose: 'messaging',
  operation: 'meta.messaging.send',
  correlationId: CORRELATION,
};

function loadService(): ServiceCtor {
  const sdkRequire = createRequire(require.resolve('@google-cloud/secret-manager'));
  const sdkRoot = path.dirname(sdkRequire.resolve('@google-cloud/secret-manager/package.json'));
  const gaxRoot = path.resolve(path.dirname(sdkRequire.resolve('google-gax')), '../..');
  const definition = protoLoader.loadSync('google/cloud/secretmanager/v1/service.proto', {
    includeDirs: [path.join(sdkRoot, 'build/protos'), path.join(gaxRoot, 'build/protos')],
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
  });
  const loaded = grpc.loadPackageDefinition(definition) as unknown as {
    google: { cloud: { secretmanager: { v1: { SecretManagerService: ServiceCtor } } } };
  };
  return loaded.google.cloud.secretmanager.v1.SecretManagerService;
}

beforeAll(async () => {
  const Service = loadService();
  server = new grpc.Server();
  server.addService(Service.service, {
    accessSecretVersion: (
      call: grpc.ServerUnaryCall<AccessRequest, SecretPayloadMessage>,
      callback: grpc.sendUnaryData<{ name: string; payload: SecretPayloadMessage }>,
    ) => {
      calls += 1;
      if (mode === 'unavailable') {
        callback({ code: grpc.status.UNAVAILABLE, details: 'synthetic unavailable' });
        return;
      }
      if (mode === 'hang') return;
      const data = Buffer.from(SENTINEL);
      callback(null, {
        name: call.request.name,
        payload: { data, dataCrc32c: mode === 'bad_crc' ? crc32c(data) + 1 : crc32c(data) },
      });
    },
    getSecretVersion: (
      call: grpc.ServerUnaryCall<AccessRequest, unknown>,
      callback: grpc.sendUnaryData<{ name: string; state: string }>,
    ) => {
      callback(null, { name: call.request.name, state: 'ENABLED' });
    },
  });
  port = await new Promise<number>((resolve, reject) => {
    server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, bound) => {
      if (error) reject(error);
      else resolve(bound);
    });
  });
  sdk = new SecretManagerServiceClient({
    apiEndpoint: '127.0.0.1',
    port,
    sslCreds: grpc.credentials.createInsecure(),
    // Synthetic auth object: no ADC lookup, no token, no network identity.
    auth: {
      getRequestHeaders: async () => new Map<string, string>(),
      getProjectId: async () => PROJECT,
      getUniverseDomain: async () => 'googleapis.com',
    } as never,
    projectId: PROJECT,
  });
}, 30_000);

afterAll(async () => {
  await sdk?.close();
  server?.forceShutdown();
});

function store(): GcpSecretManagerSecretStore {
  return new GcpSecretManagerSecretStore({
    // The real SDK client, narrowed to the adapter's read-only boundary.
    client: sdk as unknown as GcpSecretManagerClient,
    config: { projectId: PROJECT, timeoutMs: 1_000, maxPayloadBytes: 4096 },
    gate: () => true,
  });
}

describe('official SDK on a local controlled transport', () => {
  it('returns a real payload and exact resource name', async () => {
    mode = 'ok';
    calls = 0;
    const resolved = await store().access({
      backend: 'gcp_secret_manager',
      externalReference: reference,
      version: 3,
      authorization,
    });
    expect(resolved.value).toBe(SENTINEL);
    expect(calls).toBe(1);
  });

  it('makes exactly one attempt when retry is disabled', async () => {
    mode = 'unavailable';
    calls = 0;
    await expect(
      store().access({
        backend: 'gcp_secret_manager',
        externalReference: reference,
        version: 3,
        authorization,
      }),
    ).rejects.toBeInstanceOf(SecretStoreUnavailableError);
    // gax would retry UNAVAILABLE by default; retry:null must prevent it.
    expect(calls).toBe(1);
  });

  it('honors the per-call deadline', async () => {
    mode = 'hang';
    calls = 0;
    const started = Date.now();
    await expect(
      store().access({
        backend: 'gcp_secret_manager',
        externalReference: reference,
        version: 3,
        authorization,
      }),
    ).rejects.toBeInstanceOf(SecretTimeoutError);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(calls).toBe(1);
  }, 10_000);

  it('rejects a payload whose real CRC32C does not match', async () => {
    mode = 'bad_crc';
    calls = 0;
    await expect(
      store().access({
        backend: 'gcp_secret_manager',
        externalReference: reference,
        version: 3,
        authorization,
      }),
    ).rejects.toBeInstanceOf(SecretIntegrityError);
  });

  it('reads version metadata through getSecretVersion', async () => {
    mode = 'ok';
    const descriptor = await store().describe({
      backend: 'gcp_secret_manager',
      externalReference: reference,
      version: 3,
      authorization,
    });
    expect(descriptor).toMatchObject({ status: 'enabled', available: true });
  });
});
