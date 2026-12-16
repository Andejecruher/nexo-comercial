import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8E.4 - real upgrade 99 -> 100.
 *
 * A database at migration 99 is upgraded additively. The existing private
 * document result and its pages must survive, the new extraction tables must
 * appear, the physical admission rule must require a succeeded owned result,
 * and cross-tenant evidence must still be rejected.
 */
describe('structured document extraction migration upgrade 99 -> 100', () => {
  const database = `extraction_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `extraction-upgrade-${randomUUID()}`);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const userA = randomUUID();
  const attachmentA = randomUUID();
  const attachmentB = randomUUID();
  const documentJobA = randomUUID();
  const documentResultA = randomUUID();
  const pageA = randomUUID();
  const documentResultB = randomUUID();
  const documentJobB = randomUUID();
  const pageB = randomUUID();
  const sourceHash = 'a'.repeat(64);
  const jobId = randomUUID();
  const resultId = randomUUID();
  const fieldId = randomUUID();
  let admin: PrismaClient;
  let prisma: PrismaClient;
  let url: URL;

  const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    const migrationsSource = path.resolve(__dirname, '../../../prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      const number = Number(entry.split('_')[0]);
      if (!Number.isFinite(number) || number > 99) continue;
      fs.cpSync(path.join(migrationsSource, entry), path.join(tempMigrations, entry), {
        recursive: true,
      });
    }
    fs.copyFileSync(
      path.resolve(__dirname, '../../../prisma/schema.prisma'),
      path.join(schemaDir, 'schema.prisma'),
    );
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        path.join(schemaDir, 'schema.prisma'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );

    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, updated_at)
      VALUES (${tenantA}::uuid, 'upgrade-a', ${`upgrade-a-${randomUUID()}`},
              'upgrade-a@example.test', 'UTC', 'MXN', clock_timestamp()),
             (${tenantB}::uuid, 'upgrade-b', ${`upgrade-b-${randomUUID()}`},
              'upgrade-b@example.test', 'UTC', 'MXN', clock_timestamp())`;
    await prisma.$executeRaw`
      INSERT INTO users (id, email, hashed_password, full_name, is_active, updated_at)
      VALUES (${userA}::uuid, ${`upgrade-${randomUUID()}@example.test`}, 'test-only-hash',
              'upgrade actor', true, clock_timestamp())`;
    for (const [attachmentId, tenantId] of [
      [attachmentA, tenantA],
      [attachmentB, tenantB],
    ] as const) {
      await prisma.$executeRaw`
        INSERT INTO attachments (id, tenant_id, storage_key, mime_type, file_size_bytes,
                                 checksum_sha256, processing_state)
        VALUES (${attachmentId}::uuid, ${tenantId}::uuid,
                ${`tenants/${tenantId}/messages/${randomUUID()}/${attachmentId}-synthetic.pdf`},
                'application/pdf', 128, ${'a'.repeat(64)}, 'stored')`;
    }

    const seedDocumentResult = async (
      tenantId: string,
      attachmentId: string,
      job: string,
      result: string,
      page: string,
      pageText: string,
    ): Promise<void> => {
      await prisma.$executeRaw`
        INSERT INTO document_processing_jobs
          (id, tenant_id, attachment_id, actor_user_id, correlation_id,
           source_content_sha256, processing_profile, extractor_version,
           request_hash, idempotency_key, status, deadline_at, stop_reason,
           started_at, finished_at, updated_at)
        VALUES
          (${job}::uuid, ${tenantId}::uuid, ${attachmentId}::uuid, ${userA}::uuid,
           gen_random_uuid(), ${sourceHash}, 'native_then_ocr_v1', 'document-pipeline-1',
           ${'b'.repeat(64)}, ${`upgrade-${randomUUID()}`}, 'succeeded',
           clock_timestamp() + interval '5 minutes', 'completed',
           clock_timestamp(), clock_timestamp(), clock_timestamp())`;
      await prisma.$executeRaw`
        INSERT INTO document_processing_results
          (id, tenant_id, job_id, attachment_id, source_content_sha256, extractor_version,
           extraction_method, document_class, page_count, normalized_text_sha256,
           normalized_text_bytes, warnings, quality, result_hash)
        VALUES
          (${result}::uuid, ${tenantId}::uuid, ${job}::uuid, ${attachmentId}::uuid,
           ${sourceHash}, 'document-pipeline-1', 'native_pdf', 'pdf_text', 1,
           ${sha256(`1\u0000${pageText}`)}, ${Buffer.byteLength(pageText)}, '[]', '{}',
           ${'c'.repeat(64)})`;
      await prisma.$executeRaw`
        INSERT INTO document_processing_pages
          (id, tenant_id, result_id, page_number, extraction_method, text, text_sha256,
           char_count, warnings, quality)
        VALUES
          (${page}::uuid, ${tenantId}::uuid, ${result}::uuid, 1, 'native_pdf',
           ${pageText}, ${sha256(pageText)}, ${[...pageText].length}, '[]', '{}')`;
    };
    await seedDocumentResult(
      tenantA,
      attachmentA,
      documentJobA,
      documentResultA,
      pageA,
      'Marca: Honda',
    );
    await seedDocumentResult(
      tenantB,
      attachmentB,
      documentJobB,
      documentResultB,
      pageB,
      'Marca: Toyota',
    );

    // At 99 the structured extraction tables do not exist.
    await expect(
      prisma.$executeRawUnsafe('SELECT 1 FROM structured_extraction_jobs LIMIT 1'),
    ).rejects.toThrow();

    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        path.resolve(__dirname, '../../../prisma/schema.prisma'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );
  }, 240_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.$disconnect();
    }
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves the existing document result and page ownership', async () => {
    const page = await prisma.documentProcessingPage.findUniqueOrThrow({ where: { id: pageA } });
    expect(page.tenantId).toBe(tenantA);
    expect(page.text).toBe('Marca: Honda');
    expect(
      await prisma.documentProcessingResult.count({ where: { tenantId: tenantA } }),
    ).toBe(1);
  });

  it('admits an extraction of a succeeded owned result and rejects a foreign source', async () => {
    await prisma.$executeRaw`
      INSERT INTO structured_extraction_jobs
        (id, tenant_id, source_result_id, attachment_id, actor_user_id, correlation_id,
         source_content_sha256, schema_id, schema_version, schema_digest, extractor_id,
         extractor_version, configuration_hash, request_hash, idempotency_key,
         deadline_at, updated_at)
      VALUES
        (${jobId}::uuid, ${tenantA}::uuid, ${documentResultA}::uuid, ${attachmentA}::uuid,
         ${userA}::uuid, gen_random_uuid(), ${sourceHash}, 'vehicle-quotation', 1,
         ${'d'.repeat(64)}, 'fake-extraction', 'fake-1', ${'e'.repeat(64)},
         ${'f'.repeat(64)}, ${`upgrade-${randomUUID()}`},
         clock_timestamp() + interval '5 minutes', clock_timestamp())`;

    // The source result belongs to A; a job for B citing it is physically refused.
    await expect(
      prisma.$executeRaw`
        INSERT INTO structured_extraction_jobs
          (id, tenant_id, source_result_id, attachment_id, actor_user_id, correlation_id,
           source_content_sha256, schema_id, schema_version, schema_digest, extractor_id,
           extractor_version, configuration_hash, request_hash, idempotency_key,
           deadline_at, updated_at)
        VALUES
          (gen_random_uuid(), ${tenantB}::uuid, ${documentResultA}::uuid, ${attachmentB}::uuid,
           ${userA}::uuid, gen_random_uuid(), ${sourceHash}, 'vehicle-quotation', 1,
           ${'d'.repeat(64)}, 'fake-extraction', 'fake-1', ${'e'.repeat(64)},
           ${'f'.repeat(64)}, ${`upgrade-${randomUUID()}`},
           clock_timestamp() + interval '5 minutes', clock_timestamp())`,
    ).rejects.toThrow();
  });

  it('rejects evidence that cites a page of another tenant result', async () => {
    await prisma.$executeRaw`
      INSERT INTO structured_extraction_results
        (id, tenant_id, job_id, source_result_id, attachment_id, source_content_sha256,
         schema_id, schema_version, schema_digest, extractor_id, extractor_version,
         classification, status, field_count, review_required_count, warnings, result_hash)
      VALUES
        (${resultId}::uuid, ${tenantA}::uuid, ${jobId}::uuid, ${documentResultA}::uuid,
         ${attachmentA}::uuid, ${sourceHash}, 'vehicle-quotation', 1, ${'d'.repeat(64)},
         'fake-extraction', 'fake-1', 'unknown', 'succeeded', 1, 0, '[]', ${'1'.repeat(64)})`;
    await prisma.$executeRaw`
      INSERT INTO structured_extraction_fields
        (id, tenant_id, result_id, field_name, field_type, state, value, normalized_value,
         provenance, review_required, warnings)
      VALUES
        (${fieldId}::uuid, ${tenantA}::uuid, ${resultId}::uuid, 'brand', 'string',
         'validated', '"Honda"', '"Honda"', '{"extractor":"ai"}', false, '[]')`;

    await expect(
      prisma.$executeRaw`
        INSERT INTO structured_extraction_field_evidence
          (id, tenant_id, result_id, field_id, page_id, page_number, source_content_sha256,
           normalized_text_sha256, start_offset, end_offset, quote_sha256,
           normalization_version)
        VALUES
          (gen_random_uuid(), ${tenantA}::uuid, ${resultId}::uuid, ${fieldId}::uuid,
           ${pageB}::uuid, 1, ${sourceHash}, ${sha256('Marca: Toyota')}, 0, 13,
           ${'2'.repeat(64)}, 'field-evidence-1')`,
    ).rejects.toThrow();
  });

  it('accepts evidence that cites a page of the job source result', async () => {
    await prisma.$executeRaw`
      INSERT INTO structured_extraction_field_evidence
        (id, tenant_id, result_id, field_id, page_id, page_number, source_content_sha256,
         normalized_text_sha256, start_offset, end_offset, quote_sha256,
         normalization_version)
      VALUES
        (gen_random_uuid(), ${tenantA}::uuid, ${resultId}::uuid, ${fieldId}::uuid,
         ${pageA}::uuid, 1, ${sourceHash}, ${sha256('Marca: Honda')}, 0, 12,
         ${'3'.repeat(64)}, 'field-evidence-1')`;
    expect(
      await prisma.structuredExtractionFieldEvidence.count({ where: { fieldId } }),
    ).toBe(1);
  });
});
