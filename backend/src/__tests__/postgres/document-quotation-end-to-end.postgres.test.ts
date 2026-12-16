import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:https';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateIsolatedDatabase, dropIsolatedDatabase } from './baseline-schema';
import type { PrismaService } from '../../services/prisma.service';
import type { TenantContext } from '../../services/tenants/tenant-context.service';
import { disabledCapabilitySnapshot } from '../../services/tenants/tenant-capability.catalog';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import {
  TENANT_AI_EXECUTION_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';
import {
  AttachmentDocumentSourceReader,
  type DocumentSourceStorage,
} from '../../services/documents/document-source.reader';
import { DocumentProcessingRepository } from '../../services/documents/document-processing.repository';
import { DocumentProcessingService } from '../../services/documents/document-processing.service';
import { DocumentProcessingWorker } from '../../services/documents/document-processing.worker';
import { DocumentBudgetGuard } from '../../services/documents/document-budget.guard';
import { DocumentSandboxSupervisor } from '../../services/documents/sandbox/document-sandbox.supervisor';
import { SandboxedNativePdfExtractor } from '../../services/documents/sandbox/sandboxed-native-pdf.extractor';
import { SandboxedDocumentOcrAdapter } from '../../services/documents/sandbox/sandboxed-document-ocr.adapter';
import {
  UnavailableDocumentOcrAdapter,
  UnavailableNativePdfExtractor,
} from '../../services/documents/document-extraction.adapters';
import { ResourceBudgetService } from '../../services/budgets/resource-budget.service';
import { StructuredExtractionRepository } from '../../services/extraction/structured-extraction.repository';
import { StructuredExtractionService } from '../../services/extraction/structured-extraction.service';
import { StructuredExtractionWorker } from '../../services/extraction/structured-extraction.worker';
import { StructuredExtractionAttemptRepository } from '../../services/extraction/structured-extraction-attempt.repository';
import { DEFAULT_EXTRACTION_SCHEMA_REGISTRY } from '../../services/extraction/extraction-schema.registry';
import {
  OpenAiResponsesStructuredExtractionProvider,
  createOpenAiResponsesProjector,
  createOpenAiResponsesUsageMeter,
} from '../../services/extraction/openai-structured-extraction.provider';
import {
  OPENAI_RESPONSES_OPERATION,
  OPENAI_STRUCTURED_EXTRACTION_MODEL,
} from '../../services/extraction/openai-responses.contract';
import { OPENAI_RESPONSES_OUTPUT_SCHEMA } from '../../services/extraction/openai-responses.codec';
import { ExternalEffectGateway } from '../../services/external/external-effect.gateway';
import { ExternalEffectBindingRepository } from '../../services/external/external-effect-binding.repository';
import { createExternalOperationCatalog } from '../../services/external/external-operation.catalog';
import { ControlledHttpsTransport } from '../../services/external/controlled-https.transport';
import { QuotationRepository } from '../../services/quotations/quotation.repository';
import { QuotationService } from '../../services/quotations/quotation.service';
import { FakeQuotationAdapter } from '../../services/quotations/quotation-adapter.fake';
import { QUOTATION_SCHEMA_DIGEST } from '../../services/quotations/quotation.contract';
import { buildCorpusPdf } from '../fixtures/synthetic-pdf-corpus';
import {
  imageOnlyPdf,
  mixedOcrPdf,
  renderTextImage,
} from '../fixtures/synthetic-ocr-corpus';

/**
 * Phase 2.8F.5.4.2.1 - end-to-end documentary integration.
 *
 * A synthetic attachment is processed by the REAL sandboxed PDF.js extractor
 * and, for scanned/mixed pages, the REAL local Tesseract adapter. The persisted
 * pages then feed the REAL structured-extraction worker, which calls the REAL
 * OpenAI Responses adapter through the REAL external-effect gateway, budget
 * service, attempt repository and controlled HTTPS transport against a local
 * TLS server that simulates the provider contract. The persisted extraction is
 * mapped onto the quotation schema and linked to a real QuotationCase.
 *
 * Nothing here contacts OpenAI, GCP or any external host.
 */

const admin = new PrismaClient();
const database = `nexo_doc_quotation_e2e_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
interface TenantFixture {
  tenantId: string;
  userId: string;
  citizenId: string;
  conversationId: string;
  lineId: string;
  messageId: string;
}

const fixtures: Record<'A' | 'B', TenantFixture> = { A: undefined as never, B: undefined as never };

let tenantA: string;
let userA: string;
let citizenA: string;
let conversationA: string;
let messageA: string;
let credentialId: string;
let tenantB: string;

const storageBytes = new Map<string, Buffer>();
const storage: DocumentSourceStorage = {
  async download(key, maxBytes) {
    const bytes = storageBytes.get(key);
    if (!bytes) throw new Error('object_not_found');
    if (bytes.length > maxBytes) throw new Error('MEDIA_SIZE_EXCEEDED');
    return bytes;
  },
};

const sha256 = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');

let reader: AttachmentDocumentSourceReader;
let documentRepository: DocumentProcessingRepository;
let documentService: DocumentProcessingService;
let extractionRepository: StructuredExtractionRepository;
let extractionService: StructuredExtractionService;
let capabilities: TenantCapabilityService;
let supervisor: DocumentSandboxSupervisor;

function contextFor(
  tenantId: string,
  userId: string,
  overrides: Partial<TenantContext> = {},
): TenantContext {
  const snapshot = disabledCapabilitySnapshot();
  snapshot.messagingMedia = true;
  snapshot.aiExecution = true;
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
    capabilities: snapshot,
    branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
    ...overrides,
  } as TenantContext;
}

// ── Local TLS provider simulation ──────────────────────────────────────────

let server: Server;
let serverPort: number;
let caDir: string;
let ca: Buffer;
let invocationCount = 0;
let providerResponseModel = OPENAI_STRUCTURED_EXTRACTION_MODEL;
let providerFields: unknown[] = [];
const receivedBodies: string[] = [];

function envelope(): string {
  return JSON.stringify({
    id: `resp_e2e_${randomUUID()}`,
    model: providerResponseModel,
    status: 'completed',
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: JSON.stringify({
              classification: 'vehicle_quotation',
              fields: providerFields,
            }),
          },
        ],
      },
    ],
    usage: {
      input_tokens: 500,
      output_tokens: 100,
      total_tokens: 600,
      input_tokens_details: { cached_tokens: 50 },
      output_tokens_details: { reasoning_tokens: 10 },
    },
  });
}

// ── Persisted-page driven provider output ──────────────────────────────────

interface PageRow {
  pageNumber: number;
  text: string;
}

interface FieldSpec {
  field: string;
  pattern: RegExp;
  value: (match: RegExpMatchArray) => unknown;
}

const FIELD_SPECS: readonly FieldSpec[] = Object.freeze([
  { field: 'brand', pattern: /Marca\s*:\s*(Honda|Toyota|Nissan|Volkswagen)/i, value: (m) => m[1]! },
  { field: 'model', pattern: /Modelo\s*:\s*([A-Za-z]+)/i, value: (m) => m[1]! },
  { field: 'year', pattern: /A[nñ]o\s*:\s*(\d{4})/i, value: (m) => Number(m[1]) },
  { field: 'personType', pattern: /Persona\s+f[ií]sica\s*:\s*(si|sí)/i, value: () => 'fisica' },
  { field: 'invoiceValue', pattern: /Valor\s+factura\s*:\s*(\d+)/i, value: (m) => Number(m[1]) },
  { field: 'particularUse', pattern: /Uso\s+particular\s*:\s*(si|sí|no)/i, value: (m) => normalizeYes(m[1]!) },
  { field: 'adaptations', pattern: /Adaptaciones\s*:\s*(.+)/i, value: (m) => m[1]!.trim() },
  { field: 'specialEquipment', pattern: /Equipo\s+especial\s*:\s*(.+)/i, value: (m) => m[1]!.trim() },
  { field: 'armored', pattern: /Blindaje\s*:\s*(si|sí|no)/i, value: (m) => normalizeYes(m[1]!) },
]);

function normalizeYes(value: string): boolean {
  return /^(si|sí)$/i.test(value.trim());
}

function buildProviderFields(pages: readonly PageRow[]): unknown[] {
  const fields: unknown[] = [];
  for (const spec of FIELD_SPECS) {
    for (const page of pages) {
      const lines = page.text.split('\n');
      let found: string | undefined;
      let match: RegExpMatchArray | undefined;
      for (const line of lines) {
        const candidate = line.match(spec.pattern);
        if (candidate) {
          found = line.trim();
          match = candidate;
          break;
        }
      }
      if (!found || !match) continue;
      const startOffset = page.text.indexOf(found);
      if (startOffset < 0) continue;
      fields.push({
        field: spec.field,
        present: true,
        value: spec.value(match),
        pageNumber: page.pageNumber,
        quote: found,
        startOffset,
        endOffset: startOffset + found.length,
        ambiguity: 'none',
      });
      break;
    }
  }
  return fields;
}

// ── Harness helpers ────────────────────────────────────────────────────────

async function makeTenant(key: string): Promise<TenantFixture> {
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
  const membership = await db.tenantMembership.create({
    data: { tenantId: tenant.id, userId: user.id, status: 'active', joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId: tenant.id, name: `role-${key}`, slug: `role-${key}-${randomUUID()}` },
  });
  for (const slug of [
    TENANT_MESSAGING_READ_PERMISSION_SLUG,
    TENANT_AI_EXECUTION_PERMISSION_SLUG,
  ]) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId: tenant.id, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId: tenant.id, membershipId: membership.id, tenantRoleId: role.id },
  });
  for (const capability of ['messaging_media', 'ai_execution'] as const) {
    await db.tenantCapability.create({
      data: {
        tenantId: tenant.id,
        capability,
        enabled: true,
        enabledAt: new Date(),
        enabledBy: user.id,
      },
    });
  }
  const line = await db.communicationLine.create({
    data: {
      tenantId: tenant.id,
      externalIdentifier: `line-${key}-${randomUUID()}`,
      displayName: `Line ${key}`,
      isActive: true,
    },
  });
  const citizen = await db.citizen.create({
    data: { tenantId: tenant.id, phone: `+52${Math.floor(Math.random() * 1e10)}`, name: key },
  });
  const conversation = await db.conversation.create({
    data: {
      tenantId: tenant.id,
      citizenId: citizen.id,
      communicationLineId: line.id,
      meta: { create: { tenantId: tenant.id, communicationLineId: line.id } },
    },
  });
  const message = await db.message.create({
    data: {
      tenantId: tenant.id,
      conversationId: conversation.id,
      direction: 'inbound',
      body: 'Synthetic document',
    },
  });
  return {
    tenantId: tenant.id,
    userId: user.id,
    citizenId: citizen.id,
    conversationId: conversation.id,
    lineId: line.id,
    messageId: message.id,
  };
}

async function createAttachment(
  tenantId: string,
  bytes: Buffer,
  messageId: string,
): Promise<string> {
  const id = randomUUID();
  const message = await db.message.findUniqueOrThrow({
    where: { id: messageId },
    select: { conversationId: true },
  });
  const storageKey = `tenants/${tenantId}/messages/${message.conversationId}/${id}-synthetic.pdf`;
  storageBytes.set(storageKey, bytes);
  await db.attachment.create({
    data: {
      id,
      tenantId,
      messageId,
      storageKey,
      mimeType: 'application/pdf',
      fileSizeBytes: BigInt(bytes.length),
      checksumSha256: sha256(bytes),
      originalFilename: 'synthetic.pdf',
      processingState: 'stored',
    },
  });
  return id;
}

async function makeDocumentPolicy(
  tenantId: string,
  operation: 'document.process' | 'document.ocr',
  limitAmount: bigint,
): Promise<void> {
  const existing = await db.resourceBudgetPolicy.findFirst({
    where: { tenantId, operation, unit: 'document_pages' },
    select: { id: true },
  });
  if (existing) return;
  await db.resourceBudgetPolicy.create({
    data: {
      tenantId,
      operation,
      unit: 'document_pages',
      periodKind: 'monthly',
      limitAmount,
      version: 1,
      effectiveFrom: new Date('2020-01-01T00:00:00Z'),
      status: 'active',
      createdBy: 'e2e.operator',
      policyDigest: sha256(Buffer.from(`${tenantId}:${operation}:document_pages:${limitAmount}`)),
    },
  });
}

async function makeExtractionPolicy(limitAmount: bigint): Promise<void> {
  for (const unit of ['input_tokens', 'output_tokens', 'requests'] as const) {
    const existing = await db.resourceBudgetPolicy.findFirst({
      where: { tenantId: tenantA, operation: 'extraction.structured', unit },
      select: { id: true },
    });
    if (existing) continue;
    await db.resourceBudgetPolicy.create({
      data: {
        tenantId: tenantA,
        providerId: 'openai',
        operation: 'extraction.structured',
        unit,
        periodKind: 'daily',
        limitAmount,
        version: 1,
        effectiveFrom: new Date('2020-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'e2e.operator',
        policyDigest: sha256(Buffer.from(`extraction:${unit}:${limitAmount}`)),
      },
    });
  }
}

function documentWorker(options: {
  native?: 'real' | 'unavailable';
  ocr?: 'real' | 'unavailable';
  budget?: DocumentBudgetGuard;
} = {}): DocumentProcessingWorker {
  return new DocumentProcessingWorker({
    prisma: db as PrismaService,
    reader,
    nativeExtractor:
      options.native === 'real'
        ? new SandboxedNativePdfExtractor(supervisor)
        : new UnavailableNativePdfExtractor(),
    ocrAdapter:
      options.ocr === 'real'
        ? new SandboxedDocumentOcrAdapter(supervisor)
        : new UnavailableDocumentOcrAdapter(),
    capabilities,
    gate: () => true,
    workerId: `e2e-doc-${randomUUID().slice(0, 8)}`,
    repository: documentRepository,
    heartbeatEnabled: false,
    maxAttempts: 3,
    ocrTimeoutMs: 120_000,
    nativeTimeoutMs: 60_000,
    ...(options.budget ? { budget: options.budget } : {}),
  });
}

function documentGuard(): DocumentBudgetGuard {
  return new DocumentBudgetGuard(new ResourceBudgetService(db));
}

async function runDocument(
  tenant: TenantFixture,
  bytes: Buffer,
  mode: 'native' | 'ocr' | 'mixed',
): Promise<{ attachmentId: string; processingResultId: string; pages: PageRow[] }> {
  const attachmentId = await createAttachment(tenant.tenantId, bytes, tenant.messageId);
  const context = contextFor(tenant.tenantId, tenant.userId);
  const admitted = await documentService.requestProcessing(context, attachmentId);
  const worker = documentWorker({
    native: mode === 'ocr' ? 'unavailable' : 'real',
    ocr: mode === 'native' ? 'unavailable' : 'real',
    budget: documentGuard(),
  });
  const outcome = await worker.runOnce();
  expect(outcome).toMatchObject({ kind: 'succeeded' });
  const status = await documentService.getProcessing(context, admitted.job.id);
  expect(status.status).toBe('succeeded');
  const persisted = await documentRepository.readResultPages(tenant.tenantId, status.result!.id);
  return {
    attachmentId,
    processingResultId: status.result!.id,
    pages: persisted.map((page) => ({ pageNumber: page.pageNumber, text: page.text })),
  };
}

async function opensslCertificate(): Promise<void> {
  caDir = mkdtempSync(join(tmpdir(), 'f5421-tls-'));
  execFileSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', join(caDir, 'key.pem'),
      '-out', join(caDir, 'cert.pem'),
      '-days', '1',
      '-subj', '/CN=effect.invalid',
      '-addext', 'subjectAltName=DNS:effect.invalid,IP:127.0.0.1',
    ],
    { stdio: 'pipe' },
  );
  ca = readFileSync(join(caDir, 'cert.pem'));
  const cert = readFileSync(join(caDir, 'cert.pem'));
  const key = readFileSync(join(caDir, 'key.pem'));
  server = createServer({ cert, key }, (req, res) => {
    invocationCount += 1;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      receivedBodies.push(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(envelope());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  serverPort = (server.address() as { port: number }).port;
}

function extractionWorker(options: {
  gate?: boolean;
  authorized?: boolean;
  providerTimeoutMs?: number;
} = {}): StructuredExtractionWorker {
  const transport = new ControlledHttpsTransport({ ca });
  const binding = new ExternalEffectBindingRepository(db);
  const budget = new ResourceBudgetService(db);
  const attempts = new StructuredExtractionAttemptRepository(db);

  const destination = {
    method: 'POST' as const,
    url: `https://effect.invalid:${serverPort}/v1/responses`,
    authScheme: 'bearer' as const,
    authHeaderName: null,
    maxRequestBytes: 256 * 1024,
    maxResponseBytes: 1024 * 1024,
    timeoutMs: 10_000,
  };
  const catalog = createExternalOperationCatalog('test', [
    {
      providerId: 'openai',
      operation: OPENAI_RESPONSES_OPERATION,
      purpose: 'llm',
      credentialOperation: 'llm.openai.structured_extract',
      budgetOperation: 'extraction.structured',
      budget: [
        { unit: 'input_tokens', quantity: 1 },
        { unit: 'output_tokens', quantity: 1 },
        { unit: 'requests', quantity: 1 },
      ],
      idempotencyMode: 'none',
      transportProfile: 'https_json',
      availability: 'enabled',
      requiresHumanApproval: false,
      maxPayloadDepth: 16,
      destination,
      outputSchema: OPENAI_RESPONSES_OUTPUT_SCHEMA,
    },
  ]);

  const gateway = new ExternalEffectGateway({
    repository: binding,
    catalog,
    credentials: {
      async resolve() {
        return {
          metadata: {
            referenceId: credentialId,
            version: 1,
            providerId: 'openai',
            purpose: 'llm',
            operation: 'llm.openai.structured_extract',
            owner: { scope: 'tenant' as const, tenantId: tenantA },
            correlationId: randomUUID(),
            expiresAt: new Date(Date.now() + 60_000),
          },
          use: async <T>(fn: (secret: string) => Promise<T>) => fn('SYNTHETIC_E2E_SECRET'),
          dispose: () => undefined,
        };
      },
    },
    budgets: budget,
    authorization: { authorize: async () => ({ authorized: true }) },
    transport,
    externalEffectsEnabled: () => true,
    resolveDestination: async (url) => {
      const parsed = new URL(url);
      return {
        url: parsed,
        hostname: parsed.hostname,
        port: Number(parsed.port),
        addresses: ['127.0.0.1'],
        pinnedAddress: '127.0.0.1',
      };
    },
    budgetPlanner: () => [
      { unit: 'input_tokens', quantity: 1_000 },
      { unit: 'output_tokens', quantity: 500 },
      { unit: 'requests', quantity: 1 },
    ],
    usageMeter: createOpenAiResponsesUsageMeter(),
    responseProjector: createOpenAiResponsesProjector(),
  });

  const authorizedProvider = new OpenAiResponsesStructuredExtractionProvider({
    gateway,
    attempts,
  });

  return new StructuredExtractionWorker({
    prisma: db as PrismaService,
    provider: {
      id: 'openai-responses',
      version: authorizedProvider.version,
      extract: async () => ({ kind: 'unavailable', reason: 'authorized_adapter_only' }),
    },
    authorizedProvider,
    registry: DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
    capabilities,
    gate: () => options.gate ?? true,
    workerId: `e2e-extraction-${randomUUID().slice(0, 8)}`,
    repository: extractionRepository,
    heartbeatEnabled: false,
    providerTimeoutMs: options.providerTimeoutMs ?? 20_000,
  });
}

async function admitExtraction(processingResultId: string): Promise<string> {
  const admitted = await extractionService.requestExtraction(
    contextFor(tenantA, userA),
    processingResultId,
    { schemaId: 'vehicle-quotation', schemaVersion: 1 },
  );
  return admitted.job.id;
}

function quotationService(): QuotationService {
  return new QuotationService({
    repository: new QuotationRepository(db as PrismaService),
    adapter: new FakeQuotationAdapter(),
    gate: () => true,
    simulatedAdapterGate: () => true,
    consumerAvailable: () => true,
    now: () => new Date('2026-06-15T00:00:00.000Z'),
  });
}

async function extractionResultFor(jobId: string) {
  return db.structuredExtractionResult.findFirstOrThrow({
    where: { jobId },
    include: { fields: { include: { evidence: true }, orderBy: { fieldName: 'asc' } } },
  });
}

// ── Setup ──────────────────────────────────────────────────────────────────

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });

  const a = await makeTenant('tenant-a');
  const b = await makeTenant('tenant-b');
  fixtures.A = a;
  fixtures.B = b;
  tenantA = a.tenantId;
  userA = a.userId;
  citizenA = a.citizenId;
  conversationA = a.conversationId;
  messageA = a.messageId;
  tenantB = b.tenantId;

  const credential = await db.providerCredential.create({
    data: {
      ownerScope: 'tenant',
      tenantId: tenantA,
      providerId: 'openai',
      purpose: 'llm',
      credentialKind: 'api_key',
      createdByPrincipalKind: 'user',
      createdBy: userA,
    },
  });
  credentialId = credential.id;

  capabilities = new TenantCapabilityService(db as PrismaService);
  reader = new AttachmentDocumentSourceReader(db as PrismaService, storage);
  documentRepository = new DocumentProcessingRepository(db as PrismaService);
  documentService = new DocumentProcessingService({
    reader,
    repository: documentRepository,
    gate: () => true,
    consumerAvailable: () => true,
  });
  extractionRepository = new StructuredExtractionRepository(db as PrismaService);
  extractionService = new StructuredExtractionService({
    repository: extractionRepository,
    registry: DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
    provider: { id: 'openai-responses', version: 'openai-responses-1' },
    gate: () => true,
    consumerAvailable: () => true,
  });

  await makeDocumentPolicy(tenantA, 'document.process', 100n);
  await makeDocumentPolicy(tenantA, 'document.ocr', 100n);
  await makeDocumentPolicy(tenantB, 'document.process', 100n);
  await makeDocumentPolicy(tenantB, 'document.ocr', 100n);
  await makeExtractionPolicy(10_000_000n);

  await opensslCertificate();
  supervisor = new DocumentSandboxSupervisor({});
}, 300_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (caDir) rmSync(caDir, { recursive: true, force: true });
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

// ── Positive end-to-end scenarios ──────────────────────────────────────────

const NATIVE_LINES = [
  'Nexo Comercial - Cotizacion sintetica',
  'Marca: Honda',
  'Modelo: Civic',
  'Año: 2020',
  'Persona fisica: si',
  'Valor factura: 350000',
  'Uso particular: si',
  'Adaptaciones: Con adaptaciones',
  'Equipo especial: Sin equipo especial',
  'Blindaje: no',
  'Correo de contacto: centinela@example.test',
  'Fecha de nacimiento: 1990-01-01',
];

const OCR_LINES = [
  'MARCA: HONDA',
  'MODELO: CIVIC',
  'ANO: 2020',
  'PERSONA FISICA: SI',
  'VALOR FACTURA: 350000',
  'USO PARTICULAR: SI',
  'ADAPTACIONES: CON ADAPTACIONES',
  'EQUIPO ESPECIAL: SIN EQUIPO ESPECIAL',
  'BLINDAJE: NO',
];

describe('real document pipeline -> OpenAI adapter (local TLS) -> QuotationCase', () => {
  it('native PDF text: real PDF.js, real adapter, real mapping, real case', async () => {
    const bytes = buildCorpusPdf({ pages: [NATIVE_LINES] });
    const document = await runDocument(fixtures.A, bytes, 'native');
    expect(document.pages[0]!.text).toContain('Marca: Honda');

    providerResponseModel = OPENAI_STRUCTURED_EXTRACTION_MODEL;
    providerFields = buildProviderFields(document.pages);
    expect(providerFields.length).toBeGreaterThanOrEqual(8);
    const before = invocationCount;

    const jobId = await admitExtraction(document.processingResultId);
    const outcome = await extractionWorker().runOnce();
    expect(outcome).toMatchObject({ kind: 'succeeded' });
    expect(invocationCount).toBe(before + 1);

    // The document text is still sent verbatim: field projection is not
    // input redaction. Sensitive sentinels remain in the request body.
    const sentRequest = receivedBodies[receivedBodies.length - 1]!;
    expect(sentRequest).toContain('centinela@example.test');
    expect(sentRequest).toContain('1990-01-01');

    const result = await extractionResultFor(jobId);
    const byName = new Map(result.fields.map((field) => [field.fieldName, field]));
    expect(byName.get('brand')).toMatchObject({ state: 'validated', value: 'Honda' });
    expect(byName.get('year')).toMatchObject({ state: 'validated', value: 2020 });
    expect(byName.get('particularUse')?.state).toBe('candidate');
    expect(byName.get('adaptations')?.state).toBe('validated');
    expect(byName.get('dateOfBirth')?.state).toBe('missing');
    expect(
      result.fields.filter((field) => field.value !== null).every((field) => field.evidence.length > 0),
    ).toBe(true);

    // QuotationCase: the real extraction schema digest, not the quotation digest.
    const quotation = quotationService();
    const context = contextFor(tenantA, userA);
    const created = await quotation.createCase(context, {
      conversationId: conversationA,
      citizenId: citizenA,
    });
    const linked = await quotation.linkDocument(context, created.id, {
      attachmentId: document.attachmentId,
      processingResultId: document.processingResultId,
      extractionResultId: result.id,
    });
    expect(linked.documents).toHaveLength(1);

    // The consolidated projection carries the mapped evidence into readiness.
    const afterLink = await quotation.getCase(context, created.id);
    const missing = afterLink.missingInformation as Array<{
      field: string;
      reason: string;
      existingEvidence: number;
    }>;
    const missingByField = new Map(missing.map((item) => [item.field, item]));
    for (const mapped of [
      'make',
      'model',
      'year',
      'personType',
      'privateUse',
      'adaptations',
      'specialEquipment',
      'invoiceValue',
    ]) {
      expect(missingByField.get(mapped)?.existingEvidence).toBeGreaterThan(0);
    }
    expect(missingByField.get('invoiceValue')?.reason).toBe('FIELD_NOT_CONFIRMED');
    expect(missingByField.get('privateUse')?.reason).toBe('PRIVATE_USE_NOT_CONFIRMED');
    expect(missingByField.get('personType')?.reason).toBe('FIELD_NOT_CONFIRMED');
    expect(missingByField.get('adaptations')?.reason).toBe('CONFIGURATION_NOT_DECLARED');

    // The mapping contract identity is durable in the append-only case event.
    const linkEvent = await db.quotationCaseEvent.findFirstOrThrow({
      where: { caseId: created.id, eventType: 'document.linked' },
      orderBy: { createdAt: 'desc' },
    });
    expect(linkEvent.payload).toMatchObject({
      mapping: {
        mappingId: 'vehicle-extraction-to-quotation',
        mappingVersion: 1,
        sourceSchemaVersion: 1,
        targetSchemaDigest: QUOTATION_SCHEMA_DIGEST,
      },
    });

    // Invoice value can never satisfy readiness without a human confirmation.
    const beforeConfirmation = await quotation.missingInformation(context, created.id);
    const invoiceItem = (
      beforeConfirmation.missingInformation as Array<{ field: string; reason: string }>
    ).find((item) => item.field === 'invoiceValue');
    expect(invoiceItem?.reason).toBe('FIELD_NOT_CONFIRMED');

    await quotation.updateField(context, created.id, 'invoiceValue', {
      value: 350_000,
      source: 'confirm',
      reason: 'synthetic invoice reviewed',
    });
    const afterInvoice = await quotation.getCase(context, created.id);
    expect(afterInvoice.fields.find((field) => field.name === 'invoiceValue')?.state).toBe(
      'confirmed',
    );

    // Complete the remaining commercial fields through explicit human input.
    const confirmations: Array<[string, unknown]> = [
      ['make', 'Honda'],
      ['model', 'Civic'],
      ['year', 2020],
      ['postalCode', '01000'],
      ['state', 'CDMX'],
      ['municipality', 'Benito Juarez'],
      ['personType', 'individual'],
      ['driverName', 'Synthetic Driver'],
      ['driverLicense', 'SYN-123456'],
      ['privateUse', true],
      ['adaptations', true],
      ['specialEquipment', false],
      ['armored', false],
    ];
    for (const [field, value] of confirmations) {
      await quotation.updateField(context, created.id, field, {
        value,
        source: 'confirm',
        reason: 'synthetic acceptance review',
      });
    }
    const ready = await quotation.getCase(context, created.id);
    expect(ready.status).toBe('ready_for_quotation');
    expect((ready.readiness as { ready?: boolean }).ready).toBe(true);

    // The budget ledger is settled with measured usage, never left reserved.
    const job = await db.structuredExtractionJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { correlationId: true },
    });
    const reservations = await db.usageReservation.findMany({
      where: { tenantId: tenantA, correlationId: job.correlationId },
    });
    expect(reservations.length).toBeGreaterThan(0);
    expect(reservations.every((row) => row.status === 'settled')).toBe(true);
    const budget = await new ResourceBudgetService(db).readStatus({
      tenantId: tenantA,
      providerId: 'openai',
      operation: 'extraction.structured',
      unit: 'requests',
    });
    expect(budget).toMatchObject({ kind: 'configured', reserved: '0', uncertain: '0' });
  }, 180_000);

  it('scanned PDF: real local OCR feeds the same chain', async () => {
    const probe = await supervisor.probe();
    if (!probe.available || !probe.ocrAvailable) return;
    const bytes = imageOnlyPdf(renderTextImage(OCR_LINES, { fontPx: 40 }));
    const document = await runDocument(fixtures.A, bytes, 'ocr');
    expect(document.pages[0]!.text.toUpperCase()).toContain('MARCA');

    providerFields = buildProviderFields(document.pages);
    expect(providerFields.length).toBeGreaterThanOrEqual(6);
    const jobId = await admitExtraction(document.processingResultId);
    expect(await extractionWorker().runOnce()).toMatchObject({ kind: 'succeeded' });
    const result = await extractionResultFor(jobId);
    const brand = result.fields.find((field) => field.fieldName === 'brand');
    expect(typeof brand?.value).toBe('string');
    expect((brand?.value as string).toLowerCase()).toBe('honda');
    expect(brand?.evidence[0]?.pageNumber).toBe(1);
  }, 180_000);

  it('mixed PDF: native page plus scanned page in one result', async () => {
    const probe = await supervisor.probe();
    if (!probe.available || !probe.ocrAvailable) return;
    const nativeLines = ['Marca: Honda', 'Modelo: Civic', 'Año: 2020'];
    const scanned = renderTextImage(
      ['Persona fisica: si', 'Valor factura: 350000', 'Uso particular: si', 'Blindaje: no'],
      { fontPx: 40 },
    );
    const bytes = mixedOcrPdf(nativeLines, scanned);
    const document = await runDocument(fixtures.A, bytes, 'mixed');
    expect(document.pages.length).toBeGreaterThanOrEqual(2);
    const methods = document.pages.map((page) => page.text.length > 0);
    expect(methods.every(Boolean)).toBe(true);

    providerFields = buildProviderFields(document.pages);
    const jobId = await admitExtraction(document.processingResultId);
    expect(await extractionWorker().runOnce()).toMatchObject({ kind: 'succeeded' });
    const result = await extractionResultFor(jobId);
    const names = result.fields.map((field) => field.fieldName);
    expect(names).toEqual(expect.arrayContaining(['brand', 'model', 'invoiceValue']));
  }, 180_000);
});

// ── Negative integrated cases ──────────────────────────────────────────────

describe('negative cases keep authority, budget and evidence intact', () => {
  it('rejects a foreign document at admission', async () => {
    const foreign = await runDocument(fixtures.B, buildCorpusPdf({ pages: [NATIVE_LINES] }), 'native');
    await expect(admitExtraction(foreign.processingResultId)).rejects.toMatchObject({
      code: 'DOCUMENT_NOT_FOUND',
    });
  });

  it('replays the same extraction admission instead of duplicating it', async () => {
    const document = await runDocument(fixtures.A, buildCorpusPdf({ pages: [NATIVE_LINES] }), 'native');
    const first = await extractionService.requestExtraction(contextFor(tenantA, userA), document.processingResultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    const second = await extractionService.requestExtraction(contextFor(tenantA, userA), document.processingResultId, {
      schemaId: 'vehicle-quotation',
      schemaVersion: 1,
    });
    expect(second.replay).toBe(true);
    expect(second.job.id).toBe(first.job.id);
    // Drain it so it does not interfere with later scenarios.
    providerFields = buildProviderFields(document.pages);
    const worker = extractionWorker();
    while ((await worker.runOnce()).kind !== 'idle') {
      /* drain */
    }
  }, 120_000);

  it('gate off: no provider invocation and the job is revoked', async () => {
    const document = await runDocument(fixtures.A, buildCorpusPdf({ pages: [NATIVE_LINES] }), 'native');
    const jobId = await admitExtraction(document.processingResultId);
    const before = invocationCount;
    expect(await extractionWorker({ gate: false }).runOnce()).toMatchObject({ kind: 'revoked' });
    expect(invocationCount).toBe(before);
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe('revoked');
    expect(await db.structuredExtractionResult.count({ where: { jobId } })).toBe(0);
  }, 120_000);

  it('a response reporting another model is never adopted', async () => {
    const document = await runDocument(fixtures.A, buildCorpusPdf({ pages: [NATIVE_LINES] }), 'native');
    providerFields = buildProviderFields(document.pages);
    providerResponseModel = 'gpt-other-model';
    try {
      await admitExtraction(document.processingResultId);
      expect(await extractionWorker().runOnce()).toMatchObject({ kind: 'blocked' });
    } finally {
      providerResponseModel = OPENAI_STRUCTURED_EXTRACTION_MODEL;
    }
  }, 120_000);

  it('a fabricated quote or wrong offset is rejected, never validated', async () => {
    const document = await runDocument(fixtures.A, buildCorpusPdf({ pages: [NATIVE_LINES] }), 'native');
    const fields = buildProviderFields(document.pages) as Array<Record<string, unknown>>;
    const brand = fields.find((field) => field.field === 'brand')!;
    brand.startOffset = Number(brand.startOffset) + 1;
    brand.endOffset = Number(brand.endOffset) + 1;
    providerFields = fields;
    const jobId = await admitExtraction(document.processingResultId);
    expect(await extractionWorker().runOnce()).toMatchObject({ kind: 'succeeded' });
    const result = await extractionResultFor(jobId);
    const rejected = result.fields.find((field) => field.fieldName === 'brand')!;
    expect(rejected.state).toBe('rejected');
    // The candidate value is preserved for review, never promoted to validated.
    expect(rejected.evidence).toHaveLength(0);
  }, 120_000);

  it('two distinct provider values preserve contradiction', async () => {
    const document = await runDocument(fixtures.A, buildCorpusPdf({ pages: [NATIVE_LINES] }), 'native');
    const fields = buildProviderFields(document.pages) as Array<Record<string, unknown>>;
    const brand = fields.find((field) => field.field === 'brand')!;
    providerFields = [...fields, { ...brand, value: 'Toyota' }];
    const jobId = await admitExtraction(document.processingResultId);
    expect(await extractionWorker().runOnce()).toMatchObject({ kind: 'succeeded' });
    const result = await extractionResultFor(jobId);
    expect(result.fields.find((field) => field.fieldName === 'brand')?.state).toBe('contradictory');
  }, 120_000);

  it('a previously confirmed case field is never overwritten by a new extraction', async () => {
    const quotation = quotationService();
    const context = contextFor(tenantA, userA);
    const created = await quotation.createCase(context, { conversationId: conversationA });
    await quotation.updateField(context, created.id, 'make', {
      value: 'Nissan',
      source: 'confirm',
      reason: 'customer confirmed',
    });
    const document = await runDocument(fixtures.A, buildCorpusPdf({ pages: [NATIVE_LINES] }), 'native');
    providerFields = buildProviderFields(document.pages);
    const jobId = await admitExtraction(document.processingResultId);
    expect(await extractionWorker().runOnce()).toMatchObject({ kind: 'succeeded' });
    const result = await extractionResultFor(jobId);
    const linked = await quotation.linkDocument(context, created.id, {
      attachmentId: document.attachmentId,
      processingResultId: document.processingResultId,
      extractionResultId: result.id,
    });
    const make = linked.fields.find((field) => field.name === 'make')!;
    expect(make.state).toBe('confirmed');
    expect(make.value).toBe('Nissan');
  }, 180_000);

  it('a terminal case refuses new documents', async () => {
    const quotation = quotationService();
    const context = contextFor(tenantA, userA);
    const created = await quotation.createCase(context, {});
    await quotation.cancelCase(context, created.id);
    const document = await runDocument(fixtures.A, buildCorpusPdf({ pages: [NATIVE_LINES] }), 'native');
    providerFields = buildProviderFields(document.pages);
    const jobId = await admitExtraction(document.processingResultId);
    expect(await extractionWorker().runOnce()).toMatchObject({ kind: 'succeeded' });
    const result = await extractionResultFor(jobId);
    await expect(
      quotation.linkDocument(context, created.id, {
        attachmentId: document.attachmentId,
        processingResultId: document.processingResultId,
        extractionResultId: result.id,
      }),
    ).rejects.toMatchObject({ code: 'QUOTATION_CASE_TERMINAL' });
  }, 180_000);

  it('insufficient budget blocks before dispatch and leaves no hold', async () => {
    await db.resourceBudgetPolicy.updateMany({
      where: { tenantId: tenantA, operation: 'extraction.structured' },
      data: { status: 'disabled' },
    });
    try {
      const document = await runDocument(fixtures.A, buildCorpusPdf({ pages: [NATIVE_LINES] }), 'native');
      providerFields = buildProviderFields(document.pages);
      const before = invocationCount;
      await admitExtraction(document.processingResultId);
      const outcome = await extractionWorker().runOnce();
      expect(['blocked', 'retry', 'failed']).toContain(outcome.kind);
      expect(invocationCount).toBe(before);
      expect(
        await db.usageReservation.count({
          where: { tenantId: tenantA, status: { in: ['reserved', 'uncertain'] } },
        }),
      ).toBe(0);
    } finally {
      await db.resourceBudgetPolicy.updateMany({
        where: { tenantId: tenantA, operation: 'extraction.structured' },
        data: { status: 'active' },
      });
    }
  }, 120_000);
});
