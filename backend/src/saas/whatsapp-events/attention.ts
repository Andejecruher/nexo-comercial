import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import { SaasError } from '../errors';

interface Scope {
  tenantId: string;
  lineId: string;
  conversationId: string;
}

const assignment = z.object({ membershipId: z.uuid() }).strict();

export const simulatedWhatsAppAttention = {
  async thread(tx: Prisma.TransactionClient, scope: Scope): Promise<Prisma.JsonValue> {
    const [row] = await tx.$queryRaw<{ value: Prisma.JsonValue }[]>`
      SELECT saas.simulated_whatsapp_thread(${scope.tenantId}::uuid, ${scope.lineId}::uuid,
        ${scope.conversationId}::uuid) AS value
    `;
    if (!row) throw new SaasError(404, 'not_found');
    return row.value;
  },

  async assign(
    tx: Prisma.TransactionClient,
    scope: Scope,
    input: unknown,
  ): Promise<{ id: string }> {
    const { membershipId } = assignment.parse(input);
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT saas.assign_simulated_whatsapp_conversation(${scope.tenantId}::uuid, ${scope.lineId}::uuid,
        ${scope.conversationId}::uuid, ${membershipId}::uuid) AS id
    `;
    if (!row) throw new SaasError(404, 'not_found');
    return { id: row.id };
  },

  async markRead(tx: Prisma.TransactionClient, scope: Scope): Promise<void> {
    await tx.$queryRaw`
      SELECT saas.mark_simulated_whatsapp_read(${scope.tenantId}::uuid, ${scope.lineId}::uuid,
        ${scope.conversationId}::uuid)::text
    `;
  },
};
