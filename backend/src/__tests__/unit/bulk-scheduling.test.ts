import { describe, expect, it, jest } from '@jest/globals';
import { BulkActionWorker, BULK_INTERVAL_MS, BULK_POLL_INTERVAL_MS } from '../../services/bulk/bulk-action-worker.service';

describe('BulkActionWorker scheduling', () => {
  it('exposes cooldown of 1000ms and poll interval of 5000ms', () => {
    expect(BULK_INTERVAL_MS).toBe(1000);
    expect(BULK_POLL_INTERVAL_MS).toBe(5000);
  });

  it('schedules the next cycle with the poll interval after a tick', async () => {
    const prisma: any = {
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      $queryRaw: jest.fn(async () => [{ acquired: true }]),
      conversationBulkItem: {
        updateMany: jest.fn(async () => ({ count: 0 })),
        count: jest.fn(async () => 0),
        findFirst: jest.fn(async () => null),
        findMany: jest.fn(async () => []),
      },
    };
    const worker = new BulkActionWorker(prisma, {} as never, {} as never, {} as never);
    const realSetTimeout = global.setTimeout;
    const spy = jest.spyOn(global, 'setTimeout').mockImplementation((fn: any, delay?: number) => {
      return realSetTimeout(() => {}, 0) as any;
    });
    worker.start();
    await new Promise((r) => realSetTimeout(r, 50));
    const delays = spy.mock.calls.map((c) => c[1]);
    expect(delays).toContain(BULK_POLL_INTERVAL_MS);
    await worker.stop();
    spy.mockRestore();
  });
});