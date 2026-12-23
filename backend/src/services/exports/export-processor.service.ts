import type { ExportJob } from '@prisma/client';
import { PassThrough } from 'node:stream';
import { env } from '../../config/env.config';
import { GoogleDriveFileStorageProvider } from '../ine/google-drive-file-storage.provider';
import { GCSFileStorageProvider } from '../ine/gcs-file-storage.provider';
import type { PrismaService } from '../prisma.service';
import { assertAdmissionOpen } from '../../utils/process-lifecycle';
import { createStructuredLogger } from '../../utils/structured-logger';
import { runAsSystem, runWithTenant } from '../../database/tenant-context';
import { EXPORT_RECONCILE_BATCH_SIZE, ExportJobService } from './export-job.service';
import { XlsxExportWriter } from './xlsx-export.writer';
import { buildTenantObjectPath } from '../storage/object-path';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const log = createStructuredLogger('ExportProcessorService');

export class ExportProcessorService {
  private readonly prisma: PrismaService;
  private readonly jobs: ExportJobService;
  private readonly writer: XlsxExportWriter;
  private readonly storage: GCSFileStorageProvider;

  constructor(prisma: PrismaService, storage = new GCSFileStorageProvider()) {
    this.prisma = prisma;
    this.jobs = new ExportJobService(prisma);
    this.writer = new XlsxExportWriter(prisma);
    this.storage = storage;
  }

  startWorker(): () => void {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await this.processBatch();
      } catch (error) {
        log('error', 'export.poll_failed', undefined, {
          errorType: error instanceof Error ? error.name : 'UnknownError',
        });
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => {
      void tick();
    }, env.EXPORT_JOB_POLL_INTERVAL_MS);
    void tick();
    return () => clearInterval(timer);
  }

  async processBatch(): Promise<void> {
    // Claim global del worker; el job se procesa después con su tenant.
    const id = await runAsSystem(() => this.jobs.findNextQueuedId(), 'export:claim-next');
    if (!id) return;
    await this.processJobById(id);
  }

  async processJobById(id: string): Promise<'processed' | 'noop' | 'not_found'> {
    assertAdmissionOpen();
    const job = await runAsSystem(() => this.jobs.getById(id), 'export:load-job');
    if (!job) return 'not_found';
    return runWithTenant(job.tenantId, async (): Promise<'processed' | 'noop'> => {
      const tenant =
        typeof this.prisma.tenant?.findUnique === 'function'
          ? await this.prisma.tenant.findUnique({
              where: { id: job.tenantId },
              select: { status: true },
            })
          : null;
      if (tenant?.status === 'suspended') return 'noop';
      const user =
        typeof this.prisma.user?.findUnique === 'function'
          ? await this.prisma.user.findUnique({
              where: { id: job.requestedByUserId },
              select: { userRoles: { select: { role: { select: { name: true } } } } },
            })
          : null;
      if (user) {
        const roleNames = user.userRoles.map((ur) => ur.role.name);
        if (!roleNames.includes('SUPER_ADMIN') && !roleNames.includes('CAPTURISTA')) {
          return 'noop';
        }
      }
      const claimToken = await this.jobs.claim(id);
      if (!claimToken) return 'noop';
      try {
        await this.process(job, claimToken);
        return 'processed';
      } catch (error) {
        await this.jobs.markFailed(
          id,
          errorCode(error),
          `export processing: ${errorMessage(error)}`,
          claimToken,
        );
        throw error;
      }
    });
  }

  async reconcile(batchSize = EXPORT_RECONCILE_BATCH_SIZE): Promise<number> {
    return this.jobs.reconcile(
      (id) => new GoogleDriveFileStorageProvider().delete(id),
      new Date(),
      (path) => this.storage.delete(path),
      batchSize,
    );
  }

  private async process(job: ExportJob, claimToken: string): Promise<void> {
    const filename = `${job.module}-${timestamp(job.requestedAt)}-${job.id.slice(0, 8)}.xlsx`;
    const path = buildTenantObjectPath(job.tenantId, 'exports', job.module, filename);
    const output = new PassThrough({ highWaterMark: env.EXPORT_STREAM_HIGH_WATER_MARK });
    const upload = this.storage.uploadStream({
      path,
      mimeType: XLSX_MIME,
      readable: output,
    });
    let uploaded = false;
    const trackedUpload = upload.then((stored) => {
      uploaded = true;
      return stored;
    });
    try {
      const [rowCount, stored] = await Promise.all([this.writer.write(job, output), trackedUpload]);
      await this.jobs.markReady({
        id: job.id,
        claimToken,
        filePath: stored.path,
        driveFilename: filename,
        rowCount,
      });
    } catch (error) {
      output.destroy();
      await trackedUpload.catch(() => undefined);
      // Conservative cleanup policy (W2-B6.0): never delete an object whose
      // persistence result is uncertain. The official reference may already
      // have been published, ownership may have changed, or PostgreSQL may be
      // unavailable. Keep the object as a reconciliation candidate.
      if (uploaded) {
        log('warn', 'export.cleanup_deferred', job.id, { path });
      }
      throw error;
    }
  }
}

function timestamp(value: Date): string {
  const iso = value.toISOString();
  return `${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : 'EXPORT_PROCESSING_FAILED';
}
