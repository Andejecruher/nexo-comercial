import { describe, expect, it, jest } from '@jest/globals';
import { runWithTenant } from '../../database/tenant-context';
import { BulkActionWorker } from '../../services/bulk/bulk-action-worker.service';

const tenantId = '11111111-1111-4111-8111-111111111111';
const jobId = '22222222-2222-4222-8222-222222222222';

describe('BulkActionWorker by ID', () => {
  it('returns not_found for an unknown durable job', async () => {
    const prisma: any = {
      conversationBulkJob: { findUnique: jest.fn(async () => null) },
    };
    const worker = new BulkActionWorker(prisma, {} as never, {} as never, {} as never);

    await expect(
      runWithTenant(tenantId, () => worker.processJobById(jobId)),
    ).resolves.toBe('not_found');
  });

  it('returns noop when the job has no pending items', async () => {
    const prisma: any = {
      conversationBulkJob: {
        findUnique: jest.fn(async () => ({ id: jobId, tenantId })),
      },
    };
    const worker = new BulkActionWorker(prisma, {} as never, {} as never, {} as never);
    const tick = jest.spyOn(worker, 'tick').mockResolvedValue(0);

    await expect(
      runWithTenant(tenantId, () => worker.processJobById(jobId)),
    ).resolves.toBe('noop');
    expect(tick).toHaveBeenCalledWith(100, jobId);
  });

  it('processes only the requested job and reports processed items', async () => {
    const prisma: any = {
      conversationBulkJob: {
        findUnique: jest.fn(async () => ({ id: jobId, tenantId })),
      },
    };
    const worker = new BulkActionWorker(prisma, {} as never, {} as never, {} as never);
    const tick = jest.spyOn(worker, 'tick').mockResolvedValue(3);

    await expect(
      runWithTenant(tenantId, () => worker.processJobById(jobId)),
    ).resolves.toBe('processed');
    expect(tick).toHaveBeenCalledWith(100, jobId);
  });

  it('is safe when a duplicate dispatch finds no pending work', async () => {
    const prisma: any = {
      conversationBulkJob: {
        findUnique: jest.fn(async () => ({ id: jobId, tenantId })),
      },
    };
    const worker = new BulkActionWorker(prisma, {} as never, {} as never, {} as never);
    const tick = jest.spyOn(worker, 'tick').mockResolvedValue(0);

    await expect(
      runWithTenant(tenantId, () => worker.processJobById(jobId)),
    ).resolves.toBe('noop');
    expect(tick).toHaveBeenCalledWith(100, jobId);
  });

  it('uses the tenant persisted with the job', async () => {
    const otherTenant = '33333333-3333-4333-8333-333333333333';
    const prisma: any = {
      conversationBulkJob: {
        findUnique: jest.fn(async () => ({ id: jobId, tenantId: otherTenant })),
      },
    };
    const worker = new BulkActionWorker(prisma, {} as never, {} as never, {} as never);
    const tick = jest.spyOn(worker, 'tick').mockResolvedValue(1);

    await expect(
      runWithTenant(tenantId, () => worker.processJobById(jobId)),
    ).resolves.toBe('processed');
    expect(tick).toHaveBeenCalledWith(100, jobId);
  });
});