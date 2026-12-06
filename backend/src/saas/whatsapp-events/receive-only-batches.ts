import type { PrismaClient } from '@prisma/client';

import { createSimulatedWhatsAppWorkerQuery } from './worker-db';

interface ReceiveOnlyClaim {
  batch_id: string;
  token: string;
}

/**
 * Scoped batch runner for the receive-only profile. It drives only the
 * pilot-scoped claim/process/retry ports, so expired-lease recovery and
 * projection never touch a tenant or line outside the designated pilot.
 */
export function createReceiveOnlyWhatsAppBatchRunner(worker: PrismaClient): {
  tick(hint?: string): Promise<string>;
} {
  const query = createSimulatedWhatsAppWorkerQuery(worker);
  async function tick(hint?: string) {
    const [claim] = await query<ReceiveOnlyClaim[]>`
      SELECT batch_id, token FROM saas.claim_receive_only_whatsapp_batch(NULLIF(${hint ?? ''}, '')::uuid, 30)
    `;
    if (!claim) return 'idle';
    try {
      const [row] = await query<{ result: 'completed' | 'stale' | 'cancelled' }[]>`
        SELECT saas.process_receive_only_whatsapp_batch(${claim.batch_id}::uuid, ${claim.token}::uuid) AS result
      `;
      return row?.result ?? 'stale';
    } catch {
      // Never leak event content or database query details. Database time and
      // the fence determine whether the failed attempt is still ours to retry.
      const [row] = await query<{ rescheduled: boolean }[]>`
        SELECT saas.retry_receive_only_whatsapp_batch(${claim.batch_id}::uuid, ${claim.token}::uuid) AS rescheduled
      `;
      return row?.rescheduled ? 'rescheduled' : 'stale';
    }
  }
  return { tick };
}
