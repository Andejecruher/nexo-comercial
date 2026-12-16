import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createServer, type Server } from 'node:https';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateIsolatedDatabase, dropIsolatedDatabase } from './baseline-schema';
import type { PrismaService } from '../../services/prisma.service';
import { StructuredExtractionRepository } from '../../services/extraction/structured-extraction.repository';
import { DEFAULT_EXTRACTION_SCHEMA_REGISTRY } from '../../services/extraction/extraction-schema.registry';

/**
 * Phase 2.8F.5.4.1.1 - real multiprocess crash injection.
 *
 * An independent child process owns the real gateway, budget service, binding
 * repository, attempt repository and controlled HTTPS transport. It is killed
 * with SIGKILL at a real boundary. The parent then runs the REAL recovery path
 * (StructuredExtractionRepository.recoverExpired) and verifies that a possibly
 * executed attempt is never re-invoked and never double-settled.
 */
const admin = new PrismaClient();
const database = `nexo_crash_recovery_${randomUUID().replace(/-/g, '')}`;
let db: PrismaClient;
let tenantId: string;
let userId: string;
let credentialId: string;
let databaseUrl: string;

const sha256 = (value: string | Buffer): string =>
  createHash('sha256').update(value).digest('hex');

const MAIN_PAGES: Array<[number, string]> = [
  [1, 'Marca: Honda\nModelo: CR-V\nAño: 2021\nValor factura: 350000'],
  [2, 'Municipio: Zapopan\nEstado: Jalisco'],
];

let server: Server;
let serverPort: number;
let caDir: string;
let invocationCount = 0;
let responseDelayMs = 0;

const ENVELOPE = JSON.stringify({
  id: 'resp_crash_1',
  model: 'gpt-5.4-mini-2026-03-17',
  status: 'completed',
  output: [
    {
      type: 'message',
      content: [
        {
          type: 'output_text',
          text: JSON.stringify({
            classification: 'vehicle_quotation',
            fields: [
              {
                field: 'brand',
                present: true,
                value: 'Honda',
                pageNumber: 1,
                quote: 'Marca: Honda',
                startOffset: 0,
                endOffset: 12,
                ambiguity: 'none',
              },
            ],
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

async function createSource(): Promise<{ attachmentId: string; resultId: string; sourceHash: string }> {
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
      actorUserId: userId,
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
  const aggregate = MAIN_PAGES.map(([number, text]) => `${number}\u0000${text}`).join('\u0001');
  const result = await db.documentProcessingResult.create({
    data: {
      tenantId,
      jobId: documentJob.id,
      attachmentId: attachment.id,
      sourceContentSha256: sourceHash,
      extractorVersion: 'document-pipeline-1',
      extractionMethod: 'native_pdf',
      documentClass: 'pdf_text',
      pageCount: MAIN_PAGES.length,
      normalizedTextSha256: sha256(aggregate),
      normalizedTextBytes: MAIN_PAGES.reduce((total, [, text]) => total + Buffer.byteLength(text), 0),
      warnings: [],
      quality: {},
      resultHash: sha256(randomUUID()),
    },
  });
  for (const [pageNumber, text] of MAIN_PAGES) {
    await db.documentProcessingPage.create({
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
  }
  return { attachmentId: attachment.id, resultId: result.id, sourceHash };
}

async function createRunningJob(): Promise<{ jobId: string; attemptToken: string; correlationId: string }> {
  const source = await createSource();
  const schema = DEFAULT_EXTRACTION_SCHEMA_REGISTRY.getPublished('vehicle-quotation', 1);
  if (!schema) throw new Error('schema unavailable');
  const correlationId = randomUUID();
  const job = await db.structuredExtractionJob.create({
    data: {
      tenantId,
      sourceResultId: source.resultId,
      attachmentId: source.attachmentId,
      actorUserId: userId,
      correlationId,
      sourceContentSha256: source.sourceHash,
      schemaId: schema.schemaId,
      schemaVersion: schema.version,
      schemaDigest: schema.digest,
      extractorId: 'openai-responses',
      extractorVersion: 'openai-responses-1',
      configurationHash: sha256(randomUUID()),
      requestHash: sha256(randomUUID()),
      idempotencyKey: sha256(randomUUID()),
      status: 'running',
      deadlineAt: new Date(Date.now() + 3_600_000),
      attemptToken: randomUUID(),
      leaseOwner: 'crash-test',
      // Strictly inside the one-hour deadline: the shape CHECK requires
      // lease_expires_at <= deadline_at.
      leaseExpiresAt: new Date(Date.now() + 1_800_000),
      attempts: 1,
      maxAttempts: 3,
      startedAt: new Date(),
    },
  });
  return { jobId: job.id, attemptToken: job.attemptToken!, correlationId };
}

function spawnChild(scenario: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H', jobId: string): ReturnType<typeof spawn> {
  const fixture = join(__dirname, 'helpers/structured-extraction-crash-child.ts');
  const args = JSON.stringify({
    scenario,
    tenantId,
    actorUserId: userId,
    jobId,
    credentialId,
    serverPort,
    caPath: join(caDir, 'cert.pem'),
  });
  const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', fixture, args], {
    cwd: join(__dirname, '../../..'),
    env: {
      ...process.env,
      NEXO_POSTGRES_DISPOSABLE: '0',
      DATABASE_URL:
        scenario === 'G' ? `${databaseUrl}?application_name=nexo_crash_settlement` : databaseUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout!.on('data', (chunk: Buffer) => process.stdout.write(`[child] ${chunk.toString()}`));
  child.stderr!.on('data', (chunk: Buffer) => process.stderr.write(`[child] ${chunk.toString()}`));
  return child;
}

function waitExit(child: ReturnType<typeof spawn>): Promise<number | null> {
  return new Promise((resolve) => child.on('close', (code) => resolve(code)));
}

async function expireLease(jobId: string): Promise<void> {
  await db.structuredExtractionJob.update({
    where: { id: jobId },
    data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
  });
}

async function reservationEvidence(correlationId: string) {
  const reservations = await db.usageReservation.findMany({
    where: { tenantId, correlationId },
    orderBy: { unit: 'asc' },
    select: { id: true, unit: true, status: true, reservedQuantity: true, settledQuantity: true },
  });
  const events = await db.usageLedgerEvent.findMany({
    where: { tenantId, reservationId: { in: reservations.map((row) => row.id) } },
    orderBy: { createdAt: 'asc' },
    select: { eventKind: true, unit: true, quantity: true },
  });
  return { reservations, events };
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  databaseUrl = url.toString();
  db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

  const tenant = await db.tenant.create({
    data: {
      name: 'crash-recovery',
      slug: `crash-recovery-${randomUUID()}`,
      contactEmail: `crash-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: TenantStatus.active,
    },
  });
  tenantId = tenant.id;
  const user = await db.user.create({
    data: {
      email: `crash-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: 'Synthetic crash actor',
      isActive: true,
    },
  });
  userId = user.id;
  const credential = await db.providerCredential.create({
    data: {
      ownerScope: 'tenant',
      tenantId,
      providerId: 'openai',
      purpose: 'llm',
      credentialKind: 'api_key',
      createdByPrincipalKind: 'user',
      createdBy: userId,
    },
  });
  credentialId = credential.id;
  for (const unit of ['input_tokens', 'output_tokens', 'requests'] as const) {
    await db.resourceBudgetPolicy.create({
      data: {
        tenantId,
        providerId: 'openai',
        operation: 'extraction.structured',
        unit,
        periodKind: 'daily',
        limitAmount: 10_000_000n,
        version: 1,
        effectiveFrom: new Date(Date.now() - 60_000),
        status: 'active',
        createdBy: 'crash-test',
        policyDigest: 'a'.repeat(64),
      },
    });
  }

  // Test-only barrier for the "during settlement" crash: the settlement
  // transaction sleeps on its first period update so the parent can terminate
  // its backend. It never runs for reserve (which increments) or other tests.
  await db.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION nexo_slow_settlement() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('application_name', true) = 'nexo_crash_settlement'
         AND position('reserved_amount - ' in current_query()) > 0 THEN
        PERFORM pg_sleep(5);
      END IF;
      RETURN NEW;
    END;
    $$`);
  await db.$executeRawUnsafe(`
    CREATE TRIGGER trg_nexo_slow_settlement
    BEFORE UPDATE ON resource_budget_periods
    FOR EACH ROW EXECUTE FUNCTION nexo_slow_settlement()`);

  caDir = mkdtempSync(join(tmpdir(), 'f5411-tls-'));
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
  const cert = readFileSync(join(caDir, 'cert.pem'));
  const key = readFileSync(join(caDir, 'key.pem'));
  server = createServer({ cert, key }, (req, res) => {
    invocationCount += 1;
    req.resume();
    res.on('error', () => undefined);
    req.on('end', () => {
      setTimeout(() => {
        try {
          res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'req_crash_1' });
          res.end(ENVELOPE);
        } catch {
          // The client was killed; the invocation is still counted.
        }
      }, responseDelayMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind');
  serverPort = address.port;
}, 300_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  await db?.$disconnect();
  if (caDir) rmSync(caDir, { recursive: true, force: true });
  if (admin) await dropIsolatedDatabase(admin, database).catch(() => undefined);
  await admin?.$disconnect();
});

describe('multiprocess crash recovery', () => {
  it('C: crash after the fence, before transport -> no invocation and no retry', async () => {
    const { jobId, correlationId } = await createRunningJob();
    const before = invocationCount;
    const child = spawnChild('C', jobId);
    const code = await waitExit(child);
    expect(code).toBeNull(); // SIGKILL
    expect(invocationCount).toBe(before);

    await expireLease(jobId);
    const repository = new StructuredExtractionRepository(db as PrismaService);
    const first = await repository.recoverExpired({ maxAttempts: 3 });
    expect(first.contained).toBeGreaterThanOrEqual(1);
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe('failed');
    expect(job.stopReason).toBe('invocation_uncertain');

    const evidence = await reservationEvidence(correlationId);
    expect(evidence.reservations.every((row) => row.status === 'reserved')).toBe(true);
  }, 120_000);

  it('D: SIGKILL during the invocation -> one observed call, never a second', async () => {
    const { jobId, correlationId } = await createRunningJob();
    const before = invocationCount;
    responseDelayMs = 3_000;
    const child = spawnChild('D', jobId);
    const deadline = Date.now() + 60_000;
    while (invocationCount === before && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(invocationCount).toBe(before + 1);
    child.kill('SIGKILL');
    await waitExit(child);
    responseDelayMs = 0;

    await expireLease(jobId);
    const repository = new StructuredExtractionRepository(db as PrismaService);
    await repository.recoverExpired({ maxAttempts: 3 });
    // A second recovery is a no-op: the job is terminal.
    await repository.recoverExpired({ maxAttempts: 3 });
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe('failed');
    expect(job.stopReason).toBe('invocation_uncertain');
    expect(invocationCount).toBe(before + 1);

    const evidence = await reservationEvidence(correlationId);
    expect(evidence.reservations.every((row) => row.status === 'reserved')).toBe(true);
    expect(evidence.events.filter((event) => event.eventKind === 'usage_settled')).toHaveLength(0);
  }, 120_000);

  it('E: crash after the response, before it is persisted -> no re-send, hold retained', async () => {
    const { jobId, correlationId } = await createRunningJob();
    const before = invocationCount;
    const child = spawnChild('E', jobId);
    await waitExit(child);
    expect(invocationCount).toBe(before + 1);

    await expireLease(jobId);
    const repository = new StructuredExtractionRepository(db as PrismaService);
    await repository.recoverExpired({ maxAttempts: 3 });
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe('failed');
    expect(job.stopReason).toBe('invocation_uncertain');
    expect(invocationCount).toBe(before + 1);

    const evidence = await reservationEvidence(correlationId);
    expect(evidence.reservations.every((row) => row.status === 'reserved')).toBe(true);
  }, 120_000);

  it('H: crash after settlement, before the checkpoint -> no double settlement', async () => {
    const { jobId, correlationId } = await createRunningJob();
    const before = invocationCount;
    const child = spawnChild('H', jobId);
    await waitExit(child);
    expect(invocationCount).toBe(before + 1);

    const settledBefore = await reservationEvidence(correlationId);
    expect(settledBefore.reservations.every((row) => row.status === 'settled')).toBe(true);
    expect(settledBefore.events.filter((event) => event.eventKind === 'usage_settled')).toHaveLength(3);

    await expireLease(jobId);
    const repository = new StructuredExtractionRepository(db as PrismaService);
    await repository.recoverExpired({ maxAttempts: 3 });
    await repository.recoverExpired({ maxAttempts: 3 });
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe('failed');
    expect(job.stopReason).toBe('result_unrecoverable');
    expect(invocationCount).toBe(before + 1);

    const settledAfter = await reservationEvidence(correlationId);
    expect(settledAfter.reservations.every((row) => row.status === 'settled')).toBe(true);
    expect(settledAfter.events.filter((event) => event.eventKind === 'usage_settled')).toHaveLength(3);
  }, 120_000);

  it('A: crash after the durable intent -> contained, never re-invoked', async () => {
    const { jobId } = await createRunningJob();
    const before = invocationCount;
    const child = spawnChild('A', jobId);
    await waitExit(child);
    expect(invocationCount).toBe(before);

    await expireLease(jobId);
    const repository = new StructuredExtractionRepository(db as PrismaService);
    await repository.recoverExpired({ maxAttempts: 3 });
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe('failed');
    expect(job.stopReason).toBe('invocation_uncertain');
  }, 120_000);

  it('B: crash after reserve, before the fence -> safe retry; the hold is retained (PARTIAL)', async () => {
    const { jobId, correlationId } = await createRunningJob();
    const before = invocationCount;
    const child = spawnChild('B', jobId);
    await waitExit(child);
    expect(invocationCount).toBe(before);

    await expireLease(jobId);
    const repository = new StructuredExtractionRepository(db as PrismaService);
    const outcome = await repository.recoverExpired({ maxAttempts: 3 });
    expect(outcome.recovered).toBeGreaterThanOrEqual(1);
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe('pending');

    // No invocation was possible without a binding, but no component releases
    // the orphan hold automatically: it stays reserved for authorized review.
    const evidence = await reservationEvidence(correlationId);
    expect(evidence.reservations.every((row) => row.status === 'reserved')).toBe(true);
  }, 120_000);

  it('F: crash after the durable receipt -> consumed, result unrecoverable, no re-send', async () => {
    const { jobId, correlationId } = await createRunningJob();
    const before = invocationCount;
    const child = spawnChild('F', jobId);
    await waitExit(child);
    expect(invocationCount).toBe(before + 1);

    const settledBefore = await reservationEvidence(correlationId);
    expect(settledBefore.reservations.every((row) => row.status === 'settled')).toBe(true);

    await expireLease(jobId);
    const repository = new StructuredExtractionRepository(db as PrismaService);
    await repository.recoverExpired({ maxAttempts: 3 });
    await repository.recoverExpired({ maxAttempts: 3 });
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe('failed');
    expect(job.stopReason).toBe('result_unrecoverable');
    expect(invocationCount).toBe(before + 1);

    const settledAfter = await reservationEvidence(correlationId);
    expect(settledAfter.events.filter((event) => event.eventKind === 'usage_settled')).toHaveLength(3);
  }, 120_000);

  it('G: backend terminated during settlement -> full rollback, no partial accounting', async () => {
    const { jobId, correlationId } = await createRunningJob();
    const before = invocationCount;
    const child = spawnChild('G', jobId);

    const deadline = Date.now() + 90_000;
    let terminated = false;
    while (Date.now() < deadline) {
      const rows = await db.$queryRaw<Array<{ pid: number }>>`
        SELECT pid FROM pg_stat_activity
        WHERE datname = current_database()
          AND application_name = 'nexo_crash_settlement'
          AND query LIKE '%reserved_amount - %'`;
      if (rows.length > 0) {
        await db.$executeRawUnsafe(`SELECT pg_terminate_backend(${rows[0]!.pid})`);
        terminated = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(terminated).toBe(true);
    await waitExit(child);
    expect(invocationCount).toBe(before + 1);

    const evidence = await reservationEvidence(correlationId);
    expect(evidence.reservations.every((row) => row.status === 'reserved')).toBe(true);
    expect(evidence.events.filter((event) => event.eventKind === 'usage_settled')).toHaveLength(0);

    await expireLease(jobId);
    const repository = new StructuredExtractionRepository(db as PrismaService);
    await repository.recoverExpired({ maxAttempts: 3 });
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.stopReason).toBe('result_unrecoverable');
  }, 180_000);

  it('adopts an existing durable result without another provider call', async () => {
    const { jobId } = await createRunningJob();
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    await db.structuredExtractionResult.create({
      data: {
        tenantId,
        jobId,
        sourceResultId: job.sourceResultId,
        attachmentId: job.attachmentId,
        sourceContentSha256: job.sourceContentSha256,
        schemaId: job.schemaId,
        schemaVersion: job.schemaVersion,
        schemaDigest: job.schemaDigest,
        extractorId: job.extractorId,
        extractorVersion: job.extractorVersion,
        classification: 'vehicle_quotation',
        status: 'succeeded',
        fieldCount: 0,
        reviewRequiredCount: 0,
        warnings: [],
        resultHash: 'b'.repeat(64),
      },
    });
    const before = invocationCount;
    await expireLease(jobId);
    const repository = new StructuredExtractionRepository(db as PrismaService);
    await repository.recoverExpired({ maxAttempts: 3 });
    const adopted = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(adopted.status).toBe('succeeded');
    expect(invocationCount).toBe(before);
  }, 120_000);

  it('physically rejects a result pinned to a different schema digest', async () => {
    const { jobId } = await createRunningJob();
    const job = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    await expect(db.structuredExtractionResult.create({
      data: {
        tenantId,
        jobId,
        sourceResultId: job.sourceResultId,
        attachmentId: job.attachmentId,
        sourceContentSha256: job.sourceContentSha256,
        schemaId: job.schemaId,
        schemaVersion: job.schemaVersion,
        schemaDigest: 'c'.repeat(64),
        extractorId: job.extractorId,
        extractorVersion: job.extractorVersion,
        classification: 'vehicle_quotation',
        status: 'succeeded',
        fieldCount: 0,
        reviewRequiredCount: 0,
        warnings: [],
        resultHash: 'd'.repeat(64),
      },
    })).rejects.toThrow(/must pin its job identity/);
    // The recovery-side integrity check remains defense in depth; PostgreSQL
    // makes an inconsistent result impossible to persist in the first place.
    const job2 = await db.structuredExtractionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job2.status).toBe('running');
  }, 120_000);
});
