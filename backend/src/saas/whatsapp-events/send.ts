import type { Prisma, PrismaClient } from '@prisma/client';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';

import type { TenantContext } from '../context';
import { SaasError } from '../errors';
import { createSimulatedWhatsAppWorkerQuery } from './worker-db';

const simulationSend = z.object({ body: z.string().trim().min(1).max(4096) }).strict();
const requestKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
// Leave time to record the outcome under the database's 30-second lease.
const PROVIDER_TIMEOUT_MS = 5_000;
// Do not hand a very late claim result to even the fake transport. Start the
// local clock before checkout, well before the database's 30-second lease.
const HANDOFF_BUDGET_MS = 10_000;

export async function queueSimulatedWhatsAppText(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  lineId: string,
  conversationId: string,
  key: string | undefined,
  input: unknown,
): Promise<{ id: string; mode: 'simulation'; state: 'queued_or_existing' }> {
  const { body } = simulationSend.parse(input);
  const idempotencyKey = requestKey.parse(key);
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT saas.queue_simulated_whatsapp_text(${context.tenantId}::uuid, ${lineId}::uuid,
      ${conversationId}::uuid, ${idempotencyKey}, ${body}) AS id
  `;
  if (!row) throw new SaasError(503, 'whatsapp_simulation_unavailable');
  return { id: row.id, mode: 'simulation', state: 'queued_or_existing' };
}

export interface SimulatedWhatsAppSend {
  jobId: string;
  lineId: string;
  integrationId: string;
  phoneNumberId: string;
  normalizedPhone: string;
  body: string;
}

export type SimulatedSendOutcome =
  | { kind: 'accepted'; externalId: string }
  | { kind: 'retryable' | 'rejected' | 'unknown' };

export interface SimulatedWhatsAppProvider {
  readonly mode: 'simulation';
  send(job: SimulatedWhatsAppSend, signal: AbortSignal): Promise<SimulatedSendOutcome>;
}

/** A deterministic no-I/O adapter. Test fixtures can inject a different outcome by job. */
export const simulatedWhatsAppProvider: SimulatedWhatsAppProvider = {
  mode: 'simulation',
  send: ({ jobId }) => Promise.resolve({ kind: 'accepted', externalId: 'sim-' + jobId }),
};

interface SendClaim {
  job_id: string;
  token: string;
}
interface SendContext {
  line_id: string;
  integration_id: string;
  phone_number_id: string;
  normalized_phone: string;
  body: string;
}

export function createSimulatedWhatsAppSendRunner(
  worker: PrismaClient,
  provider: SimulatedWhatsAppProvider,
): { tick(hint?: string): Promise<string> } {
  if (provider.mode !== 'simulation') throw new Error('Only simulation dispatch is available');
  const query = createSimulatedWhatsAppWorkerQuery(worker);
  async function tick(hint?: string) {
    const started = performance.now();
    const [claim] = await query<SendClaim[]>`
      SELECT * FROM saas.claim_simulated_whatsapp_send(NULLIF(${hint ?? ''}, '')::uuid)
    `;
    if (!claim) return 'idle';
    const [job] = await query<SendContext[]>`
      SELECT * FROM saas.begin_simulated_whatsapp_send(${claim.job_id}::uuid, ${claim.token}::uuid)
    `;
    if (!job) return 'blocked';
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let outcome: SimulatedSendOutcome = { kind: 'unknown' };
    if (performance.now() - started < HANDOFF_BUDGET_MS) {
      try {
        const timeout = new Promise<SimulatedSendOutcome>((resolve) => {
          deadline = setTimeout(() => {
            // Settle before notifying the fixture: a result produced on abort is still late.
            resolve({ kind: 'unknown' });
            controller.abort();
          }, PROVIDER_TIMEOUT_MS);
        });
        outcome = await Promise.race([
          timeout,
          provider.send(
            {
              jobId: claim.job_id,
              lineId: job.line_id,
              integrationId: job.integration_id,
              phoneNumberId: job.phone_number_id,
              normalizedPhone: job.normalized_phone,
              body: job.body,
            },
            controller.signal,
          ),
        ]);
      } catch {
        outcome = { kind: 'unknown' };
      } finally {
        clearTimeout(deadline);
      }
    }
    if (outcome.kind === 'accepted' && !/^sim-[A-Za-z0-9_-]{1,200}$/.test(outcome.externalId)) {
      outcome = { kind: 'unknown' };
    }
    const external = outcome.kind === 'accepted' ? outcome.externalId : '';
    // If this acknowledgement fails, the database reaper treats an expired
    // sending claim as unknown. It will not execute the provider call again.
    const [row] = await query<{ state: string }[]>`
      SELECT saas.finish_simulated_whatsapp_send(${claim.job_id}::uuid, ${claim.token}::uuid,
        ${outcome.kind}, NULLIF(${external}, '')) AS state
    `;
    return row?.state ?? 'stale';
  }
  return { tick };
}
