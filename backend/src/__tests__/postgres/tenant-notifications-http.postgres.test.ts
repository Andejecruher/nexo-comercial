import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { createTenantNotificationsRouter } from '../../routes/tenant-notifications.routes';
import { ensureTenantOwnerAccess } from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.5F — tenant-scoped private notification feed.
 *
 * Real PostgreSQL + the real Express chain:
 * JWT → TenantContext → tickets capability → tenant.tickets.read|manage →
 * recipient/owner/revalidation predicates.
 */
const admin = new PrismaClient();
const database = `nexo_notif_http_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/notifications';
const READ = 'tenant.tickets.read';
const MANAGE = 'tenant.tickets.manage';

let db: PrismaClient;
let app: Application;
let capabilities: TenantCapabilityService;

interface Actor {
  id: string;
  token: string;
}
const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};

function tokenFor(
  user: { id: string; email: string; fullName: string | null },
  roles: Parameters<typeof signAccessToken>[0]['roles'] = [],
) {
  return `Bearer ${signAccessToken({
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    roles,
  })}`;
}

async function makeUser(
  key: string,
  roles: Parameters<typeof signAccessToken>[0]['roles'] = [],
): Promise<Actor> {
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const actor = { id: user.id, token: tokenFor(user, roles) };
  actors[key] = actor;
  return actor;
}

async function grant(
  tenantId: string,
  userId: string,
  slugs: string[],
  status: TenantMembershipStatus = TenantMembershipStatus.active,
): Promise<void> {
  const membership = await db.tenantMembership.create({
    data: { tenantId, userId, status, joinedAt: new Date() },
  });
  const role = await db.tenantRole.create({
    data: { tenantId, name: `role-${randomUUID().slice(0, 8)}`, slug: `role-${randomUUID()}` },
  });
  for (const slug of new Set(['tenant.workspace.read', ...slugs])) {
    const permission = await db.permission.findUniqueOrThrow({ where: { slug } });
    await db.tenantRolePermission.create({
      data: { tenantId, tenantRoleId: role.id, permissionId: permission.id },
    });
  }
  await db.tenantMembershipRole.create({
    data: { tenantId, membershipId: membership.id, tenantRoleId: role.id },
  });
}

async function makeTenant(key: string, status: TenantStatus): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: key,
      slug: `${key}-${randomUUID()}`,
      contactEmail: `${key}-${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status,
    },
  });
  await db.tenantBranding.create({
    data: { tenantId: tenant.id, primaryColor: '#2563EB', secondaryColor: '#0F172A' },
  });
  tenants[key] = tenant.id;
  return tenant.id;
}

async function setTickets(tenantId: string, enabled: boolean): Promise<void> {
  await db.tenantCapability.create({
    data: {
      tenantId,
      capability: 'tickets',
      enabled,
      ...(enabled ? { enabledAt: new Date(), enabledBy: actors.ownerA.id } : {}),
    },
  });
}

async function makeTicket(
  tenantId: string,
  assignedUserId: string | null,
): Promise<{ ticketId: string; conversationId: string }> {
  const citizen = await db.citizen.create({
    data: {
      phone: `+5255${randomUUID().replace(/\D/g, '').slice(0, 10)}`,
      name: 'Ciudadano',
      tenantId,
    },
  });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, tenantId },
  });
  const ticket = await db.ticket.create({
    data: {
      tenantId,
      conversationId: conversation.id,
      citizenId: citizen.id,
      folio: `F-${randomUUID().slice(0, 12)}`,
      status: 'OPEN',
      assignedUserId,
    },
  });
  return { ticketId: ticket.id, conversationId: conversation.id };
}

interface NotificationFixture {
  id: string;
  tenantId: string;
  recipientUserId: string | null;
  ticketId: string;
  type: string;
  readAt?: Date | null;
}

async function makeNotification(input: {
  tenantId: string;
  recipientUserId: string | null;
  ticketId: string;
  type?: string;
  readAt?: Date | null;
}): Promise<NotificationFixture> {
  const row = await db.notification.create({
    data: {
      eventId: randomUUID(),
      tenantId: input.tenantId,
      recipientUserId: input.recipientUserId,
      ticketId: input.ticketId,
      type: input.type ?? 'ticket.assigned',
      occurredAt: new Date(),
      ...(input.readAt ? { readAt: input.readAt } : {}),
    },
  });
  return {
    id: row.id,
    tenantId: input.tenantId,
    recipientUserId: row.recipientUserId,
    ticketId: input.ticketId,
    type: row.type,
    readAt: row.readAt,
  };
}

function get(path: string, actor: Actor | undefined, tenantId?: string) {
  const call = request(app).get(path);
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function post(path: string, actor: Actor | undefined, tenantId?: string) {
  const call = request(app).post(path).send({});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

let ticketA1: { ticketId: string; conversationId: string };
let ticketA2: { ticketId: string; conversationId: string };
let ticketB: { ticketId: string; conversationId: string };
let nA1: NotificationFixture;
let nA2Reassigned: NotificationFixture;
let nA3Manager: NotificationFixture;
let nB1: NotificationFixture;
let nUnaddressed: NotificationFixture;

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  capabilities = new TenantCapabilityService(db as unknown as PrismaService);
  const contexts = new TenantContextService(
    db as unknown as PrismaService,
    { publicUrl: (key: string) => `https://assets.example.test/${key}` },
    capabilities,
  );
  app = createTestApp((_app, router) => {
    router.use(
      '/api/v1/tenant/notifications',
      createTenantNotificationsRouter({
        contexts,
        prisma: db as unknown as PrismaService,
        capabilities,
      }),
    );
  });

  await makeTenant('A', TenantStatus.active);
  await makeTenant('B', TenantStatus.active);
  await makeTenant('C', TenantStatus.suspended);
  await makeTenant('D', TenantStatus.active);

  await makeUser('ownerA');
  await db.$transaction((tx) => ensureTenantOwnerAccess(tx, tenants.A, actors.ownerA.id));
  await makeUser('assigneeA');
  await grant(tenants.A, actors.assigneeA.id, [READ]);
  await makeUser('managerA');
  await grant(tenants.A, actors.managerA.id, [MANAGE]);
  await makeUser('messengerA');
  await grant(tenants.A, actors.messengerA.id, ['tenant.messaging.read']);
  await makeUser('suspendedA');
  await grant(tenants.A, actors.suspendedA.id, [READ], TenantMembershipStatus.suspended);
  await makeUser('dual');
  await grant(tenants.A, actors.dual.id, [READ]);
  await grant(tenants.B, actors.dual.id, [READ]);
  await makeUser('readerB');
  await grant(tenants.B, actors.readerB.id, [READ]);
  await makeUser('memberC');
  await grant(tenants.C, actors.memberC.id, [READ]);
  await makeUser('memberD');
  await grant(tenants.D, actors.memberD.id, [READ]);
  await makeUser('globalAdmin', ['SUPER_ADMIN']);

  for (const tenant of ['A', 'B', 'C', 'D']) await setTickets(tenants[tenant], tenant !== 'D');

  ticketA1 = await makeTicket(tenants.A, actors.assigneeA.id);
  ticketA2 = await makeTicket(tenants.A, actors.managerA.id);
  ticketB = await makeTicket(tenants.B, actors.readerB.id);

  nA1 = await makeNotification({
    tenantId: tenants.A,
    recipientUserId: actors.assigneeA.id,
    ticketId: ticketA1.ticketId,
  });
  nA2Reassigned = await makeNotification({
    tenantId: tenants.A,
    recipientUserId: actors.assigneeA.id,
    ticketId: ticketA2.ticketId,
    type: 'ticket.closed',
  });
  nA3Manager = await makeNotification({
    tenantId: tenants.A,
    recipientUserId: actors.managerA.id,
    ticketId: ticketA2.ticketId,
  });
  nB1 = await makeNotification({
    tenantId: tenants.B,
    recipientUserId: actors.readerB.id,
    ticketId: ticketB.ticketId,
  });
  nUnaddressed = await makeNotification({
    tenantId: tenants.A,
    recipientUserId: null,
    ticketId: ticketA1.ticketId,
    type: 'ticket.created',
  });
});

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('tenant notification feed', () => {
  it('lists only the recipient own notifications in the selected tenant', async () => {
    const response = await get(BASE, actors.assigneeA, tenants.A);
    expect(response.status).toBe(200);
    const ids = (response.body.data as NotificationFixture[]).map((row) => row.id);
    expect(ids).toContain(nA1.id);
    // Reassigned ticket: the old recipient no longer sees it.
    expect(ids).not.toContain(nA2Reassigned.id);
    // Another recipient, another tenant and an unaddressed row are excluded.
    expect(ids).not.toContain(nA3Manager.id);
    expect(ids).not.toContain(nB1.id);
    expect(ids).not.toContain(nUnaddressed.id);
  });

  it('keeps a dual user inside the selected workspace', async () => {
    const feedA = await get(BASE, actors.dual, tenants.A);
    const feedB = await get(BASE, actors.dual, tenants.B);
    expect(feedA.status).toBe(200);
    expect(feedB.status).toBe(200);
    const idsA = (feedA.body.data as NotificationFixture[]).map((row) => row.id);
    const idsB = (feedB.body.data as NotificationFixture[]).map((row) => row.id);
    // dual is not a recipient of any fixture, but must never mix tenants.
    expect(idsA).not.toContain(nB1.id);
    expect(idsB).not.toContain(nA1.id);
    expect(idsB).not.toContain(nA3Manager.id);
  });

  it('counts unread notifications per recipient and tenant', async () => {
    const assignee = await get(`${BASE}/unread-count`, actors.assigneeA, tenants.A);
    const manager = await get(`${BASE}/unread-count`, actors.managerA, tenants.A);
    expect(assignee.body.data.unread).toBe(1);
    expect(manager.body.data.unread).toBe(1);

    await db.notification.update({ where: { id: nA1.id }, data: { readAt: new Date() } });
    const after = await get(`${BASE}/unread-count`, actors.assigneeA, tenants.A);
    expect(after.body.data.unread).toBe(0);
  });

  it('marks only an owned notification as read', async () => {
    const foreign = await post(`${BASE}/${nA3Manager.id}/read`, actors.assigneeA, tenants.A);
    expect(foreign.status).toBe(404);
    expect(foreign.body.code).toBe('NOTIFICATION_NOT_FOUND');
    const untouched = await db.notification.findUniqueOrThrow({ where: { id: nA3Manager.id } });
    expect(untouched.readAt).toBeNull();

    const own = await post(`${BASE}/${nA3Manager.id}/read`, actors.managerA, tenants.A);
    expect(own.status).toBe(200);
    const read = await db.notification.findUniqueOrThrow({ where: { id: nA3Manager.id } });
    expect(read.readAt).not.toBeNull();
  });

  it('mark-all-read never crosses recipient or tenant', async () => {
    await makeNotification({
      tenantId: tenants.A,
      recipientUserId: actors.assigneeA.id,
      ticketId: ticketA1.ticketId,
    });
    const response = await post(`${BASE}/read-all`, actors.assigneeA, tenants.A);
    expect(response.status).toBe(200);
    const managerRows = await db.notification.count({
      where: { recipientUserId: actors.managerA.id, readAt: null },
    });
    const tenantBRows = await db.notification.count({
      where: { tenantId: tenants.B, readAt: null },
    });
    expect(managerRows).toBe(0); // the previous test read the only manager row
    expect(tenantBRows).toBe(1);
  });

  it('rejects a foreign notification UUID with an opaque 404', async () => {
    const response = await post(`${BASE}/${nB1.id}/read`, actors.assigneeA, tenants.A);
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('NOTIFICATION_NOT_FOUND');
  });

  it('denies members without a ticket permission', async () => {
    expect((await get(BASE, actors.messengerA, tenants.A)).status).toBe(403);
  });

  it('Owner policy grants the notification feed', async () => {
    expect((await get(BASE, actors.ownerA, tenants.A)).status).toBe(200);
  });

  it('denies suspended membership, suspended tenant and disabled capability', async () => {
    expect((await get(BASE, actors.suspendedA, tenants.A)).status).toBe(403);
    expect((await get(BASE, actors.memberC, tenants.C)).status).toBe(403);
    expect((await get(BASE, actors.memberD, tenants.D)).status).toBe(403);
  });

  it('does not let a global admin read a tenant feed without membership', async () => {
    const response = await get(BASE, actors.globalAdmin, tenants.A);
    expect(response.status).toBe(403);
  });

  it('requires authentication and an explicit tenant context', async () => {
    expect((await get(BASE, undefined, tenants.A)).status).toBe(401);
    expect((await get(BASE, actors.assigneeA)).status).toBe(400);
  });

  it('refuses a recipient that is not an active member of the tenant', async () => {
    await expect(
      db.notification.create({
        data: {
          eventId: randomUUID(),
          tenantId: tenants.A,
          recipientUserId: actors.readerB.id,
          ticketId: ticketA1.ticketId,
          type: 'ticket.assigned',
          occurredAt: new Date(),
        },
      }),
    ).rejects.toThrow();
  });
});
