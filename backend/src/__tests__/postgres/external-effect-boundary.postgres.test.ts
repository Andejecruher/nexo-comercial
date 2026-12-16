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
import { FakeSecretStore } from '../../services/credentials/fake-secret-store';
import { createSecretStoreRegistry } from '../../services/credentials/secret-store.registry';
import { StaticCredentialGateRegistry } from '../../services/credentials/credential-gate';
import { FixedCredentialAuthorization } from '../../services/credentials/credential-authorization';
import { RecordingCredentialAuditSink } from '../../services/credentials/credential-audit';
import { CredentialResolutionError } from '../../services/credentials/credential-errors';
import { ResourceBudgetService } from '../../services/budgets/resource-budget.service';
import { env } from '../../config/env.config';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import {
  ExternalEffectGateway,
  type ExternalEffectGatewayDeps,
} from '../../services/external/external-effect.gateway';
import {
  ExternalEffectBindingRepository,
  type OpenDispatchResult,
} from '../../services/external/external-effect-binding.repository';
import {
  ExternalEffectError,
  type ExternalEffectAuthorizationPort,
  type ExternalEffectTransport,
  type ExternalTransportRequest,
  type ExternalTransportResponse,
  type OpenDispatchCommand,
} from '../../services/external/external-effect.contracts';
import {
  PRODUCTION_EXTERNAL_OPERATION_CATALOG,
  createExternalOperationCatalog,
  type ExternalOperationDefinition,
} from '../../services/external/external-operation.catalog';
import type { DnsLookup } from '../../services/external/destination.resolver';
import { ExternalTransportError } from '../../services/external/controlled-https.transport';

/**
 * Phase 2.8F.3 - real PostgreSQL evidence for the durable external-effect
 * boundary.
 *
 * A real migrated database, real budget reservations/settlements, the real
 * credential resolver with a fake secret store containing synthetic secrets,
 * the real binding repository and database triggers. Transport is an
 * in-process fake: no external network, provider or real secret is used.
 */
const admin = new PrismaClient();
const database = `nexo_external_effect_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;

const SENTINEL = 'SYNTHETIC_F3_OPENAI_TOKEN_d41f';
const PRINCIPAL = { kind: 'user' as const, id: 'admin-1' };
const PUBLIC_LOOKUP: DnsLookup = async () => [{ address: '93.184.216.34', family: 4 }];

const DESTINATION = {
  method: 'POST' as const,
  url: 'https://api.provider.test/v1/effect',
  authScheme: 'bearer' as const,
  authHeaderName: null,
  maxRequestBytes: 512,
  maxResponseBytes: 1024,
  timeoutMs: 2000,
};

const OUTPUT_SCHEMA = {
  type: 'object' as const,
  properties: {
    accepted: { type: 'boolean' as const },
    echo: { type: 'string' as const, maxLength: 64 },
  },
  required: ['accepted'] as const,
};

function testDefinition(): ExternalOperationDefinition {
  return {
    providerId: 'openai',
    operation: 'llm.generate',
    purpose: 'llm',
    credentialOperation: 'llm.generate',
    budgetOperation: 'ai.generate',
    budget: [
      { unit: 'input_tokens', quantity: 5 },
      { unit: 'output_tokens', quantity: 2 },
    ],
    idempotencyMode: 'provider_key',
    transportProfile: 'https_json',
    availability: 'enabled',
    requiresHumanApproval: false,
    destination: DESTINATION,
    outputSchema: OUTPUT_SCHEMA,
  };
}

const TEST_CATALOG = createExternalOperationCatalog('test', [testDefinition()]);

class AllowAuthorization implements ExternalEffectAuthorizationPort {
  decisions: boolean[] = [true];
  calls = 0;
  async authorize() {
    const decision = this.decisions[Math.min(this.calls, this.decisions.length - 1)]!;
    this.calls += 1;
    return { authorized: decision, reason: decision ? undefined : 'test_denied' };
  }
}

class FakeTransport implements ExternalEffectTransport {
  requests: ExternalTransportRequest[] = [];
  response: ExternalTransportResponse = {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ accepted: true, echo: 'ok' }),
    bytes: 25,
  };
  error: unknown;
  onSend?: (request: ExternalTransportRequest) => void | Promise<void>;
  beforeResponse?: () => Promise<void>;

  async send(request: ExternalTransportRequest): Promise<ExternalTransportResponse> {
    this.requests.push(request);
    await this.onSend?.(request);
    if (this.error instanceof Error) throw this.error;
    if (this.error) throw new Error('synthetic transport failure');
    await this.beforeResponse?.();
    return {
      ...this.response,
      bytes: Buffer.byteLength(this.response.body, 'utf8'),
    };
  }
}

interface TenantEnv {
  tenantId: string;
  credentialId: string;
  versionId: string;
  resolvers: CredentialResolver;
  budget: ResourceBudgetService;
  outboxId: string;
}

const envs = new Map<string, TenantEnv>();
let tenantA: TenantEnv;
let tenantB: TenantEnv;
let testUserId: string;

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

interface OutboxContext {
  readonly lineId: string;
  readonly conversationId: string;
}

const outboxContexts = new Map<string, OutboxContext>();

async function outboxContextFor(tenantId: string): Promise<OutboxContext> {
  const cached = outboxContexts.get(tenantId);
  if (cached) return cached;
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      displayName: 'Synthetic external effect line',
      externalIdentifier: `line-${randomUUID()}`,
    },
  });
  const citizen = await db.citizen.create({
    data: { tenantId, phone: `+529${Math.floor(Math.random() * 1_000_000_0).toString().padStart(8, '0')}` },
  });
  const conversation = await db.conversation.create({
    data: {
      tenantId,
      citizenId: citizen.id,
      communicationLineId: line.id,
      isCanonical: true,
      meta: { create: { tenantId, communicationLineId: line.id } },
    },
  });
  const context = { lineId: line.id, conversationId: conversation.id };
  outboxContexts.set(tenantId, context);
  return context;
}

async function makeOutbox(tenantId: string): Promise<string> {
  const context = await outboxContextFor(tenantId);
  const message = await db.message.create({
    data: {
      tenantId,
      conversationId: context.conversationId,
      direction: 'inbound',
      body: 'synthetic inbound',
      meta: { eventTimestamp: String(Math.floor(Date.now() / 1000)) },
    },
  });
  const event = await db.outboxEvent.create({
    data: {
      tenantId,
      conversationId: context.conversationId,
      messageId: message.id,
      communicationLineId: context.lineId,
      phone: '+529999999999',
      payload: { synthetic: true },
      idempotencyKey: `outbox-${randomUUID()}`,
    },
  });
  return event.id;
}

async function makeBudgetPolicy(
  tenantId: string,
  unit: 'input_tokens' | 'output_tokens',
): Promise<void> {
  await db.resourceBudgetPolicy.create({
    data: {
      tenantId,
      providerId: 'openai',
      operation: 'ai.generate',
      unit,
      periodKind: 'monthly',
      limitAmount: 1_000_000n,
      version: 1,
      effectiveFrom: new Date('2020-01-01T00:00:00Z'),
      status: 'active',
      createdBy: 'admin-1',
      policyDigest: 'b'.repeat(64),
    },
  });
}

async function setupTenantEnvironment(name: string): Promise<TenantEnv> {
  const tenantId = await makeTenant(name);
  const externalReference = `fake://${name}/openai`;
  const secretStore = new FakeSecretStore({
    [externalReference]: { 1: { value: SENTINEL, enabled: true } },
  });
  const secretStores = createSecretStoreRegistry([secretStore]);
  const gates = new StaticCredentialGateRegistry([
    'provider_credentials.private_resolution',
    'provider_credentials.platform_resolution',
  ]);
  const authorization = new FixedCredentialAuthorization();
  authorization.grant({
    principalId: PRINCIPAL.id,
    permission: 'tenant.providers.credentials.read',
    ownerKey: `tenant:${tenantId}`,
  });
  const resolver = new CredentialResolver({
    prisma: db as unknown as PrismaService,
    secretStores,
    gates,
    authorization,
    audit: new RecordingCredentialAuditSink(),
  });
  const credential = await db.providerCredential.create({
    data: {
      ownerScope: 'tenant',
      tenantId,
      providerId: 'openai',
      purpose: 'llm',
      credentialKind: 'api_key',
      createdByPrincipalKind: 'user',
      createdBy: PRINCIPAL.id,
    },
  });
  const version = await db.providerCredentialVersion.create({
    data: {
      credentialId: credential.id,
      version: 1,
      secretBackend: SecretBackend.fake,
      externalReference,
      externalVersion: 1,
      state: CredentialVersionState.active,
      correlationId: randomUUID(),
      createdByPrincipalKind: 'user',
      createdBy: PRINCIPAL.id,
      activatedAt: new Date(),
    },
  });
  await makeBudgetPolicy(tenantId, 'input_tokens');
  await makeBudgetPolicy(tenantId, 'output_tokens');
  const env: TenantEnv = {
    tenantId,
    credentialId: credential.id,
    versionId: version.id,
    resolvers: resolver,
    budget: new ResourceBudgetService(db),
    outboxId: await makeOutbox(tenantId),
  };
  envs.set(name, env);
  return env;
}

function gatewayFor(
  tenant: TenantEnv,
  options: {
    repository?: ExternalEffectBindingRepository;
    catalog?: typeof TEST_CATALOG;
    transport?: FakeTransport;
    dnsLookup?: DnsLookup;
    authorization?: ExternalEffectAuthorizationPort;
    externalEffectsEnabled?: () => boolean;
    newAttemptToken?: () => string;
    credentials?: ExternalEffectGatewayDeps['credentials'];
  } = {},
) {
  const transport = options.transport ?? new FakeTransport();
  const authorization = options.authorization ?? new AllowAuthorization();
  const repository = options.repository ?? new ExternalEffectBindingRepository(db);
  const gateway = new ExternalEffectGateway({
    repository,
    catalog: options.catalog ?? TEST_CATALOG,
    credentials: options.credentials ?? tenant.resolvers,
    budgets: tenant.budget,
    authorization,
    transport,
    dnsLookup: options.dnsLookup ?? PUBLIC_LOOKUP,
    externalEffectsEnabled: options.externalEffectsEnabled ?? (() => true),
    now: () => new Date(),
    ...(options.newAttemptToken ? { newAttemptToken: options.newAttemptToken } : {}),
  });
  return { gateway, transport, authorization, repository };
}

function inputFor(
  tenant: TenantEnv,
  overrides: Partial<{
    effectId: string;
    payload: Record<string, unknown>;
    idempotencyKey: string;
    attemptOrdinal: number;
  }> = {},
) {
  return {
    tenantId: tenant.tenantId,
    principal: PRINCIPAL,
    credentialOwner: { scope: 'tenant' as const, tenantId: tenant.tenantId },
    effect: { kind: 'outbox_event' as const, id: overrides.effectId ?? tenant.outboxId },
    operation: 'llm.generate',
    payload: overrides.payload ?? { prompt: 'hello' },
    attemptOrdinal: overrides.attemptOrdinal ?? 1,
    correlationId: randomUUID(),
    explicitIdempotencyKey: overrides.idempotencyKey ?? `idem-${randomUUID()}`,
  };
}

async function expectExternalError(
  promise: Promise<unknown>,
  code: string,
): Promise<ExternalEffectError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ExternalEffectError);
    expect((error as ExternalEffectError).code).toBe(code);
    return error as ExternalEffectError;
  }
  throw new Error(`Expected external effect error ${code}`);
}

async function bindingFor(tenantId: string, id: string) {
  return db.externalEffectBinding.findFirstOrThrow({ where: { tenantId, id } });
}

async function reservationsFor(tenantId: string, logicalRequestId: string) {
  return db.usageReservation.findMany({
    where: { tenantId, logicalRequestId },
    orderBy: { unit: 'asc' },
  });
}

function directBindingData(
  tenant: TenantEnv,
  effectId: string,
  credentialId: string,
  overrides: Partial<{
    providerId: string;
    operation: string;
    idempotencyKey: string;
    attemptOrdinal: number;
    requestHash: string;
  }> = {},
) {
  return {
    tenantId: tenant.tenantId,
    effectKind: 'outbox_event' as const,
    effectId,
    providerId: overrides.providerId ?? 'openai',
    operation: overrides.operation ?? 'llm.generate',
    credentialReferenceId: credentialId,
    credentialVersion: 1,
    attemptToken: randomUUID(),
    attemptOrdinal: overrides.attemptOrdinal ?? 1,
    idempotencyMode: 'provider_key',
    idempotencyKey: overrides.idempotencyKey ?? `seed-${randomUUID()}`,
    requestHash: overrides.requestHash ?? 'c'.repeat(64),
    intentSnapshot: { url: DESTINATION.url, pinnedAddress: '93.184.216.34' },
    principalKind: 'user',
    principalId: PRINCIPAL.id,
    correlationId: randomUUID(),
  };
}

beforeAll(async () => {
  await migrateIsolatedDatabase(admin, database);
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${database}`;
  url.searchParams.delete('schema');
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const user = await db.user.create({
    data: {
      email: `f3-${randomUUID()}@example.test`,
      hashedPassword: 'synthetic-not-a-hash',
    },
  });
  testUserId = user.id;
  tenantA = await setupTenantEnvironment('tenant-a');
  tenantB = await setupTenantEnvironment('tenant-b');
}, 120_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
}, 60_000);

describe('migration 104 physical catalogue and default-off posture', () => {
  it('seeds the closed catalogue all blocked and an ungranted catalogue permission', async () => {
    const catalog = await db.providerOperationCatalog.findMany();
    expect(catalog).toHaveLength(12);
    expect(catalog.every((row) => row.availability === 'blocked')).toBe(true);
    expect(catalog.every((row) => row.requiresHumanApproval)).toBe(true);
    const permission = await db.permission.findUniqueOrThrow({
      where: { slug: 'tenant.tools.external.execute' },
    });
    expect(permission.module).toBe('tenant');
    expect(permission.isSystem).toBe(true);
    expect(permission.isActive).toBe(true);
    const roleGrants = await db.rolePermission.count({
      where: { permissionId: permission.id },
    });
    const tenantGrants = await db.tenantRolePermission.count({
      where: { permissionId: permission.id },
    });
    expect(roleGrants).toBe(0);
    expect(tenantGrants).toBe(0);
  });

  it('rejects any catalogue mutation so enabling requires a migration', async () => {
    await expect(
      db.providerOperationCatalog.update({
        where: { providerId_operation: { providerId: 'openai', operation: 'llm.generate' } },
        data: { availability: 'enabled' },
      }),
    ).rejects.toBeTruthy();
    await expect(
      db.providerOperationCatalog.delete({
        where: { providerId_operation: { providerId: 'openai', operation: 'llm.generate' } },
      }),
    ).rejects.toBeTruthy();
    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO provider_operation_catalog
          (provider_id, operation, purpose, credential_operation, budget_operation,
           idempotency_mode, transport_profile, availability, requires_human_approval)
         VALUES ('evil', 'evil.operation', 'llm', 'llm.generate', 'ai.generate',
           'provider_key', 'https_json', 'enabled', FALSE)`,
      ),
    ).rejects.toBeTruthy();
  });

  it('keeps external_tools globally and per tenant disabled by default', async () => {
    expect(env.EXTERNAL_EFFECTS_ENABLED).toBe(false);
    const service = new TenantCapabilityService(db as unknown as PrismaService);
    expect(await service.isEnabledForTenant(tenantA.tenantId, 'external_tools')).toBe(false);
    const snapshot = await service.resolveSnapshot(tenantA.tenantId);
    expect(snapshot.externalTools).toBe(false);
    const rows = await service.listForTenant(tenantA.tenantId);
    expect(rows.find((row) => row.capability === 'external_tools')).toMatchObject({
      enabled: false,
      globallyAvailable: false,
      effectivelyEnabled: false,
    });

    // Even an explicit tenant row cannot turn it on while the global gate is off.
    await db.tenantCapability.create({
      data: {
        tenantId: tenantA.tenantId,
        capability: 'external_tools',
        enabled: true,
        enabledAt: new Date(),
        enabledBy: testUserId,
        reason: 'test-only-row',
      },
    });
    expect(await service.isEnabledForTenant(tenantA.tenantId, 'external_tools')).toBe(false);
    expect((await service.resolveSnapshot(tenantA.tenantId)).externalTools).toBe(false);

    const gateOverride = new TenantCapabilityService(db as unknown as PrismaService, {
      external_tools: () => true,
    });
    expect(await gateOverride.isEnabledForTenant(tenantA.tenantId, 'external_tools')).toBe(true);
    await db.tenantCapability.delete({
      where: {
        tenantId_capability: { tenantId: tenantA.tenantId, capability: 'external_tools' },
      },
    });
  });
});

describe('durable binding integrity triggers', () => {
  it('rejects binding another tenant effect or a mismatched credential', async () => {
    const eventA = await makeOutbox(tenantA.tenantId);
    const eventB = await makeOutbox(tenantB.tenantId);
    await expect(
      db.externalEffectBinding.create({
        data: directBindingData(tenantA, eventB, tenantA.credentialId),
      }),
    ).rejects.toBeTruthy();

    // A credential from tenant B cannot back tenant A's effect.
    await expect(
      db.externalEffectBinding.create({
        data: directBindingData(tenantA, eventA, tenantB.credentialId),
      }),
    ).rejects.toBeTruthy();

    // The credential provider must match the catalogued operation provider.
    const anthropicCredential = await db.providerCredential.create({
      data: {
        ownerScope: 'tenant',
        tenantId: tenantA.tenantId,
        providerId: 'anthropic',
        purpose: 'llm',
        credentialKind: 'api_key',
        createdByPrincipalKind: 'user',
        createdBy: PRINCIPAL.id,
      },
    });
    await expect(
      db.externalEffectBinding.create({
        data: directBindingData(tenantA, eventA, anthropicCredential.id),
      }),
    ).rejects.toBeTruthy();

    const valid = await db.externalEffectBinding.create({
      data: directBindingData(tenantA, eventA, tenantA.credentialId),
    });
    expect(valid.status).toBe('authorized');
  });

  it('requires a durable hold before dispatch and binds one matching reservation per effect', async () => {
    const event = await makeOutbox(tenantA.tenantId);
    const requestHash = 'd'.repeat(64);
    const logicalRequestId = `link-${randomUUID()}`;
    const reservation = await tenantA.budget.reserve({
      tenantId: tenantA.tenantId,
      providerId: 'openai',
      operation: 'ai.generate',
      logicalRequestId,
      attemptOrdinal: 1,
      requestHash,
      deadlineAt: new Date(Date.now() + 60_000),
      units: [{ unit: 'input_tokens', quantity: 5 }],
      actor: PRINCIPAL.id,
      correlationId: randomUUID(),
      evidence: { source: 'test' },
    });
    const binding = await db.externalEffectBinding.create({
      data: directBindingData(tenantA, event, tenantA.credentialId, {
        idempotencyKey: logicalRequestId,
        requestHash,
      }),
    });
    await expect(
      db.externalEffectBinding.update({
        where: { id: binding.id },
        data: { status: 'in_flight' },
      }),
    ).rejects.toBeTruthy();

    await expect(
      db.externalEffectBudgetBinding.create({
        data: {
          tenantId: tenantA.tenantId,
          bindingId: binding.id,
          reservationId: reservation.reservationIds[0]!,
          unit: 'output_tokens',
        },
      }),
    ).rejects.toBeTruthy();
    await expect(
      db.externalEffectBudgetBinding.create({
        data: {
          tenantId: tenantB.tenantId,
          bindingId: binding.id,
          reservationId: reservation.reservationIds[0]!,
          unit: 'input_tokens',
        },
      }),
    ).rejects.toBeTruthy();

    const linked = await db.externalEffectBudgetBinding.create({
      data: {
        tenantId: tenantA.tenantId,
        bindingId: binding.id,
        reservationId: reservation.reservationIds[0]!,
        unit: 'input_tokens',
      },
    });
    expect(linked.unit).toBe('input_tokens');
    const dispatched = await db.externalEffectBinding.update({
      where: { id: binding.id },
      data: { status: 'in_flight' },
    });
    expect(dispatched.status).toBe('in_flight');

    // A released hold is not an active reservation and cannot back an effect.
    const secondEvent = await makeOutbox(tenantA.tenantId);
    const secondKey = `released-${randomUUID()}`;
    const secondHash = '9'.repeat(64);
    const released = await tenantA.budget.reserve({
      tenantId: tenantA.tenantId,
      providerId: 'openai',
      operation: 'ai.generate',
      logicalRequestId: secondKey,
      attemptOrdinal: 1,
      requestHash: secondHash,
      deadlineAt: new Date(Date.now() + 60_000),
      units: [{ unit: 'input_tokens', quantity: 5 }],
      actor: PRINCIPAL.id,
      correlationId: randomUUID(),
      evidence: { source: 'test' },
    });
    await tenantA.budget.settle({
      tenantId: tenantA.tenantId,
      reservationId: released.reservationIds[0]!,
      outcome: 'released',
      actor: PRINCIPAL.id,
      reason: 'test_release',
      evidence: { kind: 'not_invoked', reference: 'test_release' },
    });
    const second = await db.externalEffectBinding.create({
      data: directBindingData(tenantA, secondEvent, tenantA.credentialId, {
        idempotencyKey: secondKey,
        requestHash: secondHash,
      }),
    });
    await expect(
      db.externalEffectBudgetBinding.create({
        data: {
          tenantId: tenantA.tenantId,
          bindingId: second.id,
          reservationId: released.reservationIds[0]!,
          unit: 'input_tokens',
        },
      }),
    ).rejects.toBeTruthy();
  });

  it('keeps identity immutable, requires transport evidence, fences terminal states and makes evidence append-only', async () => {
    const event = await makeOutbox(tenantA.tenantId);
    const requestHash = 'e'.repeat(64);
    const logicalRequestId = `fence-${randomUUID()}`;
    const reservation = await tenantA.budget.reserve({
      tenantId: tenantA.tenantId,
      providerId: 'openai',
      operation: 'ai.generate',
      logicalRequestId,
      attemptOrdinal: 1,
      requestHash,
      deadlineAt: new Date(Date.now() + 60_000),
      units: [{ unit: 'input_tokens', quantity: 5 }],
      actor: PRINCIPAL.id,
      correlationId: randomUUID(),
      evidence: { source: 'test' },
    });
    const repository = new ExternalEffectBindingRepository(db);
    const attemptToken = randomUUID();
    const opened = await repository.openDispatch({
      tenantId: tenantA.tenantId,
      effectKind: 'outbox_event',
      effectId: event,
      providerId: 'openai',
      operation: 'llm.generate',
      credentialReferenceId: tenantA.credentialId,
      credentialVersion: 1,
      attemptToken,
      attemptOrdinal: 1,
      idempotencyMode: 'provider_key',
      idempotencyKey: logicalRequestId,
      requestHash,
      intentSnapshot: { url: DESTINATION.url },
      principalKind: 'user',
      principalId: PRINCIPAL.id,
      correlationId: randomUUID(),
      actor: PRINCIPAL.id,
      reservations: [
        { reservationId: reservation.reservationIds[0]!, unit: 'input_tokens' },
      ],
    });
    expect(opened.kind).toBe('dispatched');
    if (opened.kind !== 'dispatched') throw new Error('unreachable');
    const bindingId = opened.bindingId;

    await expect(
      db.externalEffectBinding.update({
        where: { id: bindingId },
        data: { attemptToken: randomUUID() },
      }),
    ).rejects.toBeTruthy();
    await expect(
      db.externalEffectBinding.update({
        where: { id: bindingId },
        data: { intentSnapshot: { url: 'https://evil.test' } },
      }),
    ).rejects.toBeTruthy();

    // Confirmed requires transport status and response byte evidence.
    await expect(
      db.externalEffectBinding.update({
        where: { id: bindingId },
        data: {
          status: 'confirmed',
          finishedAt: new Date(),
          resultHash: 'f'.repeat(64),
          errorCode: null,
        },
      }),
    ).rejects.toBeTruthy();

    const evidenceBefore = await db.externalEffectEvidence.findMany({
      where: { tenantId: tenantA.tenantId, bindingId },
      orderBy: { evidenceKey: 'asc' },
    });
    expect(evidenceBefore.map((row) => row.evidenceKey)).toEqual([
      'authorized',
      'dispatched',
    ]);

    const stale = await repository.completeInFlight({
      tenantId: tenantA.tenantId,
      bindingId,
      attemptToken: randomUUID(),
      status: 'confirmed',
      resultHash: 'f'.repeat(64),
      httpStatus: 200,
      responseBytes: 12,
      actor: PRINCIPAL.id,
    });
    expect(stale.applied).toBe(false);
    expect((await bindingFor(tenantA.tenantId, bindingId)).status).toBe('in_flight');

    const completed = await repository.completeInFlight({
      tenantId: tenantA.tenantId,
      bindingId,
      attemptToken,
      status: 'confirmed',
      resultHash: 'f'.repeat(64),
      httpStatus: 200,
      responseBytes: 12,
      actor: PRINCIPAL.id,
    });
    expect(completed.applied).toBe(true);
    await expect(
      db.externalEffectBinding.update({
        where: { id: bindingId },
        data: { status: 'failed', errorCode: 'tamper' },
      }),
    ).rejects.toBeTruthy();
    const evidenceRow = await db.externalEffectEvidence.findFirstOrThrow({
      where: { tenantId: tenantA.tenantId, bindingId, evidenceKey: 'response' },
    });
    await expect(
      db.externalEffectEvidence.update({
        where: { id: evidenceRow.id },
        data: { reason: 'tamper' },
      }),
    ).rejects.toBeTruthy();
    await expect(
      db.externalEffectEvidence.delete({ where: { id: evidenceRow.id } }),
    ).rejects.toBeTruthy();
  });
});

describe('external effect gateway with real PostgreSQL', () => {
  it('denies by default when the gate is off and blocks all production operations', async () => {
    const client = new FakeTransport();
    const defaultGateway = new ExternalEffectGateway({
      repository: new ExternalEffectBindingRepository(db),
      catalog: TEST_CATALOG,
      credentials: tenantA.resolvers,
      budgets: tenantA.budget,
      authorization: new AllowAuthorization(),
      transport: client,
      dnsLookup: PUBLIC_LOOKUP,
    });
    const input = inputFor(tenantA);
    await expectExternalError(defaultGateway.execute(input), 'gate_disabled');

    const productionGateway = new ExternalEffectGateway({
      repository: new ExternalEffectBindingRepository(db),
      catalog: PRODUCTION_EXTERNAL_OPERATION_CATALOG,
      credentials: tenantA.resolvers,
      budgets: tenantA.budget,
      authorization: new AllowAuthorization(),
      transport: client,
      dnsLookup: PUBLIC_LOOKUP,
      externalEffectsEnabled: () => true,
    });
    await expectExternalError(productionGateway.execute(input), 'operation_blocked');
    expect(client.requests).toHaveLength(0);
    expect(
      await db.externalEffectBinding.count({
        where: { tenantId: tenantA.tenantId, idempotencyKey: input.explicitIdempotencyKey },
      }),
    ).toBe(0);
  });

  it('commits intent and budget holds before transport, validates output and settles exactly once', async () => {
    const { gateway, transport } = gatewayFor(tenantA);
    let bindingStatusAtSend: string | undefined;
    let reservationStatusesAtSend: string[] = [];
    let linkCountAtSend = 0;
    transport.onSend = async () => {
      const binding = await db.externalEffectBinding.findFirst({
        where: { tenantId: tenantA.tenantId },
        orderBy: { createdAt: 'desc' },
      });
      bindingStatusAtSend = binding?.status;
      if (binding) {
        const links = await db.externalEffectBudgetBinding.findMany({
          where: { tenantId: tenantA.tenantId, bindingId: binding.id },
        });
        linkCountAtSend = links.length;
        reservationStatusesAtSend = (
          await db.usageReservation.findMany({
            where: { tenantId: tenantA.tenantId, id: { in: links.map((l) => l.reservationId) } },
          })
        ).map((row) => row.status);
      }
    };
    transport.response = {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        accepted: true,
        echo: 'ok',
        tenantId: 'attacker-tenant',
        permissions: ['*'],
        reservationId: 'injected',
      }),
      bytes: 0,
    };
    const effectId = await makeOutbox(tenantA.tenantId);
    const input = inputFor(tenantA, { effectId });
    const result = await gateway.execute(input);
    expect(result).toMatchObject({
      status: 'confirmed',
      replayed: false,
      output: { accepted: true, echo: 'ok' },
      strippedAuthorityFields: true,
    });
    if (result.status !== 'confirmed') throw new Error('unreachable');
    expect(bindingStatusAtSend).toBe('in_flight');
    expect(linkCountAtSend).toBe(2);
    expect(reservationStatusesAtSend).toEqual(['reserved', 'reserved']);
    expect(transport.requests).toHaveLength(1);
    const request = transport.requests[0]!;
    expect(request.pinnedAddress).toBe('93.184.216.34');
    expect(request.hostname).toBe('api.provider.test');
    expect(request.headers.authorization).toBe(`Bearer ${SENTINEL}`);
    expect(request.headers['x-tenant']).toBeUndefined();

    const binding = await bindingFor(tenantA.tenantId, result.bindingId);
    expect(binding.status).toBe('confirmed');
    expect(binding.httpStatus).toBe(200);
    expect(binding.responseBytes).toBe(Buffer.byteLength(transport.response.body));
    expect(binding.resultHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(binding.intentSnapshot)).not.toContain(SENTINEL);
    expect(JSON.stringify(binding.intentSnapshot)).toContain('93.184.216.34');

    const reservations = await reservationsFor(
      tenantA.tenantId,
      input.explicitIdempotencyKey!,
    );
    expect(reservations).toHaveLength(2);
    expect(reservations.every((row) => row.status === 'settled')).toBe(true);
    const periods = await db.resourceBudgetPeriod.findMany({
      where: { tenantId: tenantA.tenantId, providerId: 'openai' },
    });
    expect(periods.reduce((sum, row) => sum + Number(row.consumedAmount), 0)).toBeGreaterThanOrEqual(7);

    const evidence = await db.externalEffectEvidence.findMany({
      where: { tenantId: tenantA.tenantId, bindingId: result.bindingId },
      orderBy: { evidenceKey: 'asc' },
    });
    expect(evidence.map((row) => row.evidenceKey)).toEqual([
      'authorized',
      'dispatched',
      'response',
    ]);
    expect(JSON.stringify(evidence)).not.toContain(SENTINEL);
    expect(JSON.stringify(result)).not.toContain(SENTINEL);

    const transportCalls = transport.requests.length;
    const replay = await gateway.execute(input);
    expect(replay).toMatchObject({ status: 'confirmed', replayed: true });
    expect(transport.requests).toHaveLength(transportCalls);
    expect(
      await db.externalEffectBinding.count({
        where: { tenantId: tenantA.tenantId, idempotencyKey: input.explicitIdempotencyKey },
      }),
    ).toBe(1);
    expect(
      await db.externalEffectEvidence.count({
        where: { tenantId: tenantA.tenantId, bindingId: result.bindingId },
      }),
    ).toBe(3);

    await expectExternalError(
      gateway.execute(
        inputFor(tenantA, {
          effectId,
          idempotencyKey: input.explicitIdempotencyKey,
          payload: { prompt: 'different payload' },
        }),
      ),
      'incompatible_replay',
    );
    expect(transport.requests).toHaveLength(transportCalls);
  });

  it('rejects a concurrent attempt while the durable binding is in flight', async () => {
    const { gateway, transport } = gatewayFor(tenantA);
    let release!: () => void;
    const blocker = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const atTransport = new Promise<void>((resolve) => {
      entered = resolve;
    });
    transport.beforeResponse = async () => {
      entered();
      await blocker;
    };
    const effectId = await makeOutbox(tenantA.tenantId);
    const input = inputFor(tenantA, { effectId });
    const first = gateway.execute(input);
    await atTransport;
    await expectExternalError(gateway.execute(input), 'in_flight_conflict');
    release();
    await expect(first).resolves.toMatchObject({ status: 'confirmed' });
    expect(transport.requests).toHaveLength(1);
  });

  it('rejects hostile payloads and private destinations before any hold or binding', async () => {
    const { gateway, transport } = gatewayFor(tenantA);
    const hostileKey = `hostile-${randomUUID()}`;
    await expectExternalError(
      gateway.execute(
        inputFor(tenantA, {
          idempotencyKey: hostileKey,
          payload: { nested: { url: 'https://evil.test' } },
        }),
      ),
      'request_rejected',
    );
    expect(transport.requests).toHaveLength(0);
    expect(
      await db.usageReservation.count({
        where: { tenantId: tenantA.tenantId, logicalRequestId: hostileKey },
      }),
    ).toBe(0);

    const privateGateway = gatewayFor(tenantA, {
      dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
    });
    const privateKey = `private-${randomUUID()}`;
    await expectExternalError(
      privateGateway.gateway.execute(inputFor(tenantA, { idempotencyKey: privateKey })),
      'destination_blocked',
    );
    expect(privateGateway.transport.requests).toHaveLength(0);
    expect(
      await db.usageReservation.count({
        where: { tenantId: tenantA.tenantId, logicalRequestId: privateKey },
      }),
    ).toBe(0);
    expect(
      await db.externalEffectBinding.count({
        where: { tenantId: tenantA.tenantId, idempotencyKey: privateKey },
      }),
    ).toBe(0);
  });

  it('denies cross-tenant effect ownership and releases the unused hold', async () => {
    const { gateway, transport } = gatewayFor(tenantA);
    const key = `cross-${randomUUID()}`;
    await expectExternalError(
      gateway.execute(inputFor(tenantA, { idempotencyKey: key, effectId: tenantB.outboxId })),
      'effect_not_owned',
    );
    expect(transport.requests).toHaveLength(0);
    expect(
      await db.externalEffectBinding.count({
        where: { tenantId: tenantA.tenantId, idempotencyKey: key },
      }),
    ).toBe(0);
    const reservations = await reservationsFor(tenantA.tenantId, key);
    expect(reservations).toHaveLength(2);
    expect(reservations.every((row) => row.status === 'released')).toBe(true);
  });

  it('revalidates the live credential version and fails closed on revocation', async () => {
    const tenantC = await setupTenantEnvironment('tenant-c');
    const repository = new ExternalEffectBindingRepository(db);
    const originalOpen = repository.openDispatch.bind(repository);
    repository.openDispatch = async (command: OpenDispatchCommand): Promise<OpenDispatchResult> => {
      const opened = await originalOpen(command);
      if (opened.kind === 'dispatched') {
        await db.providerCredentialVersion.update({
          where: { id: tenantC.versionId },
          data: { state: CredentialVersionState.revoked, revokedAt: new Date() },
        });
      }
      return opened;
    };
    const { gateway, transport } = gatewayFor(tenantC, { repository });
    const input = inputFor(tenantC);
    const result = await gateway.execute(input);
    expect(result).toMatchObject({
      status: 'failed',
      replayed: false,
      errorCode: 'credential_revoked',
    });
    expect(transport.requests).toHaveLength(0);
    if (result.status !== 'failed') throw new Error('unreachable');
    const binding = await bindingFor(tenantC.tenantId, result.bindingId);
    expect(binding.status).toBe('failed');
    expect(binding.errorCode).toBe('credential_revoked');
    const reservations = await reservationsFor(tenantC.tenantId, input.explicitIdempotencyKey!);
    expect(reservations.every((row) => row.status === 'released')).toBe(true);
  });

  it('contains an uncertain transport outcome, keeps the hold and never auto-retries', async () => {
    const { gateway, transport } = gatewayFor(tenantA);
    transport.error = new ExternalTransportError('timeout', 'synthetic timeout');
    const effectId = await makeOutbox(tenantA.tenantId);
    const input = inputFor(tenantA, { effectId });
    const first = await gateway.execute(input);
    expect(first).toMatchObject({
      status: 'uncertain',
      replayed: false,
      errorCode: 'timeout',
    });
    const sends = transport.requests.length;
    if (first.status !== 'uncertain') throw new Error('unreachable');
    const binding = await bindingFor(tenantA.tenantId, first.bindingId);
    expect(binding.status).toBe('uncertain');
    expect(binding.errorCode).toBe('timeout');
    const reservations = await reservationsFor(tenantA.tenantId, input.explicitIdempotencyKey!);
    expect(reservations).toHaveLength(2);
    expect(reservations.every((row) => row.status === 'uncertain')).toBe(true);

    const replay = await gateway.execute(input);
    expect(replay).toMatchObject({
      status: 'uncertain',
      replayed: true,
      errorCode: 'timeout',
    });
    expect(transport.requests).toHaveLength(sends);
    expect(
      await reservationsFor(tenantA.tenantId, input.explicitIdempotencyKey!),
    ).toHaveLength(2);
    const evidence = await db.externalEffectEvidence.findMany({
      where: { tenantId: tenantA.tenantId, bindingId: first.bindingId },
    });
    expect(evidence.some((row) => row.evidenceKey === 'contained')).toBe(true);
    expect(
      await db.usageReservation.count({
        where: { tenantId: tenantA.tenantId, id: { in: reservations.map((r) => r.id) }, status: 'uncertain' },
      }),
    ).toBe(2);
  });
});
