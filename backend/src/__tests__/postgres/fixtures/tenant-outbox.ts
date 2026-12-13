import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

export interface TenantOutboxFixture {
  tenantId: string;
  lineId: string;
  conversationId: string;
  messageId: string;
}

/**
 * Minimal real ownership chain required by the tenant outbox database checks:
 * tenant → communication line → citizen → conversation → message.
 *
 * Tests that only exercise selection/admission still use real rows so a
 * constraint is never weakened to make a test pass.
 */
export async function createTenantOutboxFixture(
  db: PrismaClient,
  tenantId: string = randomUUID(),
): Promise<TenantOutboxFixture> {
  await db.tenant.create({
    data: {
      id: tenantId,
      name: `Fixture ${tenantId.slice(0, 8)}`,
      slug: `fixture-${tenantId}`,
      contactEmail: `fixture-${tenantId}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status: 'active',
    },
  });
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      externalIdentifier: `fixture-line-${tenantId}`,
      displayName: 'fixture',
      channel: 'whatsapp',
      isActive: true,
      whatsappPhoneNumberId: `fixture-pnid-${tenantId}`,
      whatsappAccessToken: `fixture-token-${tenantId}`,
      whatsappAppSecret: `fixture-secret-${tenantId}`,
    },
  });
  const citizen = await db.citizen.create({
    data: {
      phone: `+52155${randomUUID().replace(/\D/g, '').slice(0, 8)}`,
      tenantId,
    },
  });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, tenantId, communicationLineId: line.id },
  });
  await db.conversationMeta.create({
    data: { conversationId: conversation.id, tenantId, communicationLineId: line.id },
  });
  const message = await db.message.create({
    data: {
      tenantId,
      conversationId: conversation.id,
      body: 'fixture',
      direction: 'outbound',
      meta: { lineId: line.id },
    },
  });
  return {
    tenantId,
    lineId: line.id,
    conversationId: conversation.id,
    messageId: message.id,
  };
}
