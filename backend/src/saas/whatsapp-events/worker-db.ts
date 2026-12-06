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

/**
 * The receive-only server uses a dedicated, non-inheriting `nexo_receive` login
 * instead of the dispatch-capable `nexo_worker`. This check fails closed: the
 * identity must be exactly `nexo_receive`, free of role memberships, table reads,
 * schema writes, and every dispatch/media/simulation/generic-batch function, and
 * must hold exactly the receive-only directory, admission and batch ports.
 */
export async function assertReceiveOnlyWhatsAppDatabaseIdentity(worker: PrismaClient): Promise<void> {
  const query = createSimulatedWhatsAppWorkerQuery(worker);
  const [role] = await query<{ safe: boolean }[]>`
    SELECT current_user = 'nexo_receive'
      AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
      AND NOT pg_has_role(current_user, 'nexo_migrator', 'MEMBER')
      AND NOT pg_has_role(current_user, 'nexo_runtime', 'MEMBER')
      AND NOT pg_has_role(current_user, 'nexo_platform', 'MEMBER')
      AND NOT pg_has_role(current_user, 'nexo_worker', 'MEMBER')
      AND NOT has_schema_privilege(current_user, 'saas', 'CREATE')
      AND NOT has_table_privilege(current_user, 'saas.whatsapp_credentials', 'SELECT')
      AND NOT has_table_privilege(current_user, 'saas.whatsapp_pilot_controls', 'SELECT')
      AND NOT has_table_privilege(current_user, 'saas.whatsapp_inbox', 'SELECT')
      AND NOT has_table_privilege(current_user, 'saas.whatsapp_batches', 'SELECT')
      AND NOT has_table_privilege(current_user, 'saas.whatsapp_sends', 'SELECT')
      AND NOT has_table_privilege(current_user, 'saas.messages', 'SELECT')
      AND NOT has_function_privilege(current_user, 'saas.accept_simulated_whatsapp_delivery(jsonb)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.accept_simulated_whatsapp_delivery_engine(jsonb)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.claim_simulated_whatsapp_batch(uuid, integer)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.process_simulated_whatsapp_batch(uuid, uuid)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.retry_simulated_whatsapp_batch(uuid, uuid)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.renew_simulated_whatsapp_batch(uuid, uuid, integer)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.queue_simulated_whatsapp_text(uuid, uuid, uuid, text, text)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.claim_simulated_whatsapp_send(uuid)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.begin_simulated_whatsapp_send(uuid, uuid)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.finish_simulated_whatsapp_send(uuid, uuid, text, text)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.process_simulated_whatsapp_receipt(uuid)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.claim_simulated_whatsapp_media(uuid)', 'EXECUTE')
      AND NOT has_function_privilege(current_user, 'saas.finish_simulated_whatsapp_media(uuid, uuid, text, bytea)', 'EXECUTE')
      AND has_function_privilege(current_user, 'saas.read_receive_only_whatsapp_directory(uuid)', 'EXECUTE')
      AND has_function_privilege(current_user, 'saas.accept_receive_only_whatsapp_delivery(jsonb)', 'EXECUTE')
      AND has_function_privilege(current_user, 'saas.claim_receive_only_whatsapp_batch(uuid, integer)', 'EXECUTE')
      AND has_function_privilege(current_user, 'saas.process_receive_only_whatsapp_batch(uuid, uuid)', 'EXECUTE')
      AND has_function_privilege(current_user, 'saas.retry_receive_only_whatsapp_batch(uuid, uuid)', 'EXECUTE')
      AS safe
    FROM pg_roles WHERE rolname = current_user
  `;
  if (!role?.safe) throw new Error('SaaS receive-only database identity rejected');
}
