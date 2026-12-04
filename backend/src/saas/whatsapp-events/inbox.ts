import type { PrismaClient } from '@prisma/client';

import { SaasError } from '../errors';
import type { SimulatedWhatsAppIngress } from './ingress';

export async function createSimulatedWhatsAppInbox(
  worker: PrismaClient,
): Promise<SimulatedWhatsAppIngress['persist']> {
  const [role] = await worker.$queryRaw<{ safe: boolean }[]>`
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
    try {
      await worker.$queryRaw`
        SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify(events)}::jsonb)
      `;
    } catch (error) {
      if (
        error instanceof Error &&
        'meta' in error &&
        typeof error.meta === 'object' &&
        error.meta &&
        'code' in error.meta &&
        error.meta.code === '42501'
      ) {
        throw new SaasError(403, 'whatsapp_simulation_unavailable');
      }
      throw error;
    }
  };
}
