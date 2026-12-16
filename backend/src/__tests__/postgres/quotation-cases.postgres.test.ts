import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { migrateIsolatedDatabase } from './baseline-schema';
import type { PrismaService } from '../../services/prisma.service';
import type { TenantContext } from '../../services/tenants/tenant-context.service';
import { disabledCapabilitySnapshot } from '../../services/tenants/tenant-capability.catalog';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { QuotationRepository } from '../../services/quotations/quotation.repository';
import { QUOTATION_SCHEMA_DIGEST } from '../../services/quotations/quotation.contract';
import { QuotationService } from '../../services/quotations/quotation.service';
import {
  FakeQuotationAdapter,
  type FakeQuotationScenario,
} from '../../services/quotations/quotation-adapter.fake';

/**
 * Phase 2.8E.5 - real PostgreSQL evidence for the durable quotation case.
 *
 * Two tenants, real ownership rows, a persisted document/extraction chain and
 * an explicitly fake multicotizador. Composite FKs, triggers, state machine,
 * idempotency, fencing and uncertain outcomes are exercised against the real
 * database, never against mocks.
 */

const admin = new PrismaClient();
const database = `nexo_quotation_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let tenantA: string;
let tenantB: string;
let userA: string;
let userB: string;
let citizenA: string;
let citizenB: string;
let conversationA: string;
let conversationB: string;

const sha256 = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');

function contextFor(
  tenantId: string,
  userId: string,
  overrides: Partial<TenantContext> = {},
): TenantContext {
  const capabilities = disabledCapabilitySnapshot();
  capabilities.aiExecution = true;
  return {
    kind: 'tenant',
    tenantStatus: 'active',
    requestId: randomUUID(),
    actorType: 'user',
    userId,
    membershipId: randomUUID(),
    membershipStatus: 'active',
    tenantId,
    tenantSlug: 'test',
    roles: [],
    permissions: [
      TENANT_MESSAGING_READ_PERMISSION_SLUG,
      TENANT_AI_EXECUTION_PERMISSION_SLUG,
    ],
    operationalModulesEnabled: false,
    capabilities,
    branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
    ...overrides,
  } as TenantContext;
}

function service(options: {
  adapter?: FakeQuotationAdapter;
  gate?: boolean;
  adapterGate?: boolean;
  consumer?: boolean;
  now?: Date;
} = {}): QuotationService {
  return new QuotationService({
    repository: new QuotationRepository(db as PrismaService),
    adapter: options.adapter ?? new FakeQuotationAdapter(),
    gate: () => options.gate ?? true,
    simulatedAdapterGate: () => options.adapterGate ?? true,
    consumerAvailable: () => options.consumer ?? true,
    now: () => options.now ?? new Date('2026-06-15T00:00:00.000Z'),
  });
}

interface Chain {
  attachmentId: string;
  documentJobId: string;
  processingResultId: string;
  extractionJobId: string;
  extractionResultId: string;
  fieldIds: Record<string, string>;
}

async function createExtractionChain(
  tenantId: string,
  actorUserId: string,
  values: Record<string, { value: unknown; state?: string }>,
): Promise<Chain> {
  const attachment = await db.attachment.create({
    data: {
      tenantId,
      storageKey: `tenants/${tenantId}/synthetic/${randomUUID()}.pdf`,
      mimeType: 'application/pdf',
      fileSizeBytes: 128n,
      checksumSha256: 'a'.repeat(64),
      originalFilename: 'synthetic.pdf',
      processingState: 'stored',
    },
  });
  const sourceHash = sha256(`source-${randomUUID()}`);
  const documentJob = await db.documentProcessingJob.create({
    data: {
      tenantId,
      attachmentId: attachment.id,
      actorUserId,
      correlationId: randomUUID(),
      sourceContentSha256: sourceHash,
      processingProfile: 'native_then_ocr_v1',
      extractorVersion: 'document-pipeline-1',
      requestHash: sha256(randomUUID()),
      idempotencyKey: sha256(randomUUID()),
      status: 'succeeded',
      deadlineAt: new Date(Date.now() + 3_600_000),
      stopReason: 'completed',
      startedAt: new Date(),
      finishedAt: new Date(),
    },
  });
  const processingResult = await db.documentProcessingResult.create({
    data: {
      tenantId,
      jobId: documentJob.id,
      attachmentId: attachment.id,
      sourceContentSha256: sourceHash,
      extractorVersion: 'document-pipeline-1',
      extractionMethod: 'native_pdf',
      documentClass: 'pdf_text',
      pageCount: 1,
      normalizedTextSha256: sha256('normalized'),
      normalizedTextBytes: 10,
      resultHash: sha256(randomUUID()),
    },
  });
  const schemaDigest = QUOTATION_SCHEMA_DIGEST;
  const extractionJob = await db.structuredExtractionJob.create({
    data: {
      tenantId,
      sourceResultId: processingResult.id,
      attachmentId: attachment.id,
      actorUserId,
      correlationId: randomUUID(),
      sourceContentSha256: sourceHash,
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
      schemaDigest,
      extractorId: 'fake-extraction',
      extractorVersion: 'fake-1',
      configurationHash: sha256(randomUUID()),
      requestHash: sha256(randomUUID()),
      idempotencyKey: sha256(randomUUID()),
      status: 'succeeded',
      deadlineAt: new Date(Date.now() + 3_600_000),
      stopReason: 'completed',
      startedAt: new Date(),
      finishedAt: new Date(),
    },
  });
  const extractionResult = await db.structuredExtractionResult.create({
    data: {
      tenantId,
      jobId: extractionJob.id,
      sourceResultId: processingResult.id,
      attachmentId: attachment.id,
      sourceContentSha256: sourceHash,
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
      schemaDigest,
      extractorId: 'fake-extraction',
      extractorVersion: 'fake-1',
      classification: 'vehicle_quotation',
      status: 'succeeded',
      fieldCount: Object.keys(values).length,
      reviewRequiredCount: 0,
      resultHash: sha256(randomUUID()),
    },
  });
  const fieldIds: Record<string, string> = {};
  for (const [name, entry] of Object.entries(values)) {
    const field = await db.structuredExtractionField.create({
      data: {
        tenantId,
        resultId: extractionResult.id,
        fieldName: name,
        fieldType: typeof entry.value === 'boolean' ? 'boolean' : typeof entry.value === 'number' ? 'integer' : 'string',
        state: (entry.state ?? 'validated') as never,
        value: entry.value as never,
        normalizedValue: entry.value as never,
        provenance: {},
        reviewRequired: false,
      },
    });
    fieldIds[name] = field.id;
  }
  return {
    attachmentId: attachment.id,
    documentJobId: documentJob.id,
    processingResultId: processingResult.id,
    extractionJobId: extractionJob.id,
    extractionResultId: extractionResult.id,
    fieldIds,
  };
}

const EXTRACTION_VALUES: Record<string, { value: unknown }> = {
  make: { value: 'Nexo' },
  model: { value: 'Sedan' },
  version: { value: 'Plus' },
  year: { value: 2018 },
  invoiceValue: { value: 250_000 },
  postalCode: { value: '01000' },
  state: { value: 'CDMX' },
  municipality: { value: 'Benito Juarez' },
  personType: { value: 'individual' },
  driverName: { value: 'Synthetic Driver' },
  driverLicense: { value: 'SYN-123456' },
  privateUse: { value: true },
  adaptations: { value: false },
  specialEquipment: { value: false },
  armored: { value: false },
};

async function completeCase(
  quotation: QuotationService,
  context: TenantContext,
  caseId: string,
): Promise<void> {
  for (const [field, entry] of Object.entries(EXTRACTION_VALUES)) {
    await quotation.updateField(context, caseId, field, {
      value: entry.value,
      source: 'confirm',
      reason: 'synthetic acceptance review',
    });
  }
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const makeTenant = async (key: string) => {
    const tenant = await db.tenant.create({
      data: {
        name: key,
        slug: `${key}-${randomUUID()}`,
        contactEmail: `${key}-${randomUUID()}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
        status: TenantStatus.active,
      },
    });
    const user = await db.user.create({
      data: {
        email: `${key}-${randomUUID()}@example.test`,
        hashedPassword: 'test-only-hash',
        fullName: key,
        isActive: true,
      },
    });
    const citizen = await db.citizen.create({ data: { tenantId: tenant.id, name: key } });
    const conversation = await db.conversation.create({
      data: { tenantId: tenant.id, citizenId: citizen.id },
    });
    await db.conversationMeta.create({
      data: { conversationId: conversation.id, tenantId: tenant.id },
    });
    return { tenantId: tenant.id, userId: user.id, citizenId: citizen.id, conversationId: conversation.id };
  };
  const a = await makeTenant('quotation-a');
  const b = await makeTenant('quotation-b');
  tenantA = a.tenantId;
  userA = a.userId;
  citizenA = a.citizenId;
  conversationA = a.conversationId;
  tenantB = b.tenantId;
  userB = b.userId;
  citizenB = b.citizenId;
  conversationB = b.conversationId;
}, 240_000);

afterAll(async () => {
  await db?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
    );
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$disconnect();
  }
});

describe('admission and tenant ownership', () => {
  it('is default-off and requires the tenant capability', async () => {
    const context = contextFor(tenantA, userA);
    await expect(
      service({ gate: false }).createCase(context, {}),
    ).rejects.toMatchObject({ code: 'QUOTATION_CASES_DISABLED' });
    await expect(
      service().createCase(
        contextFor(tenantA, userA, {
          capabilities: { ...context.capabilities, aiExecution: false },
        }),
        {},
      ),
    ).rejects.toMatchObject({ code: 'TENANT_CAPABILITY_DISABLED' });
    await expect(
      service().createCase(contextFor(tenantA, userA, { permissions: [] }), {}),
    ).rejects.toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
  });

  it('creates an owned case and hides it from another tenant', async () => {
    const quotation = service();
    const created = await quotation.createCase(contextFor(tenantA, userA), {
      conversationId: conversationA,
      citizenId: citizenA,
    });
    expect(created.status).toBe('draft');
    await expect(
      quotation.getCase(contextFor(tenantB, userB), created.id),
    ).rejects.toMatchObject({ code: 'QUOTATION_CASE_NOT_FOUND' });
  });

  it('refuses a citizen or conversation of another tenant at the composite FK', async () => {
    const quotation = service();
    const created = await quotation.createCase(contextFor(tenantA, userA), {});
    await expect(
      db.quotationCase.update({
        where: { id: created.id },
        data: { citizenId: citizenB, version: { increment: 1 } },
      }),
    ).rejects.toThrow();
  });
});

describe('document linking and field provenance', () => {
  it('links only an owned, succeeded extraction of the same schema', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const created = await quotation.createCase(context, { conversationId: conversationA });
    const chainA = await createExtractionChain(tenantA, userA, EXTRACTION_VALUES);
    const chainB = await createExtractionChain(tenantB, userB, EXTRACTION_VALUES);

    await expect(
      quotation.linkDocument(context, created.id, {
        attachmentId: chainB.attachmentId,
        processingResultId: chainB.processingResultId,
        extractionResultId: chainB.extractionResultId,
      }),
    ).rejects.toMatchObject({ code: 'EXTRACTION_NOT_FOUND' });

    const linked = await quotation.linkDocument(context, created.id, {
      attachmentId: chainA.attachmentId,
      processingResultId: chainA.processingResultId,
      extractionResultId: chainA.extractionResultId,
    });
    expect(linked.documents).toHaveLength(1);
  });

  it('rejects a cross-tenant document reference with a composite FK', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const created = await quotation.createCase(context, {});
    const chainB = await createExtractionChain(tenantB, userB, { make: { value: 'Nexo' } });
    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO quotation_case_documents (id, tenant_id, case_id, attachment_id, linked_by_user_id, created_at)
         VALUES (gen_random_uuid(), '${tenantA}'::uuid, '${created.id}'::uuid, '${chainB.attachmentId}'::uuid, '${userA}'::uuid, clock_timestamp())`,
      ),
    ).rejects.toThrow();
  });

  it('rejects a field citing an extraction result not linked to the case', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const created = await quotation.createCase(context, {});
    const chain = await createExtractionChain(tenantA, userA, { make: { value: 'Nexo' } });
    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO quotation_case_fields
          (id, tenant_id, case_id, field_name, field_type, state, source_kind, value, normalized_value,
           source_extraction_result_id, source_extraction_field_id, provenance, review_required, version, created_at, updated_at)
         VALUES (gen_random_uuid(), '${tenantA}'::uuid, '${created.id}'::uuid, 'make', 'string',
           'validated', 'extraction', '"Nexo"'::jsonb, '"Nexo"'::jsonb,
           '${chain.extractionResultId}'::uuid, '${chain.fieldIds.make}'::uuid, '{}'::jsonb, false, 1,
           clock_timestamp(), clock_timestamp())`,
      ),
    ).rejects.toThrow(/quotation_field_source_not_linked_to_case/);
  });

  it('reaches ready_for_quotation only through the deterministic decision', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const created = await quotation.createCase(context, { conversationId: conversationA });
    const chain = await createExtractionChain(tenantA, userA, EXTRACTION_VALUES);
    await quotation.linkDocument(context, created.id, {
      attachmentId: chain.attachmentId,
      processingResultId: chain.processingResultId,
      extractionResultId: chain.extractionResultId,
    });

    const before = await quotation.getCase(context, created.id);
    expect(before.status).not.toBe('ready_for_quotation');

    await completeCase(quotation, context, created.id);
    const after = await quotation.getCase(context, created.id);
    expect(after.status).toBe('ready_for_quotation');
    expect((after.readiness as { ready?: boolean }).ready).toBe(true);
  });
});

describe('quotation requests, idempotency and recovery', () => {
  async function readyCase(
    quotation: QuotationService,
    context: TenantContext,
  ): Promise<string> {
    const created = await quotation.createCase(context, { conversationId: conversationA });
    const chain = await createExtractionChain(tenantA, userA, EXTRACTION_VALUES);
    await quotation.linkDocument(context, created.id, {
      attachmentId: chain.attachmentId,
      processingResultId: chain.processingResultId,
      extractionResultId: chain.extractionResultId,
    });
    await completeCase(quotation, context, created.id);
    return created.id;
  }

  it('reuses one logical request and one result', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const caseId = await readyCase(quotation, context);
    const first = await quotation.requestQuotation(context, caseId);
    expect(first.replay).toBe(false);
    const replay = await quotation.requestQuotation(context, caseId);
    expect(replay.replay).toBe(true);
    expect(replay.id).toBe(first.id);

    const processed = await quotation.processNext('worker-1');
    expect(processed).toMatchObject({ processed: true, status: 'quoted' });
    const result = await quotation.getResult(context, first.id);
    expect(result.simulated).toBe(true);
    expect(result.status).toBe('quoted');
    expect(await quotation.processNext('worker-1')).toEqual({ processed: false });
  });

  it('admits exactly one request under two concurrent callers', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const caseId = await readyCase(quotation, context);
    const outcomes = await Promise.allSettled([
      quotation.requestQuotation(context, caseId),
      quotation.requestQuotation(context, caseId),
    ]);
    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    expect(fulfilled.length).toBe(2);
    const ids = new Set(
      fulfilled.map((outcome) => (outcome as PromiseFulfilledResult<{ id: string }>).value.id),
    );
    expect(ids.size).toBe(1);
    const rows = await db.quotationRequest.count({ where: { tenantId: tenantA, caseId } });
    expect(rows).toBe(1);
  });

  it('lets only one of two workers claim the same request', async () => {
    const adapter = new FakeQuotationAdapter('success');
    const quotation = service({ adapter });
    const context = contextFor(tenantA, userA);
    const caseId = await readyCase(quotation, context);
    const request = await quotation.requestQuotation(context, caseId);
    // Test-only isolation: earlier scenarios leave other pending requests.
    await db.$executeRawUnsafe(
      `UPDATE quotation_requests SET status = 'cancelled', stop_reason = 'test_isolation',
         finished_at = clock_timestamp(), updated_at = clock_timestamp()
       WHERE tenant_id = '${tenantA}'::uuid AND status = 'pending' AND id <> '${request.id}'::uuid`,
    );
    const outcomes = await Promise.all([
      quotation.processNext('worker-a'),
      quotation.processNext('worker-b'),
    ]);
    expect(outcomes.filter((outcome) => outcome.processed).length).toBe(1);
    const claimed = await db.quotationRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(claimed.attempts).toBe(1);
    expect(await db.quotationResult.count({ where: { requestId: request.id } })).toBe(1);
  });

  it('never resends an uncertain request and keeps its identity', async () => {
    const adapter = new FakeQuotationAdapter('uncertain');
    const quotation = service({ adapter });
    const context = contextFor(tenantA, userA);
    const caseId = await readyCase(quotation, context);
    const request = await quotation.requestQuotation(context, caseId);
    expect(await quotation.processNext('worker-u')).toMatchObject({ status: 'uncertain' });
    expect(await quotation.processNext('worker-u')).toEqual({ processed: false });
    const row = await db.quotationRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.status).toBe('uncertain');
    expect(row.requestHash).toBe(request.requestHash);
    expect(await db.quotationResult.count({ where: { requestId: request.id } })).toBe(1);
    const quotationCase = await db.quotationCase.findUniqueOrThrow({ where: { id: caseId } });
    expect(quotationCase.status).toBe('review_required');
  });

  it('turns an adapter timeout into uncertain, not success', async () => {
    const quotation = service({ adapter: new FakeQuotationAdapter('timeout') });
    const context = contextFor(tenantA, userA);
    const caseId = await readyCase(quotation, context);
    const request = await quotation.requestQuotation(context, caseId);
    expect(await quotation.processNext('worker-t')).toMatchObject({ status: 'uncertain' });
    const result = await quotation.getResult(context, request.id);
    expect(result.status).toBe('uncertain');
    expect(result.warnings).toEqual(
      expect.arrayContaining(['SIMULATED_RESULT', 'UNCERTAIN_NO_AUTOMATIC_RESEND']),
    );
  });

  it('retries a recoverable adapter failure on the same logical request', async () => {
    const quotation = service({ adapter: new FakeQuotationAdapter('recoverable_failure') });
    const context = contextFor(tenantA, userA);
    const caseId = await readyCase(quotation, context);
    const request = await quotation.requestQuotation(context, caseId);
    expect(await quotation.processNext('worker-r')).toMatchObject({ status: 'pending' });
    const again = await quotation.processNext('worker-r');
    expect(again.requestId).toBe(request.id);
    expect(await db.quotationRequest.count({ where: { tenantId: tenantA, caseId } })).toBe(1);
  });

  it('fences a stale attempt token', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const caseId = await readyCase(quotation, context);
    await quotation.requestQuotation(context, caseId);
    const repository = new QuotationRepository(db as PrismaService);
    const claim = await repository.claimNext({ workerId: 'worker-f', leaseSeconds: 30 });
    expect(claim).not.toBeNull();
    const settled = await repository.settle({
      requestId: claim!.requestId,
      attemptToken: randomUUID(),
      settlement: {
        status: 'quoted',
        result: { forged: true },
        resultHash: sha256('forged'),
        outcome: {
          options: [],
          amounts: {},
          warnings: [],
          evidence: {},
          adapterId: 'fake-multiquoter',
          adapterVersion: 'fake-1',
        },
      },
    });
    expect(settled).toBe(false);
    expect(await db.quotationResult.count({ where: { requestId: claim!.requestId } })).toBe(0);
  });

  it('recovers an expired quotation lease and expires an overdue deadline', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const caseId = await readyCase(quotation, context);
    const request = await quotation.requestQuotation(context, caseId);
    const repository = new QuotationRepository(db as PrismaService);

    await db.$executeRawUnsafe(
      `UPDATE quotation_requests
       SET status = 'running', attempt_token = gen_random_uuid(), lease_owner = 'worker-x',
           lease_expires_at = clock_timestamp() - interval '1 second', attempts = 1
       WHERE id = '${request.id}'::uuid`,
    );
    const recovery = await repository.recoverExpired({ maxAttempts: 3 });
    expect(recovery.recovered).toBeGreaterThanOrEqual(1);
    const recovered = await db.quotationRequest.findUnique({ where: { id: request.id } });
    expect(recovered?.status).toBe('pending');
    expect(recovered?.id).toBe(request.id);

    await db.$executeRawUnsafe(
      `UPDATE quotation_requests SET deadline_at = created_at + interval '1 millisecond'
       WHERE id = '${request.id}'::uuid`,
    );
    expect(await repository.expireDeadlines()).toBeGreaterThanOrEqual(1);
    const expired = await db.quotationRequest.findUnique({ where: { id: request.id } });
    expect(expired?.status).toBe('timed_out');
    // A terminal request is never claimed again.
    const nextClaim = await repository.claimNext({ workerId: 'worker-y', leaseSeconds: 30 });
    expect(nextClaim?.requestId).not.toBe(request.id);
  });

  it('cancels a case and never reopens it', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const created = await quotation.createCase(context, {});
    const cancelled = await quotation.cancelCase(context, created.id);
    expect(cancelled.status).toBe('cancelled');
    await expect(
      quotation.updateField(context, created.id, 'make', {
        value: 'Nexo',
        source: 'operator',
        reason: 'late',
      }),
    ).rejects.toMatchObject({ code: 'QUOTATION_CASE_TERMINAL' });
    await expect(
      db.$executeRawUnsafe(
        `UPDATE quotation_cases SET status = 'collecting_information', version = version + 1 WHERE id = '${created.id}'::uuid`,
      ),
    ).rejects.toThrow(/quotation_case_terminal_status/);
  });

  it('rejects a status change without a version increment', async () => {
    const quotation = service();
    const context = contextFor(tenantA, userA);
    const created = await quotation.createCase(context, {});
    await expect(
      db.$executeRawUnsafe(
        `UPDATE quotation_cases SET status = 'collecting_information' WHERE id = '${created.id}'::uuid`,
      ),
    ).rejects.toThrow(/quotation_case_version_not_incremented/);
  });
});
