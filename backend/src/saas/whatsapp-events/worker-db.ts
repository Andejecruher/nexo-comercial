import type { PrismaClient } from '@prisma/client';

/** Each worker operation owns only a short transaction, never a provider or fixture wait. */
export function createSimulatedWhatsAppWorkerQuery(worker: PrismaClient, onCheckout?: () => void) {
  return <T>(sql: TemplateStringsArray, ...values: unknown[]): Promise<T> =>
    worker.$transaction(
      async (tx) => {
        onCheckout?.();
        // PostgreSQL, not just the caller, cancels a blocked or slow statement.
        // Transaction-local settings keep a reused connection's defaults intact.
        await tx.$queryRaw`
          SELECT set_config('statement_timeout', '1500ms', true),
                 set_config('lock_timeout', '500ms', true),
                 set_config('idle_in_transaction_session_timeout', '5000ms', true)
        `;
        return tx.$queryRaw<T>(sql, ...values);
      },
      { maxWait: 1_000, timeout: 2_000 },
    );
}
