import type { PrismaClient } from '@prisma/client';

import { SaasError } from '../errors';
import type { SimulatedWhatsAppIngress } from './ingress';
import { recordPilotAdmission, type PilotTelemetry } from './pilot-telemetry';
import { createSimulatedWhatsAppWorkerQuery } from './worker-db';

function prismaFailure(error: unknown) {
  if (!(error instanceof Error)) return {};
  return {
    code: 'code' in error ? error.code : undefined,
    sqlstate:
      'meta' in error && typeof error.meta === 'object' && error.meta && 'code' in error.meta
        ? error.meta.code
        : undefined,
  };
}

export async function createSimulatedWhatsAppInbox(
  worker: PrismaClient,
  telemetry?: Pick<PilotTelemetry, 'recordAdmission'>,
): Promise<SimulatedWhatsAppIngress['persist']> {
  const query = createSimulatedWhatsAppWorkerQuery(worker);
  const [role] = await query<{ safe: boolean }[]>`
    SELECT current_user = 'nexo_worker'
      AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
      AND NOT pg_has_role(current_user, 'nexo_migrator', 'MEMBER')
      AND NOT pg_has_role(current_user, 'nexo_runtime', 'MEMBER')
      AND NOT pg_has_role(current_user, 'nexo_platform', 'MEMBER')
      AND NOT has_schema_privilege(current_user, 'saas', 'CREATE')
      AND NOT has_table_privilege(current_user, 'saas.whatsapp_inbox', 'SELECT,INSERT,UPDATE,DELETE')
      AND has_function_privilege(current_user, 'saas.accept_simulated_whatsapp_delivery(jsonb)', 'EXECUTE') AS safe
    FROM pg_roles WHERE rolname = current_user
  `;
  if (!role?.safe) throw new Error('SaaS WhatsApp worker database identity rejected');

  return async (events) => {
    let acquired = false;
    const admit = createSimulatedWhatsAppWorkerQuery(worker, () => {
      acquired = true;
    });
    try {
      await admit`
        SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify(events)}::jsonb)
      `;
    } catch (error) {
      const { code, sqlstate } = prismaFailure(error);
      if (sqlstate === '42501') {
        recordPilotAdmission(telemetry, 'denied');
        throw new SaasError(403, 'whatsapp_simulation_unavailable');
      }
      recordPilotAdmission(
        telemetry,
        sqlstate === '55P03'
          ? 'lock_timeout'
          : sqlstate === '57014'
            ? 'statement_timeout'
            : code === 'P2024' || (!acquired && code === 'P2028')
              ? 'checkout_timeout'
              : 'failure',
      );
      throw error;
    }
    // Interactive transaction resolves only after commit; errors never become ACKs.
    recordPilotAdmission(telemetry, 'committed');
  };
}
