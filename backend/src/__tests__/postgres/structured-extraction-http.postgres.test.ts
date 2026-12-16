import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTenantDocumentsRouter } from '../../routes/tenant-documents.routes';
import { DocumentProcessingService } from '../../services/documents/document-processing.service';
import { DocumentProcessingRepository } from '../../services/documents/document-processing.repository';
import { StructuredExtractionRepository } from '../../services/extraction/structured-extraction.repository';
import { StructuredExtractionService } from '../../services/extraction/structured-extraction.service';
import { StructuredExtractionWorker } from '../../services/extraction/structured-extraction.worker';
import { DEFAULT_EXTRACTION_SCHEMA_REGISTRY } from '../../services/extraction/extraction-schema.registry';
import { FakeStructuredExtractionProvider } from '../../services/extraction/extraction-provider.fake';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import { requireActiveSession } from '../../middlewares/require-active-session.middleware';
import { signAccessToken } from '../../utils/token.util';
import type { PrismaService } from '../../services/prisma.service';
import { createTestApp } from '../setup/test-app';
import { migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.8E.4 pending item - real HTTP end-to-end extraction.
 *
 * Real Express middleware (JWT, active session, TenantContext, membership,
 * permissions), real PostgreSQL ownership and two tenants. No service is called
 * directly for the authorized paths.
 */

const admin = new PrismaClient();
const database = `nexo_extraction_http_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/documents';
const PAGE_TEXT = 'Marca: Honda\nModelo: Civic\nAño: 2020';
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

let db: PrismaClient;
let app: Application;
let repository: StructuredExtractionRepository;
let capabilities: TenantCapabilityService;
const tenants: Record<string, string> = {};
const actors: Record<string, { id: string; token: string }> = {};
const sources: Record<string, { attachmentId: string; resultId: string }> = {};

function tokenFor(
  user: { id: string; email: string; fullName: string | null },
  sessionId: string,
): string {
  return `Bearer ${signAccessToken(
    { id: user.id, email: user.email, fullName: user.fullName, roles: [] },
    sessionId,
  )}`;
}

async function makeUser(key: string): Promise<{ id: string; token: string }> {
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const jti = randomUUID();
  await db.refreshSession.create({
    data: {
      userId: user.id,
      deviceId: `device-${randomUUID()}`,
      jti,
      tokenHash: `hash-${randomUUID()}`,
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const actor = { id: user.id, token: tokenFor(user, jti) };
  actors[key] = actor;
  return actor;
}

async function makeTenant(key: string): Promise<string> {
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
  tenants[key] = tenant.id;
  return tenant.id;
}

async function grant(tenantId: string, userId: string, slugs: string[]): Promise<void> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  for (const slug of new Set(['tenant.workspace.read', ...slugs])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
}

async function enableMedia(tenantId: string, enabledBy: string): Promise<void> {
  await db.tenantCapability.create({
    data: {
      tenantId,
      capability: 'messaging_media',
      enabled: true,
      enabledAt: new Date(),
      enabledBy,
    },
  });
}

async function createSource(tenantId: string, actorUserId: string): Promise<{ attachmentId: string; resultId: string }> {
  const attachment = await db.attachment.create({
    data: {
      tenantId,
      storageKey: `tenants/${tenantId}/synthetic/${randomUUID()}.pdf`,
      mimeType: 'application/pdf',
      fileSizeBytes: 256n,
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
  const result = await db.documentProcessingResult.create({
    data: {
      tenantId,
      jobId: documentJob.id,
      attachmentId: attachment.id,
      sourceContentSha256: sourceHash,
      extractorVersion: 'document-pipeline-1',
      extractionMethod: 'native_pdf',
      documentClass: 'pdf_text',
      pageCount: 1,
      normalizedTextSha256: sha256(PAGE_TEXT),
      normalizedTextBytes: Buffer.byteLength(PAGE_TEXT),
      resultHash: sha256(randomUUID()),
    },
  });
  await db.documentProcessingPage.create({
    data: {
      tenantId,
      resultId: result.id,
      pageNumber: 1,
      extractionMethod: 'native_pdf',
      text: PAGE_TEXT,
      textSha256: sha256(PAGE_TEXT),
      charCount: PAGE_TEXT.length,
    },
  });
  return { attachmentId: attachment.id, resultId: result.id };
}

function call(
  method: 'get' | 'post',
  path: string,
  actor: { token: string } | undefined,
  tenantId: string | undefined,
  body?: object,
) {
  const req = request(app)[method](path);
  if (actor) req.set('Authorization', actor.token);
  if (tenantId) req.set('X-Tenant-ID', tenantId);
  if (body !== undefined) req.send(body);
  return req;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  capabilities = new TenantCapabilityService(db as PrismaService);
  const contexts = new TenantContextService(
    db as PrismaService,
    { publicUrl: (key: string) => `https://assets.example.test/${key}` },
    capabilities,
  );
  repository = new StructuredExtractionRepository(db as PrismaService);
  app = createTestApp((_app, router) => {
    const session = requireActiveSession(db as PrismaService);
    router.use((req, res, next) => {
      void session(req, res, next);
    });
    router.use(
      BASE,
      createTenantDocumentsRouter({
        contexts,
        service: new DocumentProcessingService({
          reader: {} as never,
          repository: new DocumentProcessingRepository(db as PrismaService),
          gate: () => false,
          consumerAvailable: () => false,
        }),
        extractionService: new StructuredExtractionService({
          repository,
          registry: DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
          provider: { id: 'fake-extraction', version: 'fake-1' },
          gate: () => true,
          consumerAvailable: () => true,
        }),
      }),
    );
  });

  await makeTenant('A');
  await makeTenant('B');
  const actorA = await makeUser('actorA');
  const actorB = await makeUser('actorB');
  await makeUser('actorNoPermission');
  await grant(tenants.A!, actorA.id, [
    TENANT_MESSAGING_READ_PERMISSION_SLUG,
    TENANT_AI_EXECUTION_PERMISSION_SLUG,
  ]);
  await grant(tenants.B!, actorB.id, [
    TENANT_MESSAGING_READ_PERMISSION_SLUG,
    TENANT_AI_EXECUTION_PERMISSION_SLUG,
  ]);
  await grant(tenants.A!, actors.actorNoPermission!.id, []);
  await enableMedia(tenants.A!, actorA.id);
  await enableMedia(tenants.B!, actorB.id);
  sources.A = await createSource(tenants.A!, actorA.id);
  sources.B = await createSource(tenants.B!, actorB.id);
}, 300_000);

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

describe('structured extraction over real HTTP', () => {
  it('runs the full middleware chain, extracts, and isolates two tenants', async () => {
    const admitted = await call('post', `${BASE}/results/${sources.A!.resultId}/extractions`, actors.actorA, tenants.A, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    expect(admitted.status).toBe(202);
    const extractionId = admitted.body.job.id as string;

    const worker = new StructuredExtractionWorker({
      prisma: db as PrismaService,
      provider: new FakeStructuredExtractionProvider({
        brand: { value: 'Honda', pageNumber: 1, quote: 'Marca: Honda' },
        model: { value: 'Civic', pageNumber: 1, quote: 'Modelo: Civic' },
        year: { value: 2020, pageNumber: 1, quote: 'Año: 2020' },
      }),
      registry: DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
      capabilities,
      gate: () => true,
      workerId: `http-worker-${randomUUID().slice(0, 8)}`,
      repository,
      heartbeatEnabled: false,
    });
    expect((await worker.runOnce()).kind).toBe('succeeded');

    const result = await call('get', `${BASE}/extractions/${extractionId}/result`, actors.actorA, tenants.A);
    expect(result.status).toBe(200);
    expect(result.body.fields.map((field: { field: string }) => field.field)).toEqual(
      expect.arrayContaining(['brand', 'model', 'year']),
    );
    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain(PAGE_TEXT);
    expect(serialized).not.toContain('storageKey');
    expect(serialized).not.toContain('attemptToken');

    // Same extraction id with another tenant context: indistinguishable 404.
    const foreignRead = await call('get', `${BASE}/extractions/${extractionId}/result`, actors.actorB, tenants.B);
    expect(foreignRead.status).toBe(404);

    // Foreign source result in both directions.
    const foreignAdmit = await call('post', `${BASE}/results/${sources.A!.resultId}/extractions`, actors.actorB, tenants.B, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    expect(foreignAdmit.status).toBe(404);
    const reverseAdmit = await call('post', `${BASE}/results/${sources.B!.resultId}/extractions`, actors.actorA, tenants.A, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    expect(reverseAdmit.status).toBe(404);
  }, 60_000);

  it('requires authentication and the two permissions', async () => {
    const noToken = await call('post', `${BASE}/results/${sources.A!.resultId}/extractions`, undefined, tenants.A, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    expect(noToken.status).toBe(401);
    const noPermission = await call(
      'post',
      `${BASE}/results/${sources.A!.resultId}/extractions`,
      actors.actorNoPermission,
      tenants.A,
      { schemaId: 'vehicle-quotation', schemaVersion: 1 },
    );
    expect(noPermission.status).toBe(403);
  });
});
