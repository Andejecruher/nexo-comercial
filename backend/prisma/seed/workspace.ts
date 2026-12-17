import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { counts } from './accounts';
import { day, demoDate, namespace, seedId, tenants, userEmail } from './dataset';
import type { TenantKey } from './dataset';

const departments = [
  ['ventas', 'Ventas'], ['atencion', 'Atención al cliente'], ['soporte', 'Soporte'],
  ['administracion', 'Administración'], ['almacen', 'Almacén'], ['cotizaciones', 'Cotizaciones'],
] as const;
const week = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'] as const;
const priorities = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
const leadStatuses = ['new', 'contacted', 'engaged', 'converted', 'unsubscribed'] as const;
const messagesPerThread = (index: number) => index % 2 === 0 ? 8 : 7;
const phone = (index: number) => `+1202555${String(100 + index).padStart(4, '0')}`;

async function seedDepartments(tx: Prisma.TransactionClient, tenantId: string) {
  for (const [index, [slug, name]] of departments.entries()) {
    await tx.department.create({
      data: {
        tenantId, slug, name, isActive: index !== departments.length - 1,
        serviceHours: 'Lun–Vie 09:00–18:00', keywords: [slug],
        schedules: { create: week.map((dayOfWeek, i) => ({
          tenantId, dayOfWeek, isOpen: i < 5,
          intervals: i < 5 ? { create: { tenantId, startTime: '09:00', endTime: '18:00' } } : undefined,
        })) },
        scheduleExceptions: index === 0 ? { create: {
          tenantId, type: 'FULLY_CLOSED', startDate: demoDate, endDate: demoDate, reason: 'Synthetic local closure',
        } } : undefined,
      },
    });
  }
}

async function seedThreads(
  tx: Prisma.TransactionClient, key: TenantKey, tenantId: string, lineId: string,
) {
  const { threads, tickets } = tenants[key];
  let records = 0;
  for (let i = 0; i < threads; i++) {
    const id = seedId('conversation', key, i);
    const citizenId = seedId('citizen', key, i);
    const closed = i % 4 === 3;
    const assigned = i % 4 !== 0;
    const assignedUserId = assigned ? seedId('user', key === 'alfa' && i % 4 === 2 ? 'operator.alfa' : `owner.${key}`) : undefined;
    const departmentSlug = departments[i % (departments.length - 1)]![0];
    const createdAt = new Date(demoDate.getTime() - (threads - i) * day);
    const closeAt = new Date(createdAt.getTime() + 3_600_000);
    const status = closed ? 'CLOSED' : i % 4 === 2 ? 'IN_PROGRESS' : 'OPEN';
    await tx.conversation.create({
      data: {
        id, tenantId, citizenId, communicationLineId: lineId, createdAt,
        channel: 'whatsapp', status: closed ? 'closed' : status === 'IN_PROGRESS' ? 'in_progress' : 'open',
        attendanceMode: 'human', botEnabled: false, assignedDept: departmentSlug, assignedUserId,
        transferredAt: assigned ? createdAt : undefined, transferredBy: assignedUserId,
        transferReason: assigned ? 'Synthetic human handover' : undefined,
      },
    });
    await tx.conversationMeta.create({
      data: { conversationId: id, tenantId, communicationLineId: lineId, departmentSlug,
        flowState: closed ? 'CLOSED' : 'HUMAN_FLOW', handoverAt: assigned ? createdAt : undefined,
        handoffKind: assigned ? 'manual_handover' : undefined },
    });
    records += 2;
    if (assignedUserId) {
      await tx.assignment.create({
        data: { tenantId, conversationId: id, userId: assignedUserId, departmentSlug,
          assignedAt: createdAt, isActive: !closed, releasedAt: closed ? closeAt : undefined },
      });
      records++;
    }
    const ticketId = i < tickets ? seedId('ticket', key, i) : undefined;
    if (ticketId) {
      await tx.ticket.create({
        data: {
          id: ticketId, tenantId, conversationId: id, citizenId,
          folio: `20260115120000_0555_${phone(i).slice(-4)}`, title: `Caso demostrativo ${i + 1}`,
          description: 'Historial sintético de atención; sin comunicación externa.',
          status, priority: priorities[i % priorities.length], source: 'WHATSAPP',
          departmentSlug, assignedUserId, createdAt,
          closedAt: closed ? closeAt : undefined, closeSummary: closed ? 'Consulta resuelta localmente.' : undefined,
        },
      });
      records++;
      if (!closed) {
        await tx.conversation.update({ where: { id }, data: { activeTicketId: ticketId } });
      }
      if (assignedUserId) {
        await tx.notification.create({
          data: {
            id: seedId('notification', key, i), eventId: seedId('notification-event', key, i),
            type: 'ticket_assigned', tenantId, ticketId, recipientUserId: assignedUserId,
            assignedUserId, conversationId: id, communicationLineId: lineId, departmentSlug,
            contactName: `Cliente ${i + 1}`, messagePreview: 'Asignación sintética local',
            channel: 'whatsapp', priority: priorities[i % priorities.length], occurredAt: createdAt,
            readAt: closed ? closeAt : undefined,
          },
        });
        records++;
      }
    }
    const messages: Prisma.MessageCreateManyInput[] = Array.from({ length: messagesPerThread(i) }, (_, j) => ({
      id: seedId('message', key, i, j), tenantId, conversationId: id, ticketId,
      direction: j % 2 === 0 ? 'inbound' : 'outbound',
      sendByUserId: j % 2 ? assignedUserId ?? seedId('user', `owner.${key}`) : undefined,
      body: j % 2 ? `Respuesta local simulada ${j}: revisamos tu solicitud.` : `Consulta de demostración ${i + 1}: disponibilidad y precio.`,
      meta: { synthetic: true, deliveryConfirmed: false },
      createdAt: new Date(createdAt.getTime() + j * 60_000),
    }));
    records += (await tx.message.createMany({ data: messages })).count;
    if (ticketId) {
      records += (await tx.ticketMessage.createMany({ data: messages.map((message) => ({
        ticketId, messageId: message.id!, actorType: message.direction === 'inbound' ? 'CITIZEN' : 'AGENT',
        createdAt: message.createdAt,
      })) })).count;
    }
    if (closed) {
      await tx.conversationRead.create({ data: { userId: seedId('user', `owner.${key}`), conversationId: id, lastReadAt: closeAt } });
      records++;
    }
  }
  return records;
}

async function seedCampaigns(
  tx: Prisma.TransactionClient, key: TenantKey, tenantId: string, lineId: string, wabaId: string,
) {
  const spec = tenants[key];
  const templateIds = Array.from({ length: spec.templates }, (_, i) => `${namespace}-${key}-template-${i}`);
  await tx.managedTemplate.createMany({ data: templateIds.map((templateId) => ({ templateId, tenantId, wabaId, createdAt: demoDate })) });
  await tx.templateStatusEvent.createMany({ data: templateIds.map((templateId) => ({
    dedupeKey: createHash('sha256').update(templateId).digest('hex'), tenantId, wabaId,
    templateId, templateName: templateId, status: 'LOCAL_DRAFT',
    reason: 'Synthetic registry metadata; no Meta approval or provider event.', occurredAt: demoDate,
  })) });
  let records = templateIds.length * 2;
  for (let i = 0; i < spec.campaigns; i++) {
    const templateId = templateIds[i % templateIds.length]!;
    await tx.campaign.create({
      data: {
        id: seedId('campaign', key, i), tenantId, lineId, phoneNumberId: `${namespace}-${key}-phone`,
        name: `Campaña comercial demo ${i + 1}`,
        purpose: 'Vista previa local de audiencia; sin ejecución ni entregas.',
        templateId, templateSnapshot: { id: templateId, name: templateId, status: 'LOCAL_DRAFT', synthetic: true },
        mappings: {}, source: 'citizen', status: i % 2 ? 'needs_review' : 'queued', total: 3,
        createdBy: seedId('user', `owner.${key}`), idempotencyKey: seedId('campaign-key', key, i),
        requestHash: createHash('sha256').update(`${namespace}:${key}:${i}`).digest('hex'),
        consentConfirmedAt: demoDate, createdAt: demoDate,
        recipients: { create: [0, 1, 2].map((j) => {
          const index = i * 3 + j;
          return { id: seedId('audience', key, i, j), citizenId: seedId('citizen', key, index), phone: phone(index), variables: {} };
        }) },
      },
    });
    records += 4;
  }
  return records;
}

export async function seedWorkspace(prisma: PrismaClient, key: TenantKey, tenantId: string) {
  const lineId = seedId('line', key);
  const result = counts();
  if (await prisma.communicationLine.findUnique({ where: { id: lineId } })) {
    result.reused = 1;
    return result;
  }
  result.created = await prisma.$transaction(async (tx) => {
    const wabaId = `${namespace}-${key}-waba`;
    await tx.wabaOwnership.create({ data: { tenantId, wabaId } });
    await tx.communicationLine.create({
      data: {
        id: lineId, tenantId, channel: 'whatsapp', provider: 'local-synthetic',
        externalIdentifier: `${namespace}-${key}-line`, displayName: `Línea local ${tenants[key].name}`,
        whatsappBusinessAccountId: wabaId, whatsappPhoneNumberId: `${namespace}-${key}-phone`,
        isActive: false, aiEnabled: false, metadata: { synthetic: true },
      },
    });
    await seedDepartments(tx, tenantId);
    const tag = await tx.tag.create({ data: { tenantId, name: 'Interés demo', color: '#2563EB' } });
    let records = 3 + departments.length * (1 + week.length + 5) + 1;
    records += (await tx.citizen.createMany({
      data: Array.from({ length: tenants[key].contacts }, (_, i) => ({
        id: seedId('citizen', key, i), tenantId, phone: phone(i), name: `Cliente ${i + 1}`,
        lastName: 'Sintético', email: userEmail(`contact.${i + 1}`), leadStatus: leadStatuses[i % leadStatuses.length],
        neighborhood: `Sector demo ${1 + i % 6}`, sourceChannel: 'whatsapp',
        consentGiven: i < 15 || i % 5 !== 4, consentAt: i < 15 || i % 5 !== 4 ? demoDate : undefined,
        createdAt: new Date(demoDate.getTime() - (200 + i) * day),
      })),
    })).count;
    records += (await tx.citizenTag.createMany({ data: Array.from({ length: 15 }, (_, i) => ({
      tenantId, citizenId: seedId('citizen', key, i), tagId: tag.id, assignedById: seedId('user', `owner.${key}`),
    })) })).count;
    records += await seedThreads(tx, key, tenantId, lineId);
    return records + await seedCampaigns(tx, key, tenantId, lineId, wabaId);
  }, { timeout: 30_000 });
  return result;
}
