import { runWithTenant } from '../../../src/database/tenant-context';
import type { SeedTenant } from '../core/tenant.seed';
import type { SeedPrisma } from '../shared/utils';
import { seedJafraCommerce, jafraSeedId } from './jafra-commerce.seed';

const DEMO_IDS = {
  conversation: '7d3f2c10-1a2b-4c3d-8e4f-5a6b7c8d9e01',
} as const;

const DEMO_CITIZEN_PHONE = '+525500009001';

/**
 * Datos operativos mínimos del tenant de pruebas: etiqueta, ciudadano,
 * conversación, ticket y evento. Todo idempotente y todo con `tenantId`
 * explícito (claves compuestas `tenantId_*` donde el esquema las define).
 */
export async function seedTenantDemoData(prisma: SeedPrisma, tenant: SeedTenant): Promise<void> {
  await runWithTenant(tenant.id, async () => {
    const tag = await prisma.tag.upsert({
      where: { tenantId_name: { tenantId: tenant.id, name: 'demo' } },
      update: { description: 'Etiqueta de datos demo', color: '#2563EB' },
      create: {
        tenantId: tenant.id,
        name: 'demo',
        description: 'Etiqueta de datos demo',
        color: '#2563EB',
      },
      select: { id: true },
    });

    const citizen = await prisma.citizen.upsert({
      where: { tenantId_phone: { tenantId: tenant.id, phone: DEMO_CITIZEN_PHONE } },
      update: { name: 'María Fernanda López', consentGiven: true, consentAt: new Date(0) },
      create: {
        tenantId: tenant.id,
        phone: DEMO_CITIZEN_PHONE,
        name: 'María Fernanda López',
        consentGiven: true,
        consentAt: new Date(0),
      },
      select: { id: true },
    });

    // Reutiliza también el demo anterior: PostgreSQL impide dos conversaciones canónicas
    // para el mismo tenant/contacto/canal/línea, aunque sus UUIDs sean distintos.
    const canonical = await prisma.conversation.findFirst({
      where: {
        tenantId: tenant.id,
        citizenId: citizen.id,
        channel: 'whatsapp',
        communicationLineId: null,
        isCanonical: true,
      },
      select: { id: true },
    });
    const conversation = await prisma.conversation.upsert({
      where: {
        id: canonical?.id ?? jafraSeedId(tenant.id, DEMO_IDS.conversation),
        tenantId: tenant.id,
      },
      update: { citizenId: citizen.id, status: 'open', isCanonical: true },
      create: {
        id: jafraSeedId(tenant.id, DEMO_IDS.conversation),
        tenantId: tenant.id,
        citizenId: citizen.id,
        status: 'open',
        isCanonical: true,
      },
      select: { id: true },
    });

    const ticket = await prisma.ticket.upsert({
      where: { tenantId_folio: { tenantId: tenant.id, folio: 'DEMO-0001' } },
      update: {
        conversationId: conversation.id,
        citizenId: citizen.id,
        title: 'Ticket demo',
        status: 'OPEN',
      },
      create: {
        tenantId: tenant.id,
        conversationId: conversation.id,
        citizenId: citizen.id,
        folio: 'DEMO-0001',
        title: 'Ticket demo',
        status: 'OPEN',
      },
      select: { id: true },
    });

    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { activeTicketId: ticket.id },
    });

    await prisma.event.upsert({
      where: { tenantId_slug: { tenantId: tenant.id, slug: 'demo-evento' } },
      update: {
        title: 'Evento demo',
        status: 'published',
        visibility: 'public',
        startsAt: new Date('2026-01-15T17:00:00.000Z'),
      },
      create: {
        tenantId: tenant.id,
        slug: 'demo-evento',
        title: 'Evento demo',
        description: 'Evento de ejemplo del tenant de pruebas.',
        status: 'published',
        visibility: 'public',
        startsAt: new Date('2026-01-15T17:00:00.000Z'),
      },
    });

    console.log(
      `✅ Tenant demo data ready (tag=${tag.id}, citizen=${citizen.id}, conversation=${conversation.id}, ticket=${ticket.id})`,
    );
  });
  await seedJafraCommerce(prisma, tenant);
}
