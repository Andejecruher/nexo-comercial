import type { PrismaClient } from '@prisma/client';

import { createSimulatedWhatsAppWorkerQuery } from './worker-db';

type ReceiptTick = 'idle' | 'pending' | 'applied' | 'duplicate_or_stale' | 'unmatched' | 'blocked';

/** Polls durable receipts independently of any outbound provider call. */
export function createSimulatedWhatsAppReceiptRunner(worker: PrismaClient): {
  tick(hint?: string): Promise<ReceiptTick>;
} {
  const query = createSimulatedWhatsAppWorkerQuery(worker);
  async function tick(hint?: string): Promise<ReceiptTick> {
    const [row] = await query<{ result: ReceiptTick }[]>`
      SELECT saas.process_simulated_whatsapp_receipt(NULLIF(${hint ?? ''}, '')::uuid) AS result
    `;
    return row?.result ?? 'idle';
  }
  return { tick };
}
