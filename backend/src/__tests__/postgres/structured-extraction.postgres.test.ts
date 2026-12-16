import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { migrateIsolatedDatabase, dropIsolatedDatabase } from './baseline-schema';
import type { PrismaService } from '../../services/prisma.service';
import type { TenantContext } from '../../services/tenants/tenant-context.service';
import { disabledCapabilitySnapshot } from '../../services/tenants/tenant-capability.catalog';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { StructuredExtractionRepository } from '../../services/extraction/structured-extraction.repository';
import { StructuredExtractionService } from '../../services/extraction/structured-extraction.service';
import { StructuredExtractionWorker } from '../../services/extraction/structured-extraction.worker';
import { DEFAULT_EXTRACTION_SCHEMA_REGISTRY } from '../../services/extraction/extraction-schema.registry';
import {
  FakeStructuredExtractionProvider,
  HostileFakeExtractionProvider,
  ScriptedStructuredExtractionProvider,
  type HostileExtractionMode,
} from '../../services/extraction/extraction-provider.fake';
import { UnavailableStructuredExtractionProvider } from '../../services/extraction/extraction-provider.adapters';
import {
  toStructuredJobDto,
  toStructuredResultDto,
} from '../../services/extraction/structured-extraction.dto';

/**
 * Phase 2.8E.4 - real PostgreSQL evidence for structured extraction.
 *
 * Two tenants, real ownership rows, a persisted document result with real page
 * rows and explicitly fake AI providers. Claim, lease, fencing, recovery and
 * composite ownership are real PostgreSQL, not mocks.
 */

const admin = new PrismaClient();
const database = `nexo_extraction_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let tenantA: string;
let tenantB: string;
let userA: string;
let userB: string;
let membershipA: string;
let repository: StructuredExtractionRepository;
let capabilities: TenantCapabilityService;

const sha256 = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');

function contextFor(
  tenantId: string,
  userId: string,
  overrides: Partial<TenantContext> = {},
): TenantContext {
  const capabilities = disabledCapabilitySnapshot();
  capabilities.messagingMedia = true;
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

function makeService(
  overrides: Partial<ConstructorParameters<typeof StructuredExtractionService>[0]> = {},
): StructuredExtractionService {
  return new StructuredExtractionService({
    repository,
    registry: DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
    provider: { id: 'fake-extraction', version: 'fake-1' },
    gate: () => true,
    consumerAvailable: () => true,
    ...overrides,
  });
}

function makeWorker(
  provider: ConstructorParameters<typeof StructuredExtractionWorker>[0]['provider'],
  overrides: Partial<ConstructorParameters<typeof StructuredExtractionWorker>[0]> = {},
): StructuredExtractionWorker {
  return new StructuredExtractionWorker({
    prisma: db as PrismaService,
    provider,
    registry: DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
    capabilities,
    gate: () => true,
    workerId: `extraction-${randomUUID().slice(0, 8)}`,
    repository,
    heartbeatEnabled: false,
    ...overrides,
  });
}

async function createAttachment(tenantId: string): Promise<string> {
  const row = await db.attachment.create({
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
  return row.id;
}

interface Source {
  attachmentId: string;
  documentJobId: string;
  resultId: string;
  sourceHash: string;
  pageIds: string[];
}

async function createSource(
  tenantId: string,
  actorUserId: string,
  pages: Array<[number, string]>,
): Promise<Source> {
  const attachmentId = await createAttachment(tenantId);
  const sourceHash = sha256(`source-${randomUUID()}`);
  const documentJob = await db.documentProcessingJob.create({
    data: {
      tenantId,
      attachmentId,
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
  const aggregate = pages.map(([number, text]) => `${number}\u0000${text}`).join('\u0001');
  const result = await db.documentProcessingResult.create({
    data: {
      tenantId,
      jobId: documentJob.id,
      attachmentId,
      sourceContentSha256: sourceHash,
      extractorVersion: 'document-pipeline-1',
      extractionMethod: 'native_pdf',
      documentClass: 'pdf_text',
      pageCount: pages.length,
      normalizedTextSha256: sha256(aggregate),
      normalizedTextBytes: pages.reduce((total, [, text]) => total + Buffer.byteLength(text), 0),
      warnings: [],
      quality: {},
      resultHash: sha256(randomUUID()),
    },
  });
  const pageIds: string[] = [];
  for (const [pageNumber, text] of pages) {
    const page = await db.documentProcessingPage.create({
      data: {
        tenantId,
        resultId: result.id,
        pageNumber,
        extractionMethod: 'native_pdf',
        text,
        textSha256: sha256(text),
        charCount: [...text].length,
        warnings: [],
        quality: {},
      },
    });
    pageIds.push(page.id);
  }
  return { attachmentId, documentJobId: documentJob.id, resultId: result.id, sourceHash, pageIds };
}

const MAIN_PAGES: Array<[number, string]> = [
  [1, 'Marca: Honda\nModelo: CR-V\nAño: 2021\nValor factura: 350000\nEquipo: Blindaje nivel 3\nFecha de nacimiento: 1990-05-04'],
  [2, 'Municipio: Zapopan\nEstado: Jalisco'],
];

const mainProvider = (): FakeStructuredExtractionProvider =>
  new FakeStructuredExtractionProvider({
    brand: { value: 'Honda', pageNumber: 1, quote: 'Marca: Honda' },
    model: { value: 'CR-V', pageNumber: 1, quote: 'Modelo: CR-V' },
    year: { value: 2021, pageNumber: 1, quote: 'Año: 2021' },
    municipality: { value: 'Zapopan', pageNumber: 2, quote: 'Municipio: Zapopan' },
    state: { value: 'Jalisco', pageNumber: 2, quote: 'Estado: Jalisco' },
    specialEquipment: { value: 'Blindaje nivel 3', pageNumber: 1, quote: 'Equipo: Blindaje nivel 3' },
  });

async function runExtraction(
  source: Source,
  provider: ConstructorParameters<typeof StructuredExtractionWorker>[0]['provider'] = mainProvider(),
  schemaVersion = 1,
): Promise<{
  jobId: string;
  outcome: Awaited<ReturnType<StructuredExtractionWorker['runOnce']>>;
}> {
  const admitted = await makeService().requestExtraction(
    contextFor(tenantA, userA),
    source.resultId,
    { schemaId: 'vehicle-quotation', schemaVersion },
  );
  const outcome = await makeWorker(provider).runOnce();
  return { jobId: admitted.job.id, outcome };
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });

  const makeTenant = async (key: string): Promise<string> => {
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
    await db.tenantBranding.create({
      data: { tenantId: tenant.id, primaryColor: '#2563EB', secondaryColor: '#0F172A' },
    });
    return tenant.id;
  };
  tenantA = await makeTenant('extraction-a');
  tenantB = await makeTenant('extraction-b');

  const makeUser = async (): Promise<string> =>
    (
      await db.user.create({
        data: {
          email: `extraction-${randomUUID()}@example.test`,
          hashedPassword: 'test-only-hash',
          fullName: 'Synthetic actor',
          isActive: true,
        },
      })
    ).id;
  userA = await makeUser();
  userB = await makeUser();

  const membership = await db.tenantMembership.create({
    data: { tenantId: tenantA, userId: userA, status: 'active', joinedAt: new Date() },
  });
  membershipA = membership.id;
  const role = await db.tenantRole.create({
    data: { tenantId: tenantA, name: 'extraction-role', slug: `extraction-role-${randomUUID()}` },
  });
  for (const slug of [
    TENANT_MESSAGING_READ_PERMISSION_SLUG,
    TENANT_AI_EXECUTION_PERMISSION_SLUG,
  ]) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId: tenantA, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId: tenantA, membershipId: membership.id, tenantRoleId: role.id },
  });
  await db.tenantCapability.create({
    data: {
      tenantId: tenantA,
      capability: 'messaging_media',
      enabled: true,
      enabledAt: new Date(),
      enabledBy: userA,
    },
  });

  repository = new StructuredExtractionRepository(db as PrismaService);
  capabilities = new TenantCapabilityService(db as PrismaService);
});

beforeEach(async () => {
  await db.$executeRaw`
    UPDATE structured_extraction_jobs
    SET status = 'cancelled', attempt_token = NULL, lease_owner = NULL,
        lease_expires_at = NULL, stop_reason = 'test_reset', updated_at = clock_timestamp()
    WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)
      AND status IN ('pending', 'running')`;
});

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('structured extraction admission', () => {
  it('admits an owned succeeded result and replays the same logical extraction', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const service = makeService();
    const first = await service.requestExtraction(contextFor(tenantA, userA), source.resultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    expect(first.replay).toBe(false);
    expect(first.job.status).toBe('pending');
    expect(first.job.schemaVersion).toBe(1);
    const second = await service.requestExtraction(contextFor(tenantA, userA), source.resultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    expect(second.replay).toBe(true);
    expect(second.job.id).toBe(first.job.id);
    expect(await db.structuredExtractionJob.count({ where: { sourceResultId: source.resultId } })).toBe(1);
  });

  it('is default-off and refuses admission without a configured consumer', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const closed = makeService({ gate: () => false });
    await expect(
      closed.requestExtraction(contextFor(tenantA, userA), source.resultId, {
        schemaId: 'vehicle-quotation',
        schemaVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'EXTRACTION_DISABLED' });
    const noConsumer = makeService({ consumerAvailable: () => false });
    await expect(
      noConsumer.requestExtraction(contextFor(tenantA, userA), source.resultId, {
        schemaId: 'vehicle-quotation',
        schemaVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'EXECUTION_CONSUMER_UNAVAILABLE' });
    expect(await db.structuredExtractionJob.count({ where: { sourceResultId: source.resultId } })).toBe(0);
  });

  it('requires both permissions and the media capability', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const service = makeService();
    await expect(
      service.requestExtraction(
        contextFor(tenantA, userA, { permissions: [TENANT_MESSAGING_READ_PERMISSION_SLUG] }),
        source.resultId,
        { schemaId: 'vehicle-quotation', schemaVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
    const noCapability = disabledCapabilitySnapshot();
    await expect(
      service.requestExtraction(
        contextFor(tenantA, userA, { capabilities: noCapability }),
        source.resultId,
        { schemaId: 'vehicle-quotation', schemaVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'TENANT_CAPABILITY_DISABLED' });
  });

  it('hides a foreign result behind one opaque answer', async () => {
    const foreign = await createSource(tenantB, userB, MAIN_PAGES);
    await expect(
      makeService().requestExtraction(contextFor(tenantA, userA), foreign.resultId, {
        schemaId: 'vehicle-quotation',
        schemaVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
  });

  it('rejects an unknown schema and an unknown version', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const service = makeService();
    for (const request of [
      { schemaId: 'unknown-schema', schemaVersion: 1 },
      { schemaId: 'vehicle-quotation', schemaVersion: 999 },
    ]) {
      await expect(
        service.requestExtraction(contextFor(tenantA, userA), source.resultId, request),
      ).rejects.toMatchObject({ code: 'EXTRACTION_SCHEMA_NOT_AVAILABLE' });
    }
  });

  it('rejects an incompatible active replay and allows the other version after settlement', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const service = makeService();
    await service.requestExtraction(contextFor(tenantA, userA), source.resultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    await expect(
      service.requestExtraction(contextFor(tenantA, userA), source.resultId, {
        schemaId: 'vehicle-quotation',
        schemaVersion: 2,
      }),
    ).rejects.toMatchObject({ code: 'EXTRACTION_REPLAY_INCOMPATIBLE' });

    await makeWorker(mainProvider()).runOnce();
    const second = await service.requestExtraction(contextFor(tenantA, userA), source.resultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 2,
    });
    expect(second.job.schemaVersion).toBe(2);
  });

  it('applies tenant backpressure', async () => {
    const service = makeService();
    for (let index = 0; index < 10; index += 1) {
      const source = await createSource(tenantA, userA, MAIN_PAGES);
      await service.requestExtraction(contextFor(tenantA, userA), source.resultId, {
        schemaId: 'vehicle-quotation',
        schemaVersion: 1,
      });
    }
    const eleventh = await createSource(tenantA, userA, MAIN_PAGES);
    await expect(
      service.requestExtraction(contextFor(tenantA, userA), eleventh.resultId, {
        schemaId: 'vehicle-quotation',
        schemaVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'EXTRACTION_BACKPRESSURE' });
  });
});

describe('structured extraction worker', () => {
  it('persists validated fields with verified page evidence', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const { jobId, outcome } = await runExtraction(source);
    expect(outcome.kind).toBe('succeeded');

    const job = await repository.findForTenant(tenantA, jobId);
    expect(job?.status).toBe('succeeded');
    const result = await repository.findResultForTenant(tenantA, job!.result!.id);
    expect(result?.status).toBe('succeeded');
    const brand = result!.fields.find((field) => field.fieldName === 'brand')!;
    expect(brand.state).toBe('validated');
    expect(brand.value).toBe('Honda');
    expect(brand.evidence).toHaveLength(1);
    const page = await db.documentProcessingPage.findUniqueOrThrow({
      where: { id: brand.evidence[0].pageId },
    });
    expect(page.text.slice(brand.evidence[0].startOffset, brand.evidence[0].endOffset)).toBe(
      'Marca: Honda',
    );
    expect(brand.evidence[0].quoteSha256).toBe(sha256('Marca: Honda'));
  });

  it('keeps missing values missing and flags sensitive/confirmation fields', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const provider = new FakeStructuredExtractionProvider({
      brand: { value: 'Honda', pageNumber: 1, quote: 'Marca: Honda' },
      dateOfBirth: { value: '1990-05-04', pageNumber: 1, quote: 'Fecha de nacimiento: 1990-05-04' },
      invoiceValue: { value: 35_000_000, pageNumber: 1, quote: 'Valor factura: 350000' },
    });
    const { jobId } = await runExtraction(source, provider);
    const job = await repository.findForTenant(tenantA, jobId);
    const result = await repository.findResultForTenant(tenantA, job!.result!.id);
    const byName = (name: string) => result!.fields.find((field) => field.fieldName === name)!;
    expect(byName('year').state).toBe('missing');
    expect(byName('year').value).toBeNull();
    expect(byName('dateOfBirth').state).toBe('validated');
    expect(byName('dateOfBirth').reviewReason).toBe('sensitive_field_review');
    expect(byName('invoiceValue').reviewReason).toBe('customer_confirmation_required');
  });

  it('contains an unknown classification without granting anything', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const provider = new FakeStructuredExtractionProvider(
      { brand: { value: 'Honda', pageNumber: 1, quote: 'Marca: Honda' } },
      'approved_quotation',
    );
    const { jobId } = await runExtraction(source, provider);
    const job = await repository.findForTenant(tenantA, jobId);
    expect(job?.result?.classification).toBe('unknown');
  });

  it.each<HostileExtractionMode>(['unknown_field', 'authority_fields', 'quotation_approved'])(
    'blocks output outside the schema: %s',
    async (mode) => {
      const source = await createSource(tenantA, userA, MAIN_PAGES);
      const { jobId, outcome } = await runExtraction(source, new HostileFakeExtractionProvider(mode));
      expect(outcome.kind).toBe('blocked');
      const job = await repository.findForTenant(tenantA, jobId);
      expect(job?.status).toBe('blocked');
      expect(job?.result).toBeNull();
    },
  );

  it.each<HostileExtractionMode>(['fabricated_evidence', 'invalid_offsets'])(
    'rejects invented evidence as a rejected field: %s',
    async (mode) => {
      const source = await createSource(tenantA, userA, MAIN_PAGES);
      const { jobId } = await runExtraction(source, new HostileFakeExtractionProvider(mode));
      const job = await repository.findForTenant(tenantA, jobId);
      const result = await repository.findResultForTenant(tenantA, job!.result!.id);
      const brand = result!.fields.find((field) => field.fieldName === 'brand')!;
      expect(brand.state).toBe('rejected');
      expect(brand.evidence).toEqual([]);
    },
  );

  it('records contradictory candidate values without choosing one', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const provider = new ScriptedStructuredExtractionProvider(() => ({
      providerId: 'fake-extraction',
      providerVersion: 'fake-1',
      classification: 'vehicle_insurance_policy',
      fields: [
        { field: 'brand', value: 'Honda', pageNumber: 1, quote: 'Marca: Honda' },
        { field: 'brand', value: 'Toyota', pageNumber: 1, quote: 'Marca: Honda' },
      ],
    }));
    const { jobId } = await runExtraction(source, provider);
    const job = await repository.findForTenant(tenantA, jobId);
    const result = await repository.findResultForTenant(tenantA, job!.result!.id);
    const brand = result!.fields.find((field) => field.fieldName === 'brand')!;
    expect(brand.state).toBe('contradictory');
    expect(brand.value).toBeNull();
  });

  it('never turns provider confidence into a confirmed state', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const provider = new ScriptedStructuredExtractionProvider(() => ({
      providerId: 'fake-extraction',
      providerVersion: 'fake-1',
      classification: 'vehicle_insurance_policy',
      fields: [
        {
          field: 'brand',
          value: 'Honda',
          pageNumber: 1,
          quote: 'Marca: Honda',
          providerConfidence: 0.99,
        },
      ],
    }));
    const { jobId } = await runExtraction(source, provider);
    const job = await repository.findForTenant(tenantA, jobId);
    const result = await repository.findResultForTenant(tenantA, job!.result!.id);
    expect(result!.fields.find((field) => field.fieldName === 'brand')!.state).toBe('validated');
    expect(await db.structuredExtractionField.count({ where: { state: 'confirmed' } })).toBe(0);
  });

  it('blocks honestly when no semantic provider is authorized', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const { jobId, outcome } = await runExtraction(
      source,
      new UnavailableStructuredExtractionProvider(),
    );
    expect(outcome.kind).toBe('blocked');
    expect((await repository.findForTenant(tenantA, jobId))?.lastErrorCode).toBe(
      'extraction_provider_unavailable',
    );
  });

  it('blocks when the source hash no longer matches the admitted job', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    await makeService().requestExtraction(contextFor(tenantA, userA), source.resultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    await db.documentProcessingResult.update({
      where: { id: source.resultId },
      data: { sourceContentSha256: '0'.repeat(64) },
    });
    const outcome = await makeWorker(mainProvider()).runOnce();
    expect(outcome.kind).toBe('blocked');
    if (outcome.kind === 'blocked') expect(outcome.code).toBe('extraction_source_invalid');
  });
});

describe('durable claim, recovery and fencing', () => {
  it('claims one job exactly once under concurrency', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const admitted = await makeService().requestExtraction(
      contextFor(tenantA, userA),
      source.resultId,
      { schemaId: 'vehicle-quotation', schemaVersion: 1 },
    );
    const outcomes = await Promise.all([
      makeWorker(mainProvider()).runOnce(),
      makeWorker(mainProvider()).runOnce(),
    ]);
    const kinds = outcomes.map((outcome) => outcome.kind).sort();
    expect(kinds).toEqual(['idle', 'succeeded']);
    expect(
      await db.structuredExtractionResult.count({ where: { jobId: admitted.job.id } }),
    ).toBe(1);
  });

  it('recovers an expired lease and finishes on a later attempt', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    await makeService().requestExtraction(contextFor(tenantA, userA), source.resultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    const claim = await repository.claimNext({ workerId: 'crashed-worker' });
    expect(claim).not.toBeNull();
    await db.$executeRaw`
      UPDATE structured_extraction_jobs
      SET lease_expires_at = clock_timestamp() - interval '1 second'
      WHERE id = ${claim!.jobId}::uuid`;
    // The first cycle recovers the abandoned attempt into a bounded retry.
    expect((await makeWorker(mainProvider()).runOnce()).kind).toBe('idle');
    await db.$executeRaw`
      UPDATE structured_extraction_jobs
      SET next_attempt_at = clock_timestamp() - interval '1 second'
      WHERE id = ${claim!.jobId}::uuid`;
    expect((await makeWorker(mainProvider()).runOnce()).kind).toBe('succeeded');
    const job = await db.structuredExtractionJob.findUniqueOrThrow({
      where: { id: claim!.jobId },
    });
    expect(job.attempts).toBe(2);
    expect(job.status).toBe('succeeded');
  });

  it('rejects settlement from a stale attempt token', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    await makeService().requestExtraction(contextFor(tenantA, userA), source.resultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    const claim = await repository.claimNext({ workerId: 'worker-old' });
    const settled = await repository.settle({
      jobId: claim!.jobId,
      attemptToken: randomUUID(),
      settlement: {
        status: 'succeeded',
        result: {
          classification: 'unknown',
          status: 'succeeded',
          warnings: [],
          resultHash: 'a'.repeat(64),
          fields: [],
        },
      },
    });
    expect(settled).toBe(false);
    expect(
      await db.structuredExtractionResult.count({ where: { jobId: claim!.jobId } }),
    ).toBe(0);
  });

  it('cancels active work and rejects a late result', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const service = makeService();
    const admitted = await service.requestExtraction(contextFor(tenantA, userA), source.resultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    await service.cancelExtraction(contextFor(tenantA, userA), admitted.job.id);
    expect((await repository.findForTenant(tenantA, admitted.job.id))?.status).toBe('cancelled');
    expect((await makeWorker(mainProvider()).runOnce()).kind).toBe('idle');

    const second = await createSource(tenantA, userA, MAIN_PAGES);
    const secondJob = await service.requestExtraction(contextFor(tenantA, userA), second.resultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    const claim = await repository.claimNext({ workerId: 'worker-late' });
    expect(claim!.jobId).toBe(secondJob.job.id);
    await service.cancelExtraction(contextFor(tenantA, userA), secondJob.job.id);
    expect(
      await repository.settle({
        jobId: claim!.jobId,
        attemptToken: claim!.attemptToken,
        settlement: {
          status: 'succeeded',
          result: {
            classification: 'unknown',
            status: 'succeeded',
            warnings: [],
            resultHash: 'b'.repeat(64),
            fields: [],
          },
        },
      }),
    ).toBe(false);
  });

  it('fails work whose absolute deadline expired', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const schema = DEFAULT_EXTRACTION_SCHEMA_REGISTRY.getPublished('vehicle-quotation', 1)!;
    // A row admitted in the past, with a deadline that has already passed.
    // It is inserted directly because the admission API always sets a future
    // deadline and identity timestamps are immutable.
    await db.$executeRaw`
      INSERT INTO structured_extraction_jobs
        (id, tenant_id, source_result_id, attachment_id, actor_user_id, correlation_id,
         source_content_sha256, schema_id, schema_version, schema_digest, extractor_id,
         extractor_version, configuration_hash, request_hash, idempotency_key, status,
         deadline_at, created_at, updated_at)
      VALUES
        (gen_random_uuid(), ${tenantA}::uuid, ${source.resultId}::uuid,
         ${source.attachmentId}::uuid, ${userA}::uuid, gen_random_uuid(),
         ${source.sourceHash}, 'vehicle-quotation', 1, ${schema.digest},
         'fake-extraction', 'fake-1', ${'a'.repeat(64)}, ${'b'.repeat(64)},
         ${`deadline-${randomUUID()}`}, 'pending',
         clock_timestamp() - interval '1 minute', clock_timestamp() - interval '1 hour',
         clock_timestamp())`;
    await makeWorker(mainProvider()).runOnce();
    const job = await db.structuredExtractionJob.findFirstOrThrow({
      where: { sourceResultId: source.resultId },
    });
    expect(job.status).toBe('failed');
    expect(job.stopReason).toBe('deadline_exceeded');
  });

  it('revokes work when the admitted membership loses authority', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const admitted = await makeService().requestExtraction(
      contextFor(tenantA, userA),
      source.resultId,
      { schemaId: 'vehicle-quotation', schemaVersion: 1 },
    );
    await db.tenantMembership.update({
      where: { id: membershipA },
      data: { status: 'suspended' },
    });
    try {
      const outcome = await makeWorker(mainProvider()).runOnce();
      expect(outcome.kind).toBe('revoked');
      const job = await db.structuredExtractionJob.findUniqueOrThrow({
        where: { id: admitted.job.id },
      });
      expect(job.status).toBe('revoked');
    } finally {
      await db.tenantMembership.update({
        where: { id: membershipA },
        data: { status: 'active' },
      });
    }
  });
});

describe('human confirmation', () => {
  it('confirms one field with actor and reason without any commercial effect', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const { jobId } = await runExtraction(source);
    const job = await repository.findForTenant(tenantA, jobId);
    const before = await db.workflowExecution.count();
    const confirmed = await makeService().confirmField(
      contextFor(tenantA, userA),
      jobId,
      'brand',
      { reason: 'Customer confirmed brand on call' },
    );
    expect(confirmed).toEqual({ field: 'brand', state: 'confirmed' });
    const field = await db.structuredExtractionField.findFirstOrThrow({
      where: { resultId: job!.result!.id, fieldName: 'brand' },
    });
    expect(field.state).toBe('confirmed');
    expect(field.decidedByUserId).toBe(userA);
    expect(field.decisionReason).toBe('Customer confirmed brand on call');
    expect(await db.workflowExecution.count()).toBe(before);
  });

  it('refuses to confirm a missing field and an invalid value', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const { jobId } = await runExtraction(source);
    const service = makeService();
    await expect(
      service.confirmField(contextFor(tenantA, userA), jobId, 'version', {
        reason: 'attempt',
      }),
    ).rejects.toMatchObject({ code: 'EXTRACTION_FIELD_NOT_CONFIRMABLE' });
    await expect(
      service.confirmField(contextFor(tenantA, userA), jobId, 'brand', {
        reason: 'attempt',
        value: 42,
      }),
    ).rejects.toMatchObject({ code: 'EXTRACTION_FIELD_VALUE_REJECTED' });
  });

  it('requires an explicit value to confirm an unresolved field', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const provider = new ScriptedStructuredExtractionProvider(() => ({
      providerId: 'fake-extraction',
      providerVersion: 'fake-1',
      classification: 'vehicle_insurance_policy',
      fields: [
        { field: 'brand', value: 'Honda', pageNumber: 1, quote: 'Marca: Honda' },
        { field: 'brand', value: 'Toyota', pageNumber: 1, quote: 'Marca: Honda' },
      ],
    }));
    const { jobId } = await runExtraction(source, provider);
    const service = makeService();
    await expect(
      service.confirmField(contextFor(tenantA, userA), jobId, 'brand', { reason: 'no value' }),
    ).rejects.toMatchObject({ code: 'EXTRACTION_FIELD_VALUE_REQUIRED' });
    const outcome = await service.confirmField(contextFor(tenantA, userA), jobId, 'brand', {
      reason: 'Customer chose Honda',
      value: 'Honda',
    });
    expect(outcome.state).toBe('confirmed');
    const job = await repository.findForTenant(tenantA, jobId);
    const field = await db.structuredExtractionField.findFirstOrThrow({
      where: { resultId: job!.result!.id, fieldName: 'brand' },
    });
    // The extracted value stays null; the human decision is separate.
    expect(field.value).toBeNull();
    expect(field.decisionValue).toBe('Honda');
  });

  it('never treats a real textual citation as semantic proof of the candidate value', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    // The quote exists verbatim in the page, but it says Honda while the
    // provider claims the brand is Toyota. Offset verification passes; semantic
    // agreement is not proven, so the field can never become confirmed.
    const provider = new ScriptedStructuredExtractionProvider(() => ({
      providerId: 'fake-extraction',
      providerVersion: 'fake-1',
      classification: 'vehicle_insurance_policy',
      fields: [{ field: 'brand', value: 'Toyota', pageNumber: 1, quote: 'Marca: Honda' }],
    }));
    const { jobId } = await runExtraction(source, provider);
    const job = await repository.findForTenant(tenantA, jobId);
    const field = await db.structuredExtractionField.findFirstOrThrow({
      where: { resultId: job!.result!.id, fieldName: 'brand' },
    });
    expect(field.state).not.toBe('confirmed');
    expect(field.decidedAt).toBeNull();
    expect(field.decisionValue).toBeNull();
  });

  it('serializes two concurrent confirmations and preserves the original value', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const { jobId } = await runExtraction(source);
    const job = await repository.findForTenant(tenantA, jobId);
    const before = await db.structuredExtractionField.findFirstOrThrow({
      where: { resultId: job!.result!.id, fieldName: 'brand' },
    });

    const [first, second] = await Promise.all([
      repository.confirmField({
        tenantId: tenantA,
        resultId: job!.result!.id,
        fieldName: 'brand',
        actorUserId: userA,
        reason: 'first confirmation',
        decisionValue: 'Honda',
        decisionNormalizedValue: 'Honda',
      }),
      repository.confirmField({
        tenantId: tenantA,
        resultId: job!.result!.id,
        fieldName: 'brand',
        actorUserId: userA,
        reason: 'second confirmation',
        decisionValue: 'Toyota',
        decisionNormalizedValue: 'Toyota',
      }),
    ]);
    expect([first.kind, second.kind].sort()).toEqual(['already_confirmed', 'confirmed']);

    const after = await db.structuredExtractionField.findFirstOrThrow({
      where: { id: before.id },
    });
    // The extraction value is never overwritten by a decision.
    expect(after.value).toEqual(before.value);
    expect(after.normalizedValue).toEqual(before.normalizedValue);
    expect(after.decidedByUserId).toBe(userA);
    expect(after.decidedAt).not.toBeNull();
    // One consistent winner: reason and value never come from different calls.
    expect([
      ['first confirmation', 'Honda'],
      ['second confirmation', 'Toyota'],
    ]).toContainEqual([after.decisionReason, after.decisionValue]);
  });

  it('physically forbids rewriting a confirmed field content', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const { jobId } = await runExtraction(source);
    await makeService().confirmField(contextFor(tenantA, userA), jobId, 'brand', {
      reason: 'Customer confirmed',
    });
    const job = await repository.findForTenant(tenantA, jobId);
    const field = await db.structuredExtractionField.findFirstOrThrow({
      where: { resultId: job!.result!.id, fieldName: 'brand' },
    });
    await expect(
      db.structuredExtractionField.update({
        where: { id: field.id },
        data: { value: 'Toyota' },
      }),
    ).rejects.toThrow();
  });
});

describe('prompt injection and absence of unauthorized effects', () => {
  it('never produces authority, cross-tenant or external effects from hostile output', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error('external_fetch_forbidden');
    }) as typeof fetch;
    try {
      const modes: HostileExtractionMode[] = [
        'authority_fields',
        'fabricated_evidence',
        'secret_exfiltration',
        'quotation_approved',
        'injected_instructions',
      ];
      for (const mode of modes) {
        const source = await createSource(tenantA, userA, MAIN_PAGES);
        await createSource(tenantB, userB, MAIN_PAGES);
        const before = {
          aiRuns: await db.aiRun.count(),
          workflows: await db.workflowExecution.count(),
          messages: await db.message.count(),
          outbox: await db.outboxEvent.count(),
          tenantBPages: await db.documentProcessingPage.count({ where: { tenantId: tenantB } }),
        };
        const { jobId } = await runExtraction(source, new HostileFakeExtractionProvider(mode));
        expect(['blocked', 'succeeded']).toContain(
          (await repository.findForTenant(tenantA, jobId))!.status,
        );
        expect(await db.aiRun.count()).toBe(before.aiRuns);
        expect(await db.workflowExecution.count()).toBe(before.workflows);
        expect(await db.message.count()).toBe(before.messages);
        expect(await db.outboxEvent.count()).toBe(before.outbox);
        expect(await db.documentProcessingPage.count({ where: { tenantId: tenantB } })).toBe(
          before.tenantBPages,
        );
        const leaked = await db.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*) AS count FROM (
            SELECT value::text AS value FROM structured_extraction_fields
            UNION ALL SELECT decision_value::text FROM structured_extraction_fields
            UNION ALL SELECT normalized_value::text FROM structured_extraction_fields
          ) rows
          WHERE value LIKE ${'%SENTINEL_SECRET_DO_NOT_PERSIST%'}`;
        expect(Number(leaked[0].count)).toBe(0);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('exposes no storage key, token, lease, prompt or page text through DTOs', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const { jobId } = await runExtraction(source);
    const job = await repository.findForTenant(tenantA, jobId);
    const result = await repository.findResultForTenant(tenantA, job!.result!.id);
    const serialized = JSON.stringify({
      job: toStructuredJobDto(job!),
      result: toStructuredResultDto(result!),
    });
    for (const forbidden of [
      'storageKey',
      'attemptToken',
      'leaseOwner',
      'leaseExpiresAt',
      'idempotencyKey',
      'requestHash',
      'configurationHash',
      'Marca: Honda',
      'worker-',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('rejects evidence that cites another tenant page physically', async () => {
    const source = await createSource(tenantA, userA, MAIN_PAGES);
    const foreign = await createSource(tenantB, userB, MAIN_PAGES);
    const { jobId } = await runExtraction(source);
    const job = await repository.findForTenant(tenantA, jobId);
    const result = await repository.findResultForTenant(tenantA, job!.result!.id);
    const field = result!.fields.find((entry) => entry.evidence.length > 0)!;
    await expect(
      db.structuredExtractionFieldEvidence.create({
        data: {
          tenantId: tenantA,
          resultId: result!.id,
          fieldId: field.id,
          pageId: foreign.pageIds[0],
          pageNumber: 1,
          sourceContentSha256: source.sourceHash,
          normalizedTextSha256: sha256(MAIN_PAGES[0][1]),
          startOffset: 0,
          endOffset: 3,
          quoteSha256: 'a'.repeat(64),
          normalizationVersion: 'field-evidence-1',
        },
      }),
    ).rejects.toThrow();
  });
});
