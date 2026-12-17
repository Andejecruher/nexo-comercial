import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { TicketsController } from '../../controllers/tickets.controller';
import { InboundIngestionService } from '../../services/ingress/inbound-ingestion.service';
import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
import { createTicketsRouter } from '../../routes/tickets.routes';
import { createTenantTicketsRouter } from '../../routes/tenant-tickets.routes';
import { createTenantMessagingRouter } from '../../routes/tenant-messaging.routes';
import { MessageRepository } from '../../repositories/message.repository';
import { historicalPlatformMessagingScope } from '../../repositories/messaging-scope';
import { TicketRepository } from '../../repositories/ticket.repository';
import { historicalPlatformTicketScope } from '../../repositories/ticket-scope';
import { ensureTenantOwnerAccess } from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import { TENANT_CAPABILITY } from '../../services/tenants/tenant-capability.catalog';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { TicketService } from '../../services/tickets/ticket.service';
import { clearTotalCache } from '../../services/tickets/ticket-total-cache';
import { signAccessToken } from '../../utils/token.util';
import type { ParsedWebhookMessage } from '../../utils/wa-message-parser';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.5D — tenant ticket HTTP authorization and isolation matrix.
 *
 * Runs against a real, freshly migrated PostgreSQL database with the real
 * middleware chain (JWT → TenantContext → tickets capability → ticket RBAC →
 * controller → TicketService → TicketRepository) and the real legacy ticket
 * router (historical containment).
 */
const admin = new PrismaClient();
const database = `nexo_ticket_http_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/tickets';
const LEGACY = '/api/v1/tickets';
const READ = 'tenant.tickets.read';
const MANAGE = 'tenant.tickets.manage';
const SAME_FOLIO = '20260101000000_AAAA_BBBB';

let db: PrismaClient;
let app: Application;
let capabilities: TenantCapabilityService;
let attachmentAId: string;
const mediaStorage = {
  getSignedUrl: jest.fn(async (key: string, filename: string, mimeType: string) => ({
    url: `https://signed.example.test/${encodeURIComponent(key)}?name=${filename}&type=${mimeType}`,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })),
};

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

async function setTickets(tenantId: string, enabled: boolean, actor: string): Promise<void> {
  await db.tenantCapability.create({
    data: {
      tenantId,
      capability: 'tickets',
      enabled,
      ...(enabled ? { enabledAt: new Date(), enabledBy: actor } : {}),
    },
  });
}

function get(path: string, actor: Actor | undefined, tenantId?: string) {
  const call = request(app).get(path);
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function post(path: string, actor: Actor | undefined, tenantId: string | undefined, body?: object) {
  const call = request(app).post(path).send(body ?? {});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function patch(path: string, actor: Actor | undefined, tenantId: string | undefined, body?: object) {
  const call = request(app).patch(path).send(body ?? {});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function remove(path: string, actor: Actor, tenantId: string) {
  return request(app).delete(path).set('Authorization', actor.token).set('X-Tenant-ID', tenantId);
}

interface Fixture {
  citizenId: string;
  conversationId: string;
  ticketId: string;
}

async function makeConversation(
  tenantId: string | null,
  label: string,
  folio = `F-${randomUUID().slice(0, 8)}`,
): Promise<Fixture> {
  const citizen = await db.citizen.create({
    data: { phone: `+5255${randomUUID().replace(/\D/g, '').slice(0, 10)}`, name: label, tenantId },
  });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, tenantId },
  });
  const ticket = await db.ticket.create({
    data: {
      tenantId,
      conversationId: conversation.id,
      citizenId: citizen.id,
      folio,
      status: 'OPEN',
    },
  });
  await db.conversation.update({
    where: { id: conversation.id },
    data: { activeTicketId: ticket.id },
  });
  return { citizenId: citizen.id, conversationId: conversation.id, ticketId: ticket.id };
}

async function makeFreshConversation(tenantId: string | null, label: string): Promise<Fixture> {
  const citizen = await db.citizen.create({
    data: { phone: `+5255${randomUUID().replace(/\D/g, '').slice(0, 10)}`, name: label, tenantId },
  });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, tenantId },
  });
  return { citizenId: citizen.id, conversationId: conversation.id, ticketId: '' };
}

let fixtureA: Fixture;
let fixtureB: Fixture;
let freshA: Fixture;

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
      '/api/v1/tenant/tickets',
      createTenantTicketsRouter({
        contexts,
        prisma: db as unknown as PrismaService,
        capabilities,
        mediaStorage,
      }),
    );
    router.use(
      '/api/v1/tenant/messaging',
      createTenantMessagingRouter({
        contexts,
        prisma: db as unknown as PrismaService,
        capabilities,
      }),
    );
    const legacyScope = historicalPlatformTicketScope('test.legacy-tickets', 'write');
    const legacyService = new TicketService(
      new TicketRepository(db as never, legacyScope),
      legacyScope,
    );
    const legacyMessages = new MessageRepository(
      db as never,
      historicalPlatformMessagingScope('test.legacy-tickets', 'write'),
    );
    router.use(
      '/api/v1/tickets',
      createTicketsRouter(
        new TicketsController(legacyService, legacyMessages),
        db as unknown as PrismaService,
      ),
    );
  });

  await makeTenant('A', TenantStatus.active);
  await makeTenant('B', TenantStatus.active);
  await makeTenant('C', TenantStatus.suspended);
  await makeTenant('D', TenantStatus.active);
  await makeTenant('E', TenantStatus.active);

  await makeUser('ownerA');
  await db.$transaction((tx) => ensureTenantOwnerAccess(tx, tenants.A, actors.ownerA.id));
  await setTickets(tenants.A, true, actors.ownerA.id);
  await setTickets(tenants.B, true, actors.ownerA.id);
  await setTickets(tenants.C, true, actors.ownerA.id);
  await setTickets(tenants.E, false, actors.ownerA.id);
  // D has no capability row: absence means disabled.

  await makeUser('readerA');
  await grant(tenants.A, actors.readerA.id, [READ]);
  await makeUser('managerA');
  await grant(tenants.A, actors.managerA.id, [MANAGE]);
  await makeUser('managerA2');
  await grant(tenants.A, actors.managerA2.id, [MANAGE]);
  await makeUser('messengerA');
  await grant(tenants.A, actors.messengerA.id, ['tenant.messaging.read']);
  await makeUser('ticketMediaA');
  await grant(tenants.A, actors.ticketMediaA.id, [READ, 'tenant.messaging.read']);
  await makeUser('disabledA');
  await grant(tenants.A, actors.disabledA.id, [MANAGE]);
  await db.user.update({ where: { id: actors.disabledA.id }, data: { isActive: false } });
  await makeUser('revocableA');
  await grant(tenants.A, actors.revocableA.id, [MANAGE]);
  await capabilities.setEnabled({
    tenantId: tenants.A,
    capability: TENANT_CAPABILITY.messagingRead,
    enabled: true,
    actorUserId: actors.ownerA.id,
  });
  await makeUser('readerB');
  await grant(tenants.B, actors.readerB.id, [READ]);
  await makeUser('dual');
  await grant(tenants.A, actors.dual.id, [READ, MANAGE]);
  await grant(tenants.B, actors.dual.id, [READ]);
  await makeUser('outsider');
  await makeUser('suspendedA');
  await grant(tenants.A, actors.suspendedA.id, [READ, MANAGE], TenantMembershipStatus.suspended);
  await makeUser('readerC');
  await grant(tenants.C, actors.readerC.id, [READ, MANAGE]);
  await makeUser('readerD');
  await grant(tenants.D, actors.readerD.id, [READ, MANAGE]);
  await makeUser('readerE');
  await grant(tenants.E, actors.readerE.id, [READ, MANAGE]);
  await makeUser('workspaceOnlyA');
  await grant(tenants.A, actors.workspaceOnlyA.id, []);
  await makeUser('platformAdmin', ['SUPER_ADMIN']);
  await makeUser('legacyAdmin', ['OPERADOR_CHAT']);

  const legacyPermission = await db.permission.upsert({
    where: { slug: 'tickets.view' },
    update: {},
    create: { name: 'View tickets', slug: 'tickets.view', module: 'tickets', isActive: true, isSystem: true },
  });
  const legacyRole = await db.role.create({
    data: { name: `legacy-${randomUUID().slice(0, 8)}`, slug: `legacy-${randomUUID()}` },
  });
  await db.rolePermission.create({
    data: { roleId: legacyRole.id, permissionId: legacyPermission.id },
  });
  await db.userRole.create({
    data: { userId: actors.legacyAdmin.id, roleId: legacyRole.id },
  });

  fixtureA = await makeConversation(tenants.A, 'Ticket A', SAME_FOLIO);
  fixtureB = await makeConversation(tenants.B, 'Ticket B', SAME_FOLIO);
  freshA = await makeFreshConversation(tenants.A, 'Fresh A');

  await db.department.create({
    data: { slug: 'dept-a', name: 'Dept A', keywords: [], tenantId: tenants.A },
  });
  await db.department.create({
    data: { slug: 'dept-b', name: 'Dept B', keywords: [], tenantId: tenants.B },
  });
  await db.department.create({
    data: { slug: 'dept-a-ops', name: 'Dept A Ops', keywords: [], tenantId: tenants.A },
  });
  await db.department.create({
    data: {
      slug: 'dept-a-inactive',
      name: 'Dept A Inactive',
      keywords: [],
      tenantId: tenants.A,
      isActive: false,
    },
  });
  const todayUtc = new Date().getUTCDay();
  const closedDays: Record<string, Array<{ open: string; close: string }>> = {};
  for (let day = 0; day < 7; day += 1) {
    if (day !== todayUtc) closedDays[String(day)] = [{ open: '00:00', close: '23:59' }];
  }
  await db.department.create({
    data: {
      slug: 'dept-a-closed',
      name: 'Dept A Closed',
      keywords: [],
      tenantId: tenants.A,
      serviceSchedule: { alwaysOpen: false, timezone: 'UTC', days: closedDays },
    },
  });
  // Structured schedule is authoritative: a closure exception must block
  // assignment even though the weekly rows are open all day.
  const exceptionDepartment = await db.department.create({
    data: {
      slug: 'dept-a-exception',
      name: 'Dept A Exception',
      keywords: [],
      tenantId: tenants.A,
    },
  });
  const allDays = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'] as const;
  for (const dayOfWeek of allDays) {
    const schedule = await db.departmentSchedule.create({
      data: { tenantId: tenants.A, departmentId: exceptionDepartment.id, dayOfWeek, isOpen: true },
    });
    await db.departmentScheduleInterval.create({
      data: {
        tenantId: tenants.A,
        scheduleId: schedule.id,
        startTime: '00:00',
        endTime: '23:59',
      },
    });
  }
  const today = new Date();
  const todayOnly = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()),
  );
  await db.departmentScheduleException.create({
    data: {
      tenantId: tenants.A,
      departmentId: exceptionDepartment.id,
      type: 'FULLY_CLOSED',
      recurrenceType: 'NONE',
      startDate: todayOnly,
      endDate: todayOnly,
    },
  });

  const messageA = await db.message.create({
    data: {
      tenantId: tenants.A,
      conversationId: fixtureA.conversationId,
      ticketId: fixtureA.ticketId,
      body: 'message A',
      direction: 'inbound',
      messageType: 'text',
    },
  });
  const attachmentA = await db.attachment.create({
    data: {
      tenantId: tenants.A,
      messageId: messageA.id,
      storageKey: `tenants/${tenants.A}/conversations/${fixtureA.conversationId}/evidence.png`,
      mimeType: 'image/png',
      originalFilename: 'evidence.png',
      fileSizeBytes: 10n,
      processingState: 'stored',
    },
  });
  attachmentAId = attachmentA.id;
  await db.message.create({
    data: {
      tenantId: tenants.B,
      conversationId: fixtureB.conversationId,
      ticketId: fixtureB.ticketId,
      body: 'message B',
      direction: 'inbound',
      messageType: 'text',
    },
  });

  const historical = await makeConversation(null, 'Historical');
  // Keep a reference so the historical row is not considered unused.
  expect(historical.ticketId).toBeTruthy();
}, 120_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('authentication and workspace context', () => {
  it('01. missing JWT is rejected', async () => {
    expect((await get(BASE, undefined, tenants.A)).status).toBe(401);
  });

  it('02. missing or invalid X-Tenant-ID is rejected', async () => {
    expect((await get(BASE, actors.readerA)).status).toBe(400);
    const invalid = await request(app)
      .get(BASE)
      .set('Authorization', actors.readerA.token)
      .set('X-Tenant-ID', 'not-a-uuid');
    expect(invalid.status).toBe(400);
  });

  it('03. user without membership is rejected', async () => {
    expect((await get(BASE, actors.outsider, tenants.A)).status).toBe(403);
  });

  it('04. suspended membership is rejected', async () => {
    expect((await get(BASE, actors.suspendedA, tenants.A)).status).toBe(403);
  });

  it('05. suspended tenant is rejected', async () => {
    expect((await get(BASE, actors.readerC, tenants.C)).status).toBe(403);
  });

  it('06. dual user is limited to the selected context', async () => {
    const a = await get(BASE, actors.dual, tenants.A);
    const b = await get(BASE, actors.dual, tenants.B);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.data.map((t: { id: string }) => t.id)).not.toContain(fixtureB.ticketId);
    expect(b.body.data.map((t: { id: string }) => t.id)).not.toContain(fixtureA.ticketId);
  });

  it('07. global administrator without tenant membership is rejected', async () => {
    expect((await get(BASE, actors.platformAdmin, tenants.A)).status).toBe(403);
  });
});

describe('capability and RBAC', () => {
  it('08. absent capability denies even with permissions', async () => {
    expect((await get(BASE, actors.readerD, tenants.D)).status).toBe(403);
  });

  it('09. explicitly disabled capability denies even with permissions', async () => {
    const response = await get(BASE, actors.readerE, tenants.E);
    expect(response.status).toBe(403);
    expect((response.body as { code?: string }).code).toBe('TENANT_CAPABILITY_DISABLED');
  });

  it('10. Owner policy grants ticket read', async () => {
    expect((await get(BASE, actors.ownerA, tenants.A)).status).toBe(200);
  });

  it('11. tenant.workspace.read alone does not grant ticket access', async () => {
    expect((await get(BASE, actors.workspaceOnlyA, tenants.A)).status).toBe(403);
  });

  it('12. read permission allows reads', async () => {
    expect((await get(BASE, actors.readerA, tenants.A)).status).toBe(200);
    expect((await get(`${BASE}/${fixtureA.ticketId}`, actors.readerA, tenants.A)).status).toBe(200);
    expect(
      (await get(`${BASE}/${fixtureA.ticketId}/messages`, actors.readerA, tenants.A)).status,
    ).toBe(200);
  });

  it('13. read permission never allows mutations', async () => {
    expect((await post(BASE, actors.readerA, tenants.A, {})).status).toBe(403);
    expect(
      (await patch(`${BASE}/${fixtureA.ticketId}/status`, actors.readerA, tenants.A, {
        status: 'IN_PROGRESS',
      })).status,
    ).toBe(403);
    expect(
      (await post(`${BASE}/${fixtureA.ticketId}/close`, actors.readerA, tenants.A, {})).status,
    ).toBe(403);
  });

  it('14. capability enabled does not replace permission', async () => {
    expect((await get(BASE, actors.workspaceOnlyA, tenants.A)).status).toBe(403);
  });

  it('15. permission does not replace capability', async () => {
    expect((await get(BASE, actors.readerD, tenants.D)).status).toBe(403);
  });
});

describe('tenant reads', () => {
  it('16-17. each tenant lists only its own tickets', async () => {
    const a = await get(`${BASE}?limit=50`, actors.readerA, tenants.A);
    const b = await get(`${BASE}?limit=50`, actors.readerB, tenants.B);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const aIds = a.body.data.map((t: { id: string }) => t.id);
    const bIds = b.body.data.map((t: { id: string }) => t.id);
    expect(aIds).toContain(fixtureA.ticketId);
    expect(aIds).not.toContain(fixtureB.ticketId);
    expect(bIds).toContain(fixtureB.ticketId);
    expect(bIds).not.toContain(fixtureA.ticketId);
  });

  it('18. foreign UUID returns an opaque 404', async () => {
    const response = await get(`${BASE}/${fixtureB.ticketId}`, actors.readerA, tenants.A);
    expect(response.status).toBe(404);
    expect((response.body as { ticket?: unknown }).ticket).toBeUndefined();
  });

  it('19. repeated folios do not cross tenants', async () => {
    const a = await get(`${BASE}?search=${SAME_FOLIO}&limit=50`, actors.readerA, tenants.A);
    const b = await get(`${BASE}?search=${SAME_FOLIO}&limit=50`, actors.readerB, tenants.B);
    expect(a.body.data.every((t: { id: string }) => t.id !== fixtureB.ticketId)).toBe(true);
    expect(b.body.data.every((t: { id: string }) => t.id !== fixtureA.ticketId)).toBe(true);
    expect(a.body.data.length).toBeGreaterThan(0);
    expect(b.body.data.length).toBeGreaterThan(0);
  });

  it('20. search is tenant-scoped', async () => {
    const result = await get(`${BASE}?search=Ticket A&limit=50`, actors.readerB, tenants.B);
    expect(result.status).toBe(200);
    expect(result.body.data).toHaveLength(0);
  });

  it('21. pagination is tenant-scoped', async () => {
    const page = await get(`${BASE}?limit=1`, actors.readerA, tenants.A);
    expect(page.status).toBe(200);
    expect(page.body.data).toHaveLength(1);
    expect(page.body.pagination.totalItems).toBeGreaterThanOrEqual(1);
  });

  it('22. counts are tenant-scoped', async () => {
    await makeConversation(tenants.A, 'Count extra');
    clearTotalCache();
    const a = await get(BASE, actors.readerA, tenants.A);
    const b = await get(BASE, actors.readerB, tenants.B);
    const aAgain = await get(BASE, actors.readerA, tenants.A);
    const dbA = await db.ticket.count({ where: { tenantId: tenants.A } });
    const dbB = await db.ticket.count({ where: { tenantId: tenants.B } });
    expect(a.body.pagination.totalItems).toBe(dbA);
    expect(b.body.pagination.totalItems).toBe(dbB);
    expect(aAgain.body.pagination.totalItems).toBe(dbA);
    expect(dbA).not.toBe(dbB);
  });

  it('23. filters cannot widen the scope', async () => {
    const result = await get(
      `${BASE}?citizenId=${fixtureB.citizenId}&limit=50`,
      actors.readerA,
      tenants.A,
    );
    expect(result.status).toBe(200);
    expect(result.body.data).toHaveLength(0);
    const tenantOverride = await get(
      `${BASE}?tenantId=${tenants.B}&limit=50`,
      actors.readerA,
      tenants.A,
    );
    expect(tenantOverride.status).toBe(200);
    expect(tenantOverride.body.data.every((t: { id: string }) => t.id !== fixtureB.ticketId)).toBe(
      true,
    );
  });

  it('24. ticket messages respect ownership', async () => {
    const own = await get(`${BASE}/${fixtureA.ticketId}/messages`, actors.readerA, tenants.A);
    expect(own.status).toBe(200);
    expect(own.body.items.map((m: { body: string }) => m.body)).toEqual(['message A']);
    expect(
      (await get(`${BASE}/${fixtureB.ticketId}/messages`, actors.readerA, tenants.A)).status,
    ).toBe(404);
  });

  it('25. nested relations never expose a foreign resource', async () => {
    const detail = await get(`${BASE}/${fixtureA.ticketId}`, actors.readerA, tenants.A);
    expect(detail.status).toBe(200);
    expect(detail.body.ticket.conversation.id).toBe(fixtureA.conversationId);
    expect(detail.body.ticket.conversation.citizen.id).toBe(fixtureA.citizenId);
    const serialized = JSON.stringify(detail.body);
    expect(serialized).not.toContain('tenantId');
    expect(serialized).not.toContain('storageKey');
    expect(serialized).not.toContain(fixtureB.ticketId);
  });

  it('25b. malformed request input is rejected', async () => {
    expect((await get(`${BASE}/not-a-uuid`, actors.readerA, tenants.A)).status).toBe(400);
    expect((await get(`${BASE}?limit=999`, actors.readerA, tenants.A)).status).toBe(400);
    expect(
      (await patch(`${BASE}/${fixtureA.ticketId}/status`, actors.managerA, tenants.A, {
        status: 'NOT_A_STATUS',
      })).status,
    ).toBe(400);
    expect(
      (await post(BASE, actors.managerA, tenants.A, { conversationId: freshA.conversationId }))
        .status,
    ).toBe(400);
  });
});

describe('tenant mutations', () => {
  it('26. authorized creation stays inside the tenant and ignores body tenantId', async () => {
    const response = await post(BASE, actors.managerA, tenants.A, {
      conversationId: freshA.conversationId,
      citizenId: freshA.citizenId,
      tenantId: tenants.B,
      priority: 'HIGH',
    });
    expect(response.status).toBe(201);
    const row = await db.ticket.findUniqueOrThrow({ where: { id: response.body.ticket.id } });
    expect(row.tenantId).toBe(tenants.A);
    const conversation = await db.conversation.findUniqueOrThrow({
      where: { id: freshA.conversationId },
    });
    expect(conversation.activeTicketId).toBe(row.id);
  });

  it('27. creation with a foreign citizen is rejected', async () => {
    const fresh = await makeFreshConversation(tenants.A, 'Foreign citizen');
    const response = await post(BASE, actors.managerA, tenants.A, {
      conversationId: fresh.conversationId,
      citizenId: fixtureB.citizenId,
    });
    expect(response.status).toBe(404);
    expect(await db.ticket.count({ where: { conversationId: fresh.conversationId } })).toBe(0);
  });

  it('28. creation with a foreign conversation is rejected', async () => {
    const response = await post(BASE, actors.managerA, tenants.A, {
      conversationId: fixtureB.conversationId,
      citizenId: fixtureB.citizenId,
    });
    expect(response.status).toBe(404);
    expect(await db.ticket.count({ where: { conversationId: fixtureB.conversationId } })).toBe(1);
  });

  it('29. foreign department is rejected', async () => {
    const fresh = await makeFreshConversation(tenants.A, 'Foreign department');
    const response = await post(BASE, actors.managerA, tenants.A, {
      conversationId: fresh.conversationId,
      citizenId: fresh.citizenId,
      departmentSlug: 'dept-b',
    });
    expect(response.status).toBe(404);
    expect(await db.ticket.count({ where: { conversationId: fresh.conversationId } })).toBe(0);
  });

  it('30. tenantId manipulation never widens authorization', async () => {
    const fresh = await makeFreshConversation(tenants.A, 'Body override');
    const response = await post(BASE, actors.managerA, tenants.A, {
      conversationId: fresh.conversationId,
      citizenId: fresh.citizenId,
      tenantId: tenants.B,
      assignedUserId: actors.managerA.id,
    });
    expect(response.status).toBe(201);
    const row = await db.ticket.findUniqueOrThrow({ where: { id: response.body.ticket.id } });
    expect(row.tenantId).toBe(tenants.A);
    expect(row.assignedUserId).toBeNull();
  });

  it('31. updating a foreign ticket is rejected without a write', async () => {
    const before = await db.ticket.findUniqueOrThrow({ where: { id: fixtureB.ticketId } });
    const response = await patch(`${BASE}/${fixtureB.ticketId}/status`, actors.managerA, tenants.A, {
      status: 'IN_PROGRESS',
    });
    expect(response.status).toBe(404);
    const after = await db.ticket.findUniqueOrThrow({ where: { id: fixtureB.ticketId } });
    expect(after.status).toBe(before.status);
  });

  it('32. closing a foreign ticket is rejected without a write', async () => {
    const response = await post(`${BASE}/${fixtureB.ticketId}/close`, actors.managerA, tenants.A, {
      reason: 'hijack',
    });
    expect(response.status).toBe(404);
    expect(
      (await db.ticket.findUniqueOrThrow({ where: { id: fixtureB.ticketId } })).status,
    ).toBe('OPEN');
  });

  it('33. a valid transition keeps conversation consistency', async () => {
    const fresh = await makeConversation(tenants.A, 'Transition');
    const response = await patch(`${BASE}/${fresh.ticketId}/status`, actors.managerA, tenants.A, {
      status: 'IN_PROGRESS',
    });
    expect(response.status).toBe(200);
    expect(response.body.ticket.status).toBe('IN_PROGRESS');
    const closed = await post(`${BASE}/${fresh.ticketId}/close`, actors.managerA, tenants.A, {
      reason: 'done',
    });
    expect(closed.status).toBe(200);
    expect(closed.body.ticket.status).toBe('CLOSED');
    expect(
      (await db.conversation.findUniqueOrThrow({ where: { id: fresh.conversationId } }))
        .activeTicketId,
    ).toBeNull();
  });

  it('34. an invalid transition is rejected with a conflict', async () => {
    const fresh = await makeConversation(tenants.A, 'Invalid transition');
    const response = await patch(`${BASE}/${fresh.ticketId}/status`, actors.managerA, tenants.A, {
      status: 'CLOSED',
    });
    expect(response.status).toBe(409);
    expect(
      (await db.ticket.findUniqueOrThrow({ where: { id: fresh.ticketId } })).status,
    ).toBe('OPEN');
  });

  it('35. blocked operations perform no write', async () => {
    const before = await db.ticket.findUniqueOrThrow({ where: { id: fixtureA.ticketId } });
    for (const [path, method] of [
      [`${BASE}/${fixtureA.ticketId}/reopen`, 'post'],
      [`${BASE}/${fixtureA.ticketId}`, 'delete'],
    ] as const) {
      const call =
        method === 'post'
          ? post(path, actors.managerA, tenants.A, {})
          : remove(path, actors.managerA, tenants.A);
      const response = await call;
      expect(response.status).toBe(409);
      expect((response.body as { code?: string }).code).toBe('TICKET_OPERATION_BLOCKED');
    }
    const after = await db.ticket.findUniqueOrThrow({ where: { id: fixtureA.ticketId } });
    expect(after).toMatchObject({
      status: before.status,
      assignedUserId: before.assignedUserId,
      departmentSlug: before.departmentSlug,
    });
  });

  // ── Phase 2.5E: assignment, transfer and membership lifecycle ─────────────

  it('41. assigns an eligible member and aligns the conversation department', async () => {
    const fresh = await makeConversation(tenants.A, 'Assign');
    const response = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.managerA2.id,
      departmentSlug: 'dept-a',
    });
    expect(response.status).toBe(200);
    expect(response.body.ticket.assignedUserId).toBe(actors.managerA2.id);
    expect(response.body.ticket.departmentSlug).toBe('dept-a');
    expect(response.body.ticket.assigneeEligibility).toEqual({ eligible: true, reason: null });
    expect(
      (await db.conversation.findUniqueOrThrow({ where: { id: fresh.conversationId } }))
        .assignedDept,
    ).toBe('dept-a');
  });

  it('42. reassigns and explicitly unassigns', async () => {
    const fresh = await makeConversation(tenants.A, 'Reassign');
    const first = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.managerA2.id,
    });
    expect(first.status).toBe(200);
    const second = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.managerA.id,
    });
    expect(second.status).toBe(200);
    expect(second.body.ticket.assignedUserId).toBe(actors.managerA.id);
    const cleared = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.ticket.assignedUserId).toBeNull();
  });

  it('43. rejects an assignee from another tenant without a write', async () => {
    const fresh = await makeConversation(tenants.A, 'Foreign assignee');
    const response = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.readerB.id,
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('TICKET_ASSIGNEE_NOT_MEMBER');
    expect(
      (await db.ticket.findUniqueOrThrow({ where: { id: fresh.ticketId } })).assignedUserId,
    ).toBeNull();
  });

  it('44. rejects a user without membership', async () => {
    const fresh = await makeConversation(tenants.A, 'No membership');
    const response = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.outsider.id,
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('TICKET_ASSIGNEE_NOT_MEMBER');
  });

  it('45. rejects a suspended membership', async () => {
    const fresh = await makeConversation(tenants.A, 'Suspended assignee');
    const response = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.suspendedA.id,
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('TICKET_ASSIGNEE_MEMBERSHIP_INACTIVE');
  });

  it('46. rejects a disabled user', async () => {
    const fresh = await makeConversation(tenants.A, 'Disabled assignee');
    const response = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.disabledA.id,
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('TICKET_ASSIGNEE_USER_INACTIVE');
  });

  it('47. a dual member stays limited to the authorized tenant', async () => {
    const fresh = await makeConversation(tenants.A, 'Dual assignee');
    const assigned = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.dual.id,
    });
    expect(assigned.status).toBe(200);
    expect(assigned.body.ticket.assignedUserId).toBe(actors.dual.id);

    const before = await db.ticket.findUniqueOrThrow({ where: { id: fixtureB.ticketId } });
    const foreign = await post(`${BASE}/${fixtureB.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.dual.id,
    });
    expect(foreign.status).toBe(404);
    expect(
      (await db.ticket.findUniqueOrThrow({ where: { id: fixtureB.ticketId } })).assignedUserId,
    ).toBe(before.assignedUserId);
  });

  it('48. transfers a ticket to another active department of the same tenant', async () => {
    const fresh = await makeConversation(tenants.A, 'Transfer');
    const response = await post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
      departmentSlug: 'dept-a-ops',
    });
    expect(response.status).toBe(200);
    expect(response.body.ticket.departmentSlug).toBe('dept-a-ops');
    expect(
      (await db.conversation.findUniqueOrThrow({ where: { id: fresh.conversationId } }))
        .assignedDept,
    ).toBe('dept-a-ops');
  });

  it('49. rejects a foreign department transfer without a write', async () => {
    const fresh = await makeConversation(tenants.A, 'Transfer foreign');
    const response = await post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
      departmentSlug: 'dept-b',
    });
    expect(response.status).toBe(404);
    expect(
      (await db.ticket.findUniqueOrThrow({ where: { id: fresh.ticketId } })).departmentSlug,
    ).toBeNull();
  });

  it('50. rejects an inactive department transfer', async () => {
    const fresh = await makeConversation(tenants.A, 'Transfer inactive');
    const response = await post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
      departmentSlug: 'dept-a-inactive',
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('DEPARTMENT_INACTIVE');
  });

  it('51. rejects a transfer outside the department schedule', async () => {
    const fresh = await makeConversation(tenants.A, 'Transfer closed');
    const response = await post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
      departmentSlug: 'dept-a-closed',
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('DEPARTMENT_OUTSIDE_HOURS');
  });

  it('51b. a structured closure exception blocks transfer', async () => {
    const fresh = await makeConversation(tenants.A, 'Transfer exception');
    const response = await post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
      departmentSlug: 'dept-a-exception',
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('DEPARTMENT_OUTSIDE_HOURS');
  });

  it('52. preserves traceability after suspension and requires an explicit reassignment', async () => {
    const fresh = await makeConversation(tenants.A, 'Revoked assignee');
    await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.revocableA.id,
      departmentSlug: 'dept-a',
    });
    await db.tenantMembership.update({
      where: { tenantId_userId: { tenantId: tenants.A, userId: actors.revocableA.id } },
      data: { status: TenantMembershipStatus.suspended },
    });

    // Traceability is preserved: the row still names the suspended member.
    const detail = await get(`${BASE}/${fresh.ticketId}`, actors.managerA, tenants.A);
    expect(detail.status).toBe(200);
    expect(detail.body.ticket.assignedUserId).toBe(actors.revocableA.id);
    expect(detail.body.ticket.assigneeEligibility).toEqual({
      eligible: false,
      reason: 'MEMBERSHIP_INACTIVE',
    });

    // The suspended member cannot operate the ticket any more.
    expect((await get(`${BASE}/${fresh.ticketId}`, actors.revocableA, tenants.A)).status).toBe(403);

    // Transfer is rejected until another eligible assignee is chosen explicitly.
    const blockedTransfer = await post(
      `${BASE}/${fresh.ticketId}/transfer`,
      actors.managerA,
      tenants.A,
      { departmentSlug: 'dept-a-ops' },
    );
    expect(blockedTransfer.status).toBe(409);
    expect(blockedTransfer.body.code).toBe('TICKET_CURRENT_ASSIGNEE_INELIGIBLE');

    const reassigned = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.managerA2.id,
    });
    expect(reassigned.status).toBe(200);
    const transfer = await post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
      departmentSlug: 'dept-a-ops',
    });
    expect(transfer.status).toBe(200);
  });

  it('53. read permission cannot assign or transfer', async () => {
    const fresh = await makeConversation(tenants.A, 'Read only');
    expect(
      (await post(`${BASE}/${fresh.ticketId}/assign`, actors.readerA, tenants.A, {
        userId: actors.managerA.id,
      })).status,
    ).toBe(403);
    expect(
      (await post(`${BASE}/${fresh.ticketId}/transfer`, actors.readerA, tenants.A, {
        departmentSlug: 'dept-a',
      })).status,
    ).toBe(403);
    expect(
      (await db.ticket.findUniqueOrThrow({ where: { id: fresh.ticketId } })).assignedUserId,
    ).toBeNull();
  });

  it('54. a disabled tickets capability blocks assignment', async () => {
    const response = await post(`${BASE}/${fixtureA.ticketId}/assign`, actors.readerE, tenants.E, {
      userId: actors.readerE.id,
    });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('TENANT_CAPABILITY_DISABLED');
  });

  it('55. read-only member without tenant.tickets.manage is rejected', async () => {
    const response = await post(`${BASE}/${fixtureA.ticketId}/assign`, actors.readerA, tenants.A, {
      userId: actors.managerA.id,
    });
    expect(response.status).toBe(403);
  });

  it('56. body tenantId cannot redirect an assignment', async () => {
    const fresh = await makeConversation(tenants.A, 'Assign body override');
    const response = await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.managerA2.id,
      tenantId: tenants.B,
    });
    expect(response.status).toBe(200);
    const row = await db.ticket.findUniqueOrThrow({ where: { id: fresh.ticketId } });
    expect(row.tenantId).toBe(tenants.A);
    expect(row.assignedUserId).toBe(actors.managerA2.id);
  });

  it('57. a foreign ticket UUID is an opaque 404', async () => {
    const before = await db.ticket.findUniqueOrThrow({ where: { id: fixtureB.ticketId } });
    const response = await post(`${BASE}/${fixtureB.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.managerA2.id,
    });
    expect(response.status).toBe(404);
    const after = await db.ticket.findUniqueOrThrow({ where: { id: fixtureB.ticketId } });
    expect(after.assignedUserId).toBe(before.assignedUserId);
    expect(after.departmentSlug).toBe(before.departmentSlug);
  });

  it('58. two concurrent assignments preserve integrity', async () => {
    const fresh = await makeConversation(tenants.A, 'Concurrent assign');
    const [first, second] = await Promise.all([
      post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
        userId: actors.managerA.id,
      }),
      post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
        userId: actors.managerA2.id,
      }),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const row = await db.ticket.findUniqueOrThrow({ where: { id: fresh.ticketId } });
    expect([actors.managerA.id, actors.managerA2.id]).toContain(row.assignedUserId);
  });

  it('59. an assignment racing a close respects the FSM', async () => {
    const fresh = await makeConversation(tenants.A, 'Assign vs close');
    const [assign, close] = await Promise.all([
      post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
        userId: actors.managerA2.id,
      }),
      post(`${BASE}/${fresh.ticketId}/close`, actors.managerA, tenants.A, { reason: 'done' }),
    ]);
    expect(close.status).toBe(200);
    expect([200, 409]).toContain(assign.status);
    const row = await db.ticket.findUniqueOrThrow({ where: { id: fresh.ticketId } });
    expect(row.status).toBe('CLOSED');
    if (assign.status === 409) expect(row.assignedUserId).toBeNull();
  });

  it('60. two concurrent transfers keep ticket and conversation aligned', async () => {
    const fresh = await makeConversation(tenants.A, 'Concurrent transfer');
    const [first, second] = await Promise.all([
      post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
        departmentSlug: 'dept-a',
      }),
      post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
        departmentSlug: 'dept-a-ops',
      }),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const ticket = await db.ticket.findUniqueOrThrow({ where: { id: fresh.ticketId } });
    const conversation = await db.conversation.findUniqueOrThrow({
      where: { id: fresh.conversationId },
    });
    expect(['dept-a', 'dept-a-ops']).toContain(ticket.departmentSlug);
    expect(conversation.assignedDept).toBe(ticket.departmentSlug);
  });

  it('61. a failed ticket update leaves the conversation untouched', async () => {
    const fresh = await makeConversation(tenants.A, 'Transfer closed');
    await post(`${BASE}/${fresh.ticketId}/close`, actors.managerA, tenants.A, { reason: 'done' });
    const conversationBefore = await db.conversation.findUniqueOrThrow({
      where: { id: fresh.conversationId },
    });
    const response = await post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
      departmentSlug: 'dept-a-ops',
    });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('TICKET_CLOSED');
    const conversationAfter = await db.conversation.findUniqueOrThrow({
      where: { id: fresh.conversationId },
    });
    expect(conversationAfter.assignedDept).toBe(conversationBefore.assignedDept);
  });

  it('62. ticket-only permissions do not grant messaging access', async () => {
    expect((await get(`${BASE}/${fixtureA.ticketId}/messages`, actors.readerA, tenants.A)).status).toBe(200);
    expect(
      (await get('/api/v1/tenant/messaging/conversations', actors.readerA, tenants.A)).status,
    ).toBe(403);
    expect(
      (await get('/api/v1/tenant/messaging/conversations', actors.messengerA, tenants.A)).status,
    ).toBe(200);
  });

  it('62a. ticket read alone never signs attachment media', async () => {
    mediaStorage.getSignedUrl.mockClear();
    const response = await get(`${BASE}/${fixtureA.ticketId}/messages`, actors.readerA, tenants.A);
    expect(response.status).toBe(200);
    const attachment = (
      response.body.items as Array<{
        attachmentsViaMessageId: Array<{ id: string; mediaUrl?: string; mediaError?: string; storageKey: string }>;
      }>
    )
      .flatMap((item) => item.attachmentsViaMessageId)
      .find((item) => item.id === attachmentAId);
    expect(attachment).toBeDefined();
    expect(attachment?.mediaUrl).toBeUndefined();
    expect(attachment?.mediaError).toBeUndefined();
    expect(attachment?.storageKey).toBe('');
    expect(mediaStorage.getSignedUrl).not.toHaveBeenCalled();
  });

  it('62b. messaging read without messaging_media still cannot obtain URLs', async () => {
    mediaStorage.getSignedUrl.mockClear();
    const response = await get(
      `${BASE}/${fixtureA.ticketId}/messages`,
      actors.ticketMediaA,
      tenants.A,
    );
    expect(response.status).toBe(200);
    const attachment = (
      response.body.items as Array<{
        attachmentsViaMessageId: Array<{ id: string; mediaUrl?: string }>;
      }>
    )
      .flatMap((item) => item.attachmentsViaMessageId)
      .find((item) => item.id === attachmentAId);
    expect(attachment?.mediaUrl).toBeUndefined();
    expect(mediaStorage.getSignedUrl).not.toHaveBeenCalled();
  });

  it('62c. ticket media requires both messaging read and messaging_media', async () => {
    await capabilities.setEnabled({
      tenantId: tenants.A,
      capability: TENANT_CAPABILITY.messagingMedia,
      enabled: true,
      actorUserId: actors.ownerA.id,
    });
    mediaStorage.getSignedUrl.mockClear();
    const response = await get(
      `${BASE}/${fixtureA.ticketId}/messages`,
      actors.ticketMediaA,
      tenants.A,
    );
    expect(response.status).toBe(200);
    const attachment = (
      response.body.items as Array<{
        attachmentsViaMessageId: Array<{ id: string; mediaUrl?: string; storageKey: string }>;
      }>
    )
      .flatMap((item) => item.attachmentsViaMessageId)
      .find((item) => item.id === attachmentAId);
    expect(attachment?.mediaUrl).toBeDefined();
    expect(attachment?.storageKey).toBe('');
    // Inline + download URL for the single stored attachment.
    expect(mediaStorage.getSignedUrl).toHaveBeenCalledTimes(2);
  });

  it('62d. disabling messaging_media revokes URL minting again', async () => {
    await capabilities.setEnabled({
      tenantId: tenants.A,
      capability: TENANT_CAPABILITY.messagingMedia,
      enabled: false,
      actorUserId: actors.ownerA.id,
    });
    mediaStorage.getSignedUrl.mockClear();
    const response = await get(
      `${BASE}/${fixtureA.ticketId}/messages`,
      actors.ticketMediaA,
      tenants.A,
    );
    expect(response.status).toBe(200);
    const attachment = (
      response.body.items as Array<{
        attachmentsViaMessageId: Array<{ id: string; mediaUrl?: string }>;
      }>
    )
      .flatMap((item) => item.attachmentsViaMessageId)
      .find((item) => item.id === attachmentAId);
    expect(attachment?.mediaUrl).toBeUndefined();
    expect(mediaStorage.getSignedUrl).not.toHaveBeenCalled();
  });

  it('63. assignment and transfer emit no notification', async () => {
    const fresh = await makeConversation(tenants.A, 'No notification');
    const before = await db.notification.count({ where: { tenantId: tenants.A } });
    await post(`${BASE}/${fresh.ticketId}/assign`, actors.managerA, tenants.A, {
      userId: actors.managerA2.id,
      departmentSlug: 'dept-a',
    });
    await post(`${BASE}/${fresh.ticketId}/transfer`, actors.managerA, tenants.A, {
      departmentSlug: 'dept-a-ops',
    });
    expect(await db.notification.count({ where: { tenantId: tenants.A } })).toBe(before);
  });
});

describe('legacy containment and internal producers', () => {
  it('36. legacy routes never recover private tickets', async () => {
    const list = await get(LEGACY, actors.legacyAdmin);
    expect(list.status).toBe(200);
    const ids = (list.body.data as Array<{ id: string }>).map((t) => t.id);
    expect(ids).not.toContain(fixtureA.ticketId);
    expect(ids).not.toContain(fixtureB.ticketId);
    expect((await get(`${LEGACY}/${fixtureA.ticketId}`, actors.legacyAdmin)).status).toBe(404);
  });

  it('37. legacy routes still read legitimate historical rows', async () => {
    const historical = await db.ticket.findFirstOrThrow({ where: { tenantId: null } });
    const response = await get(`${LEGACY}/${historical.id}`, actors.legacyAdmin);
    expect(response.status).toBe(200);
    expect(response.body.ticket.id).toBe(historical.id);
  });

  it('38. non-isolated consumers remain blocked: tenant ticket is invisible to the historical AI/worker scope', async () => {
    const historical = new TicketService(
      new TicketRepository(db as never, historicalPlatformTicketScope('test.ai', 'write')),
      historicalPlatformTicketScope('test.ai', 'write'),
    );
    await expect(historical.getTicketById(fixtureA.ticketId)).resolves.toBeUndefined();
    await expect(historical.closeTicket(fixtureA.ticketId)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('39-40. tickets disabled creates no automatic ticket while messaging_inbound keeps working', async () => {
    await capabilities.setEnabled({
      tenantId: tenants.E,
      capability: 'messaging_inbound',
      enabled: true,
      actorUserId: actors.ownerA.id,
    });
    const phoneNumberId = `wa-in-${randomUUID()}`;
    await db.communicationLine.create({
      data: {
        tenantId: tenants.E,
        displayName: 'Inbound E',
        externalIdentifier: phoneNumberId,
        whatsappPhoneNumberId: phoneNumberId,
      },
    });
    const wamid = `wamid-${randomUUID()}`;
    const parsed: ParsedWebhookMessage = {
      wamid,
      phone: `+5255${Date.now().toString().slice(-10)}`,
      timestamp: String(Math.floor(Date.now() / 1000)),
      phoneNumberId,
      profileName: 'Inbound E',
      message: {
        id: wamid,
        type: 'text',
        from: 'x',
        timestamp: String(Math.floor(Date.now() / 1000)),
        text: { body: 'hola sin tickets' },
      },
    };
    const ingestion = new InboundIngestionService(
      db as unknown as PrismaService,
      new RealtimeNotifier(undefined, true),
      new TicketService(
        db as never,
        historicalPlatformTicketScope('test.inbound-tickets-disabled', 'write'),
      ),
      capabilities,
    );

    const event = await ingestion.ingest(parsed, randomUUID());
    expect(event.tenantId).toBe(tenants.E);
    expect(event.ingestedAt).not.toBeNull();
    expect(await db.message.count({ where: { tenantId: tenants.E } })).toBe(1);
    expect(await db.ticket.count({ where: { tenantId: tenants.E } })).toBe(0);
  });
});
