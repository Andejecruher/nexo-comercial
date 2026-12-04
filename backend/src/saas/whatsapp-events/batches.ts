import type { PrismaClient } from '@prisma/client';

import { createSimulatedWhatsAppWorkerQuery } from './worker-db';

interface Claim {
  batch_id: string;
  token: string;
}

export function createSimulatedWhatsAppBatchRunner(worker: PrismaClient): {
  tick(hint?: string): Promise<string>;
} {
  const query = createSimulatedWhatsAppWorkerQuery(worker);
  async function tick(hint?: string) {
    const [claim] = await query<Claim[]>`
      SELECT batch_id, token FROM saas.claim_simulated_whatsapp_batch(NULLIF(${hint ?? ''}, '')::uuid, 30)
    `;
    if (!claim) return 'idle';
    try {
      const [row] = await query<{ result: 'completed' | 'stale' | 'cancelled' }[]>`
        SELECT saas.process_simulated_whatsapp_batch(${claim.batch_id}::uuid, ${claim.token}::uuid) AS result
      `;
      return row?.result ?? 'stale';
    } catch {
      // Never leak event content or database query details. Database time and
      // the fence determine whether the failed attempt is still ours to retry.
      const [row] = await query<{ rescheduled: boolean }[]>`
        SELECT saas.retry_simulated_whatsapp_batch(${claim.batch_id}::uuid, ${claim.token}::uuid) AS rescheduled
      `;
      return row?.rescheduled ? 'rescheduled' : 'stale';
    }
  }
  return { tick };
}
