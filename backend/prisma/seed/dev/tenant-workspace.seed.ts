import { randomUUID } from 'node:crypto';
import {
  ConversationChannel,
  ConversationStatus,
  MessageDirection,
  PrismaClient,
  SourceChannel,
  TenantCapabilityKey,
  TenantMembershipStatus,
  TenantStatus,
  TicketPriority,
  TicketSource,
  TicketStatus,
} from '@prisma/client';
import { hashPassword } from '../shared/utils';

/**
 * Local-only SaaS workspace demo seed (Phase 2.9C–G).
 *
 * Creates two synthetic tenants with an owner, a read-only member, explicit
 * tenant-role permissions, explicit capability rows (outbound messaging and
 * AI stay disabled) and a small, clearly attributable operational dataset.
 *
 * Guard rails: refuses to run in production and only runs when the caller
 * sets SEED_TENANT_WORKSPACE=1. Every write is keyed by a natural unique key
 * (slug, email, tenant+phone, tenant+name…) so re-running it is a no-op for
 * rows that already exist. It never deletes anything.
 */

const OWNER_PERMISSIONS = [
  'tenant.workspace.read',
  'tenant.crm.read',
  'tenant.crm.write',
  'tenant.tickets.read',
  'tenant.tickets.manage',
  'tenant.messaging.read',
  'tenant.conversations.manage',
  'tenant.campaigns.read',
  'tenant.campaigns.manage',
  'tenant.campaigns.execute',
  'tenant.templates.read',
  'tenant.templates.manage',
  'tenant.inventory.read',
  'tenant.inventory.products.manage',
  'tenant.inventory.warehouses.manage',
  'tenant.inventory.movements.manage',
  'tenant.catalog.read',
  'tenant.catalog.manage',
  'tenant.catalog.publish',
] as const;

const READER_PERMISSIONS = [
  'tenant.workspace.read',
  'tenant.crm.read',
  'tenant.tickets.read',
  'tenant.messaging.read',
  'tenant.campaigns.read',
  'tenant.templates.read',
  'tenant.inventory.read',
  'tenant.catalog.read',
] as const;

/** Explicit local enablement. Outbound/AI capabilities are intentionally absent. */
const ENABLED_CAPABILITIES: TenantCapabilityKey[] = [
  TenantCapabilityKey.crm,
  TenantCapabilityKey.tickets,
  TenantCapabilityKey.campaigns,
  TenantCapabilityKey.templates,
  TenantCapabilityKey.messaging_read,
  TenantCapabilityKey.messaging_inbound,
  TenantCapabilityKey.messaging_media,
  TenantCapabilityKey.messaging_realtime,
];

interface TenantSpec {
  slug: string;
  name: string;
  primaryColor: string;
  secondaryColor: string;
  ownerEmail: string;
  ownerName: string;
  readerEmail: string;
  readerName: string;
  phonePrefix: string;
  people: Array<{ name: string; lastName: string }>;
  folio: string;
}

const SPECS: TenantSpec[] = [
  {
    slug: 'nexo-demo-alfa',
    name: 'Nexo Demo Alfa',
    primaryColor: '#7C3AED',
    secondaryColor: '#111827',
    ownerEmail: 'ana.alfa@demo.local',
    ownerName: 'Ana Alfa (demo)',
    readerEmail: 'lector.alfa@demo.local',
    readerName: 'Lector Alfa (demo)',
    phonePrefix: '+5215500000',
    people: [
      { name: 'María', lastName: 'Alfa Uno' },
      { name: 'José', lastName: 'Alfa Dos' },
      { name: 'Laura', lastName: 'Alfa Tres' },
    ],
    folio: 'DEMOALFA000001',
  },
  {
    slug: 'nexo-demo-beta',
    name: 'Nexo Demo Beta',
    primaryColor: '#0F766E',
    secondaryColor: '#0F172A',
    ownerEmail: 'bruno.beta@demo.local',
    ownerName: 'Bruno Beta (demo)',
    readerEmail: 'lector.beta@demo.local',
    readerName: 'Lector Beta (demo)',
    phonePrefix: '+5215599990',
    people: [
      { name: 'Carmen', lastName: 'Beta Uno' },
      { name: 'Diego', lastName: 'Beta Dos' },
      { name: 'Sofía', lastName: 'Beta Tres' },
    ],
    folio: 'DEMOBETA000001',
  },
];

async function upsertUser(
  prisma: PrismaClient,
  email: string,
  fullName: string,
  password: string,
): Promise<{ id: string }> {
  const hashedPassword = await hashPassword(password);
  return prisma.user.upsert({
    where: { email },
    update: { fullName, isActive: true, hashedPassword },
    create: { email, fullName, isActive: true, hashedPassword },
    select: { id: true },
  });
}

async function grantRole(
  prisma: PrismaClient,
  tenantId: string,
  slug: string,
  name: string,
  membershipId: string,
  permissionSlugs: readonly string[],
): Promise<void> {
  const role = await prisma.tenantRole.upsert({
    where: { tenantId_slug: { tenantId, slug } },
    update: {},
    create: { tenantId, slug, name },
    select: { id: true },
  });
  const permissions = await prisma.permission.findMany({
    where: { slug: { in: [...permissionSlugs] }, isActive: true },
    select: { id: true, slug: true },
  });
  const missing = permissionSlugs.filter((slug) => !permissions.some((p) => p.slug === slug));
  if (missing.length > 0) {
    throw new Error(
      `Tenant permissions not in catalog (run core seed first): ${missing.join(', ')}`,
    );
  }
  for (const permission of permissions) {
    await prisma.tenantRolePermission.upsert({
      where: {
        tenantId_tenantRoleId_permissionId: {
          tenantId,
          tenantRoleId: role.id,
          permissionId: permission.id,
        },
      },
      update: {},
      create: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await prisma.tenantMembershipRole.upsert({
    where: {
      tenantId_membershipId_tenantRoleId: {
        tenantId,
        membershipId,
        tenantRoleId: role.id,
      },
    },
    update: {},
    create: { tenantId, membershipId, tenantRoleId: role.id },
  });
}

async function seedTenant(prisma: PrismaClient, spec: TenantSpec, enabledBy: string | null) {
  const ownerPassword = process.env.DEMO_OWNER_PASSWORD ?? 'DemoOwner2026!';
  const readerPassword = process.env.DEMO_READER_PASSWORD ?? 'DemoLector2026!';
  const owner = await upsertUser(prisma, spec.ownerEmail, spec.ownerName, ownerPassword);
  const reader = await upsertUser(prisma, spec.readerEmail, spec.readerName, readerPassword);

  const tenant = await prisma.tenant.upsert({
    where: { slug: spec.slug },
    update: { status: TenantStatus.active, ownerId: owner.id },
    create: {
      name: spec.name,
      slug: spec.slug,
      contactEmail: spec.ownerEmail,
      timezone: 'America/Mexico_City',
      currency: 'MXN',
      ownerId: owner.id,
      status: TenantStatus.active,
    },
    select: { id: true },
  });

  await prisma.tenantBranding.upsert({
    where: { tenantId: tenant.id },
    update: { primaryColor: spec.primaryColor, secondaryColor: spec.secondaryColor },
    create: {
      tenantId: tenant.id,
      primaryColor: spec.primaryColor,
      secondaryColor: spec.secondaryColor,
    },
  });

  for (const capability of ENABLED_CAPABILITIES) {
    await prisma.tenantCapability.upsert({
      where: { tenantId_capability: { tenantId: tenant.id, capability } },
      update: { enabled: true },
      create: {
        tenantId: tenant.id,
        capability,
        enabled: true,
        enabledAt: new Date(),
        enabledBy,
        reason: 'Local SaaS demo seed (SEED_TENANT_WORKSPACE=1)',
      },
    });
  }

  const membershipFor = async (userId: string) =>
    prisma.tenantMembership.upsert({
      where: { tenantId_userId: { tenantId: tenant.id, userId } },
      update: { status: TenantMembershipStatus.active, joinedAt: new Date() },
      create: {
        tenantId: tenant.id,
        userId,
        status: TenantMembershipStatus.active,
        joinedAt: new Date(),
      },
      select: { id: true },
    });

  const ownerMembership = await membershipFor(owner.id);
  const readerMembership = await membershipFor(reader.id);
  await grantRole(prisma, tenant.id, 'owner', 'Owner', ownerMembership.id, OWNER_PERMISSIONS);
  await grantRole(prisma, tenant.id, 'lector', 'Lector (demo)', readerMembership.id, READER_PERMISSIONS);

  // Department with a full-week schedule (open 9–18) so availability resolves.
  const department = await prisma.department.upsert({
    where: { tenantId_slug: { tenantId: tenant.id, slug: 'ventas' } },
    update: {},
    create: {
      tenantId: tenant.id,
      slug: 'ventas',
      name: `Ventas ${spec.name}`,
      description: 'Departamento de ventas de demostración local.',
      isActive: true,
      keywords: ['ventas', 'cotización', 'precio'],
    },
    select: { id: true },
  });
  for (const dayOfWeek of [
    'MONDAY',
    'TUESDAY',
    'WEDNESDAY',
    'THURSDAY',
    'FRIDAY',
  ] as const) {
    const schedule = await prisma.departmentSchedule.upsert({
      where: { departmentId_dayOfWeek: { departmentId: department.id, dayOfWeek } },
      update: { tenantId: tenant.id, isOpen: true },
      create: { tenantId: tenant.id, departmentId: department.id, dayOfWeek, isOpen: true },
      select: { id: true },
    });
    await prisma.departmentScheduleInterval.upsert({
      where: {
        scheduleId_startTime_endTime: { scheduleId: schedule.id, startTime: '09:00', endTime: '18:00' },
      },
      update: {},
      create: { tenantId: tenant.id, scheduleId: schedule.id, startTime: '09:00', endTime: '18:00' },
    });
  }

  const tags: Array<{ id: string }> = [];
  for (const [index, tagName] of ['Interesado', 'Demo'].entries()) {
    tags.push(
      await prisma.tag.upsert({
        where: { tenantId_name: { tenantId: tenant.id, name: tagName } },
        update: {},
        create: { tenantId: tenant.id, name: tagName, color: index === 0 ? '#2563EB' : '#64748B' },
        select: { id: true },
      }),
    );
  }

  const citizens = [];
  for (const [index, person] of spec.people.entries()) {
    citizens.push(
      await prisma.citizen.upsert({
        where: {
          tenantId_phone: { tenantId: tenant.id, phone: `${spec.phonePrefix}0${index + 1}` },
        },
        update: {},
        create: {
          tenantId: tenant.id,
          phone: `${spec.phonePrefix}0${index + 1}`,
          name: person.name,
          lastName: person.lastName,
          sourceChannel: SourceChannel.whatsapp,
          consentGiven: true,
          consentAt: new Date(),
          interests: index === 0 ? ['Demo'] : [],
        },
        select: { id: true },
      }),
    );
  }
  await prisma.citizenTag.upsert({
    where: { citizenId_tagId: { citizenId: citizens[0]!.id, tagId: tags[0]!.id } },
    update: {},
    create: { tenantId: tenant.id, citizenId: citizens[0]!.id, tagId: tags[0]!.id, assignedById: owner.id },
  });

  const line = await prisma.communicationLine.upsert({
    where: {
      channel_externalIdentifier: {
        channel: ConversationChannel.whatsapp,
        externalIdentifier: `demo-line-${spec.slug}`,
      },
    },
    update: { tenantId: tenant.id, isActive: true },
    create: {
      tenantId: tenant.id,
      channel: ConversationChannel.whatsapp,
      externalIdentifier: `demo-line-${spec.slug}`,
      phoneNumber: `${spec.phonePrefix}99`,
      provider: 'demo-local',
      displayName: `Línea demo ${spec.name}`,
      isActive: true,
      whatsappBusinessAccountId: `waba-demo-${spec.slug}`,
      whatsappPhoneNumberId: `phone-demo-${spec.slug}`,
    },
    select: { id: true },
  });

  await prisma.conversation.upsert({
    where: { id: conversationIdFor(spec) },
    update: {},
    create: {
      id: conversationIdFor(spec),
      tenantId: tenant.id,
      citizenId: citizens[0]!.id,
      communicationLineId: line.id,
      status: ConversationStatus.open,
      channel: ConversationChannel.whatsapp,
      assignedDept: 'ventas',
    },
  });

  const ticket =
    (await prisma.ticket.findFirst({
      where: { tenantId: tenant.id, folio: spec.folio },
      select: { id: true },
    })) ??
    (await prisma.ticket.create({
      data: {
        tenantId: tenant.id,
        conversationId: conversationIdFor(spec),
        citizenId: citizens[0]!.id,
        folio: spec.folio,
        status: TicketStatus.OPEN,
        priority: TicketPriority.MEDIUM,
        source: TicketSource.WHATSAPP,
        title: `Caso demo ${spec.name}`,
        description: 'Ticket sintético creado por el seeder local de workspace.',
        departmentSlug: 'ventas',
        // Tenant notifications are addressed through the ticket assignee.
        assignedUserId: owner.id,
      },
      select: { id: true },
    }));
  await prisma.ticket.update({
    where: { id: ticket.id },
    data: { assignedUserId: owner.id },
  });

  for (const [index, message] of [
    { direction: MessageDirection.inbound, body: `Hola, es un mensaje sintético de ${spec.name}.` },
    { direction: MessageDirection.outbound, body: 'Respuesta sintética de demostración (sin envío real).' },
  ].entries()) {
    const key = `demo-${spec.slug}-msg-${index + 1}`;
    const existing = await prisma.message.findFirst({ where: { idempotencyKey: key }, select: { id: true } });
    if (!existing) {
      await prisma.message.create({
        data: {
          tenantId: tenant.id,
          conversationId: conversationIdFor(spec),
          ticketId: ticket.id,
          body: message.body,
          direction: message.direction,
          idempotencyKey: key,
          sendByUserId: message.direction === MessageDirection.outbound ? owner.id : null,
        },
      });
    }
  }

  const existingNotification = await prisma.notification.findFirst({
    where: { tenantId: tenant.id, ticketId: ticket.id, recipientUserId: owner.id },
    select: { id: true },
  });
  if (!existingNotification) {
    await prisma.notification.create({
      data: {
        tenantId: tenant.id,
        ticketId: ticket.id,
        recipientUserId: owner.id,
        eventId: randomUUID(),
        type: 'ticket_created',
        conversationId: conversationIdFor(spec),
        communicationLineId: line.id,
        priority: 'MEDIUM',
        departmentSlug: 'ventas',
        occurredAt: new Date(),
      },
    });
  }

  await prisma.managedTemplate.upsert({
    where: { templateId: `demo_tpl_${spec.slug}` },
    update: { tenantId: tenant.id },
    create: {
      templateId: `demo_tpl_${spec.slug}`,
      tenantId: tenant.id,
      wabaId: `waba-demo-${spec.slug}`,
    },
  });

  const existingCampaign = await prisma.campaign.findFirst({
    where: { tenantId: tenant.id, name: `Campaña demo ${spec.name}` },
    select: { id: true },
  });
  if (!existingCampaign) {
    await prisma.campaign.create({
      data: {
        tenantId: tenant.id,
        name: `Campaña demo ${spec.name}`,
        purpose: 'Difusión sintética local (sin envío real).',
        lineId: line.id,
        phoneNumberId: `phone-demo-${spec.slug}`,
        templateId: `demo_tpl_${spec.slug}`,
        templateSnapshot: {},
        mappings: {},
        source: 'citizen',
        total: citizens.length,
        createdBy: owner.id,
        idempotencyKey: randomUUID(),
        requestHash: '0'.repeat(64),
        consentConfirmedAt: new Date(),
      },
    });
  }

  console.log(
    `✅ Demo tenant ${spec.slug}: owner=${spec.ownerEmail} reader=${spec.readerEmail}`,
  );
}

function conversationIdFor(spec: TenantSpec): string {
  // Deterministic UUIDv5-shaped literal derived from the slug suffix only.
  return spec.slug.endsWith('alfa')
    ? '11111111-1111-4111-8111-111111111111'
    : '22222222-2222-4222-8222-222222222222';
}

export async function seedTenantWorkspace(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run the tenant workspace demo seed in production.');
  }
  if (process.env.SEED_TENANT_WORKSPACE !== '1') {
    throw new Error('Set SEED_TENANT_WORKSPACE=1 to run the local tenant workspace demo seed.');
  }

  const superadminEmail = process.env.SUPERADMIN_EMAIL ?? 'admin@nexocomercial.mx';
  const superadmin = await prisma.user.findUnique({
    where: { email: superadminEmail.toLowerCase().trim() },
    select: { id: true },
  });

  for (const spec of SPECS) {
    await seedTenant(prisma, spec, superadmin?.id ?? null);
  }
}
