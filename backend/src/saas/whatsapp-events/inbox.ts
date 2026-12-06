import type { PrismaClient } from '@prisma/client';

import { SaasError } from '../errors';
import type { SimulatedWhatsAppIngress } from './ingress';
import { recordPilotAdmission, type PilotTelemetry } from './pilot-telemetry';
import {
  assertReceiveOnlyWhatsAppDatabaseIdentity,
  createSimulatedWhatsAppWorkerQuery,
} from './worker-db';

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

async function createWhatsAppInbox(
  worker: PrismaClient,
  telemetry: Pick<PilotTelemetry, 'recordAdmission'> | undefined,
  receiveOnly: boolean,
): Promise<SimulatedWhatsAppIngress['persist']> {
  if (receiveOnly) {
    // The receive-only principal is a dedicated, non-inheriting login with no
    // dispatch, media, simulation or table-read authority.
    await assertReceiveOnlyWhatsAppDatabaseIdentity(worker);
  } else {
    const startupQuery = createSimulatedWhatsAppWorkerQuery(worker);
    const [role] = await startupQuery<{ safe: boolean }[]>`
      SELECT current_user = 'nexo_worker'
        AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
        AND NOT pg_has_role(current_user, 'nexo_migrator', 'MEMBER')
        AND NOT pg_has_role(current_user, 'nexo_runtime', 'MEMBER')
        AND NOT pg_has_role(current_user, 'nexo_platform', 'MEMBER')
        AND NOT has_schema_privilege(current_user, 'saas', 'CREATE')
        AND NOT has_table_privilege(current_user, 'saas.whatsapp_inbox', 'SELECT,INSERT,UPDATE,DELETE')
        AND has_function_privilege(current_user, 'saas.accept_simulated_whatsapp_delivery(jsonb)', 'EXECUTE')
        AS safe
      FROM pg_roles WHERE rolname = current_user
    `;
    if (!role?.safe) throw new Error('SaaS WhatsApp worker database identity rejected');
  }

  return async (events) => {
    let acquired = false;
    const admit = createSimulatedWhatsAppWorkerQuery(worker, () => {
      acquired = true;
    });
    try {
      if (receiveOnly) {
        await admit`
          SELECT saas.accept_receive_only_whatsapp_delivery(${JSON.stringify(events)}::jsonb)
        `;
      } else {
        await admit`
          SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify(events)}::jsonb)
        `;
      }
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

export function createSimulatedWhatsAppInbox(
  worker: PrismaClient,
  telemetry?: Pick<PilotTelemetry, 'recordAdmission'>,
): Promise<SimulatedWhatsAppIngress['persist']> {
  return createWhatsAppInbox(worker, telemetry, false);
}

export function createReceiveOnlyWhatsAppInbox(
  worker: PrismaClient,
  telemetry?: Pick<PilotTelemetry, 'recordAdmission'>,
): Promise<SimulatedWhatsAppIngress['persist']> {
  return createWhatsAppInbox(worker, telemetry, true);
}
