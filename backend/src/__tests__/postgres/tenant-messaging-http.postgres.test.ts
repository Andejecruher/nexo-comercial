import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { PrismaClient, TenantMembershipStatus, TenantStatus } from '@prisma/client';
import type { Application } from 'express';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { createTenantMessagingRouter } from '../../routes/tenant-messaging.routes';
import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { ensureTenantOwnerAccess } from '../../repositories/tenant-membership.repository';
import type { PrismaService } from '../../services/prisma.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.4D — tenant messaging HTTP authorization matrix (28 cases).
 *
 * Everything runs against a real, freshly migrated PostgreSQL database and the
 * real middleware chain (JWT → resolveTenantContext → requireTenantPermission →
 * controller → scoped repository). No repository or Prisma call is mocked.
 *
 * Actors: Owner A (no messaging grant), read-only A, manager A, manager B,
 * dual-membership A+B, no-membership, suspended membership, suspended tenant
 * and a platform SUPER_ADMIN without any tenant membership.
 */
const admin = new PrismaClient();
const database = `nexo_msg_http_${randomUUID().replace(/-/g, '')}`;
const BASE = '/api/v1/tenant/messaging/conversations';
const READ = 'tenant.messaging.read';
const MANAGE = 'tenant.conversations.manage';
const SEND = 'tenant.messaging.send';

let db: PrismaClient;
let app: Application;
const mediaStorage = {
  getSignedUrl: jest.fn(async () => ({
    url: 'https://storage.example.test/authorized-object',
    expiresAt: '2026-12-10T23:00:00Z',
  })),
};
const attachments: Record<string, string> = {};

interface Actor {
  id: string;
  email: string;
  token: string;
}

const actors: Record<string, Actor> = {};
const tenants: Record<string, string> = {};
const conversations: Record<string, string> = {};
let lineBId: string;

function tokenFor(
  user: { id: string; email: string; fullName: string | null },
  roles: Array<'SUPER_ADMIN' | 'COORDINADOR' | 'CAPTURISTA' | 'OPERADOR_CHAT' | 'LIDER'> = [],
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
  roles: Array<'SUPER_ADMIN' | 'COORDINADOR' | 'CAPTURISTA' | 'OPERADOR_CHAT' | 'LIDER'> = [],
): Promise<Actor> {
  const user = await db.user.create({
    data: {
      email: `${key}-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: key,
      isActive: true,
    },
  });
  const actor = { id: user.id, email: user.email, token: tokenFor(user, roles) };
  actors[key] = actor;
  return actor;
}

/** Grants an explicit tenant role. `tenant.workspace.read` is always included. */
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

async function makeConversation(key: string, tenantId: string | null): Promise<string> {
  const citizen = await db.citizen.create({
    data: { phone: `+54911${randomUUID().slice(0, 8)}`, tenantId },
  });
  const conversation = await db.conversation.create({
    data: { citizenId: citizen.id, tenantId },
  });
  await db.conversationMeta.create({
    data: { conversationId: conversation.id, tenantId },
  });
  await db.message.create({
    data: {
      conversationId: conversation.id,
      tenantId,
      direction: 'inbound',
      body: `message-of-${key}`,
    },
  });
  conversations[key] = conversation.id;
  return conversation.id;
}

function get(path: string, actor: Actor | undefined, tenantId?: string) {
  const call = request(app).get(path);
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  return call;
}

function post(
  path: string,
  actor: Actor | undefined,
  tenantId: string | undefined,
  body?: object,
  headers: Record<string, string> = {},
) {
  const call = request(app).post(path).send(body ?? {});
  if (actor) call.set('Authorization', actor.token);
  if (tenantId) call.set('X-Tenant-ID', tenantId);
  for (const [name, value] of Object.entries(headers)) call.set(name, value);
  return call;
}

const listIds = (body: { items: Array<{ id: string }> }): string[] =>
  body.items.map((item) => item.id);

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  const contexts = new TenantContextService(db as PrismaService, {
    publicUrl: (key: string) => `https://assets.example.test/${key}`,
  });
  const capabilities = new TenantCapabilityService(db as PrismaService, {
    // The global send gate is exercised by the controller in this suite; the
    // capability here only represents the per-tenant row.
    messaging_outbound: () => true,
  });
  app = createTestApp((_app, router) => {
    router.use(
      '/api/v1/tenant/messaging',
      createTenantMessagingRouter({
        contexts,
        prisma: db as PrismaService,
        capabilities,
        mediaStorage,
        realtimeNotifier: new RealtimeNotifier(undefined, true),
      }),
    );
  });

  await makeTenant('A', TenantStatus.active);
  await makeTenant('B', TenantStatus.active);
  await makeTenant('C', TenantStatus.suspended);

  await makeUser('ownerA');
  // Real provisioning path: the Owner role must NOT receive messaging grants.
  await db.$transaction((tx) => ensureTenantOwnerAccess(tx, tenants.A, actors.ownerA.id));
  await makeUser('readerA');
  await grant(tenants.A, actors.readerA.id, [READ]);
  await makeUser('managerA');
  await grant(tenants.A, actors.managerA.id, [READ, MANAGE, SEND]);
  await makeUser('managerB');
  await grant(tenants.B, actors.managerB.id, [READ, MANAGE]);
  await makeUser('dual');
  await grant(tenants.A, actors.dual.id, [READ, MANAGE]);
  await grant(tenants.B, actors.dual.id, [READ, MANAGE]);
  await makeUser('outsider');
  await makeUser('suspendedA');
  await grant(tenants.A, actors.suspendedA.id, [READ, MANAGE], TenantMembershipStatus.suspended);
  await makeUser('ownerC');
  await grant(tenants.C, actors.ownerC.id, [READ, MANAGE]);
  await makeUser('historicalAdmin', ['SUPER_ADMIN']);

  // Module availability is explicit and separate from RBAC. A and B are
  // enabled for this suite; C stays suspended and without capabilities.
  await db.tenantCapability.createMany({
    data: [
      ...(['messaging_read', 'messaging_outbound', 'messaging_media'] as const).flatMap(
        (capability) =>
          [tenants.A, tenants.B].map((tenantId) => ({
            tenantId,
            capability,
            enabled: true,
            enabledAt: new Date(),
            enabledBy: actors.ownerA.id,
          })),
      ),
    ],
  });

  await makeConversation('convA', tenants.A);
  await makeConversation('convB', tenants.B);
  await makeConversation('legacy', null);
  const lineB = await db.communicationLine.create({
    data: {
      tenantId: tenants.B,
      externalIdentifier: `line-b-${randomUUID()}`,
      displayName: 'Line B',
    },
  });
  lineBId = lineB.id;
  const messageA = await db.message.findFirstOrThrow({
    where: { conversationId: conversations.convA },
  });
  const messageB = await db.message.findFirstOrThrow({
    where: { conversationId: conversations.convB },
  });
  const stored = (tenantId: string, conversationId: string, messageId: string, key?: string) =>
    db.attachment.create({
      data: {
        messageId,
        tenantId,
        storageKey: key ?? `tenants/${tenantId}/messages/${conversationId}/${randomUUID()}-file.txt`,
        mimeType: 'text/plain',
        fileSizeBytes: 12,
        processingState: 'stored',
        // uploadedBy is deliberately a foreign user: it is never ownership.
        uploadedBy: actors.readerA.id,
      },
    });
  attachments.ownA = (await stored(tenants.A, conversations.convA, messageA.id)).id;
  attachments.ownB = (await stored(tenants.B, conversations.convB, messageB.id)).id;
  attachments.crossUploaderA = (
    await stored(tenants.A, conversations.convA, messageA.id)
  ).id;
  attachments.wrongNamespace = (
    await stored(
      tenants.A,
      conversations.convA,
      messageA.id,
      `tenants/${tenants.B}/messages/${conversations.convA}/${randomUUID()}-file.txt`,
    )
  ).id;
  attachments.legacyNamespace = (
    await stored(
      tenants.A,
      conversations.convA,
      messageA.id,
      `conversations/line/x/${randomUUID()}-file.txt`,
    )
  ).id;
}, 120_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('2.4D HTTP matrix — authentication and workspace context (1-8)', () => {
  it('01. missing bearer token is rejected with 401', async () => {
    const res = await get(BASE, undefined, tenants.A);
    expect(res.status).toBe(401);
  });

  it('02. missing X-Tenant-ID is rejected with 400 TENANT_CONTEXT_REQUIRED', async () => {
    const res = await get(BASE, actors.managerA);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TENANT_CONTEXT_REQUIRED');
  });

  it('03. malformed X-Tenant-ID is rejected with 400 INVALID_TENANT_CONTEXT', async () => {
    const res = await get(BASE, actors.managerA, 'tenant-a');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_TENANT_CONTEXT');
  });

  it('04. user without membership gets 403 for tenant A', async () => {
    const res = await get(BASE, actors.outsider, tenants.A);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_ACCESS_DENIED');
  });

  it('05. suspended membership gets 403 even with manage permission', async () => {
    const res = await get(BASE, actors.suspendedA, tenants.A);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_ACCESS_DENIED');
  });

  it('06. suspended tenant gets 403 even with an active membership', async () => {
    const res = await get(BASE, actors.ownerC, tenants.C);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_ACCESS_DENIED');
  });

  it('07. platform SUPER_ADMIN without membership gets 403 (platform role never widens scope)', async () => {
    const res = await get(BASE, actors.historicalAdmin, tenants.A);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_ACCESS_DENIED');
  });

  it('08. Owner without an explicit messaging grant gets 403 (no auto-grant)', async () => {
    const res = await get(BASE, actors.ownerA, tenants.A);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_ACCESS_DENIED');
  });

  describe('attachment delivery matrix', () => {
    const contentPath = (conversationId: string, attachmentId: string) =>
      `${BASE}/${conversationId}/attachments/${attachmentId}/content`;

    it('serves an authorized tenant attachment through a short-lived signed URL', async () => {
      mediaStorage.getSignedUrl.mockClear();
      const res = await get(
        contentPath(conversations.convA, attachments.ownA),
        actors.readerA,
        tenants.A,
      );
      expect(res.status).toBe(307);
      expect(res.headers.location).toBe('https://storage.example.test/authorized-object');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(mediaStorage.getSignedUrl).toHaveBeenCalledTimes(1);
    });

    it('returns an opaque 404 for a foreign tenant UUID or a foreign conversation', async () => {
      mediaStorage.getSignedUrl.mockClear();
      const foreignAttachment = await get(
        contentPath(conversations.convA, attachments.ownB),
        actors.readerA,
        tenants.A,
      );
      expect(foreignAttachment.status).toBe(404);
      const foreignConversation = await get(
        contentPath(conversations.convB, attachments.ownB),
        actors.readerA,
        tenants.A,
      );
      expect(foreignConversation.status).toBe(404);
      expect(mediaStorage.getSignedUrl).not.toHaveBeenCalled();
    });

    it('does not mix contexts for a dual-membership user', async () => {
      const cross = await get(
        contentPath(conversations.convA, attachments.ownA),
        actors.dual,
        tenants.B,
      );
      expect(cross.status).toBe(404);
      const own = await get(
        contentPath(conversations.convB, attachments.ownB),
        actors.dual,
        tenants.B,
      );
      expect(own.status).toBe(307);
    });

    it('does not treat uploadedBy as ownership', async () => {
      mediaStorage.getSignedUrl.mockClear();
      // readerA uploaded both files but is not a member of tenant B.
      const res = await get(
        contentPath(conversations.convA, attachments.crossUploaderA),
        actors.readerA,
        tenants.B,
      );
      expect(res.status).toBe(403);
      expect(mediaStorage.getSignedUrl).not.toHaveBeenCalled();
    });

    it('rejects a storage namespace inconsistent with the owner', async () => {
      mediaStorage.getSignedUrl.mockClear();
      const wrongTenant = await get(
        contentPath(conversations.convA, attachments.wrongNamespace),
        actors.readerA,
        tenants.A,
      );
      expect(wrongTenant.status).toBe(404);
      const legacy = await get(
        contentPath(conversations.convA, attachments.legacyNamespace),
        actors.readerA,
        tenants.A,
      );
      expect(legacy.status).toBe(404);
      expect(mediaStorage.getSignedUrl).not.toHaveBeenCalled();
    });

    it('denies a suspended membership or a suspended tenant', async () => {
      const suspendedMembership = await get(
        contentPath(conversations.convA, attachments.ownA),
        actors.suspendedA,
        tenants.A,
      );
      expect(suspendedMembership.status).toBe(403);
      const suspendedTenant = await get(
        contentPath(conversations.convB, attachments.ownB),
        actors.ownerC,
        tenants.C,
      );
      expect(suspendedTenant.status).toBe(403);
    });

    it('denies when the media capability is disabled', async () => {
      await db.tenantCapability.update({
        where: {
          tenantId_capability: { tenantId: tenants.A, capability: 'messaging_media' },
        },
        data: { enabled: false, enabledAt: null },
      });
      try {
        mediaStorage.getSignedUrl.mockClear();
        const res = await get(
          contentPath(conversations.convA, attachments.ownA),
          actors.readerA,
          tenants.A,
        );
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('TENANT_CAPABILITY_DISABLED');
        expect(mediaStorage.getSignedUrl).not.toHaveBeenCalled();
      } finally {
        await db.tenantCapability.update({
          where: {
            tenantId_capability: { tenantId: tenants.A, capability: 'messaging_media' },
          },
          data: { enabled: true, enabledAt: new Date(), enabledBy: actors.ownerA.id },
        });
      }
    });
  });
});

describe('2.4D HTTP matrix — tenant-scoped reads (9-19)', () => {
  it('09. reader A lists only tenant A conversations (not B, not historical)', async () => {
    const res = await get(BASE, actors.readerA, tenants.A);
    expect(res.status).toBe(200);
    expect(listIds(res.body)).toEqual([conversations.convA]);
  });

  it('10. a tenantId query filter cannot switch partitions', async () => {
    const res = await get(`${BASE}?tenantId=${tenants.B}`, actors.readerA, tenants.A);
    expect(res.status).toBe(200);
    expect(listIds(res.body)).toEqual([conversations.convA]);
  });

  it('11. a communicationLineId filter only narrows the authorized partition', async () => {
    const res = await get(
      `${BASE}?communicationLineId=${lineBId}`,
      actors.readerA,
      tenants.A,
    );
    expect(res.status).toBe(200);
    expect(listIds(res.body)).toEqual([]);
  });

  it('12. manager B lists only tenant B conversations', async () => {
    const res = await get(BASE, actors.managerB, tenants.B);
    expect(res.status).toBe(200);
    expect(listIds(res.body)).toEqual([conversations.convB]);
  });

  it('13. dual-membership user in context A sees only A', async () => {
    const res = await get(BASE, actors.dual, tenants.A);
    expect(res.status).toBe(200);
    expect(listIds(res.body)).toEqual([conversations.convA]);
  });

  it('14. the same dual-membership user in context B sees only B', async () => {
    const res = await get(BASE, actors.dual, tenants.B);
    expect(res.status).toBe(200);
    expect(listIds(res.body)).toEqual([conversations.convB]);
  });

  it('15. reader A reads its own conversation detail', async () => {
    const res = await get(`${BASE}/${conversations.convA}`, actors.readerA, tenants.A);
    expect(res.status).toBe(200);
    expect(res.body.conversation.id).toBe(conversations.convA);
  });

  it('16. reader A gets 404 for tenant B conversation (no existence leak)', async () => {
    const res = await get(`${BASE}/${conversations.convB}`, actors.readerA, tenants.A);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('CONVERSATION_NOT_FOUND');
  });

  it('17. reader A lists messages of its own conversation', async () => {
    const res = await get(`${BASE}/${conversations.convA}/messages`, actors.readerA, tenants.A);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].body).toBe('message-of-convA');
  });

  it('18. reader A gets 404 for tenant B messages', async () => {
    const res = await get(`${BASE}/${conversations.convB}/messages`, actors.readerA, tenants.A);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('CONVERSATION_NOT_FOUND');
  });

  it('19. historical (tenant NULL) conversations are not exposed to any tenant', async () => {
    const res = await get(`${BASE}/${conversations.legacy}`, actors.managerA, tenants.A);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('CONVERSATION_NOT_FOUND');
  });
});

describe('2.4D HTTP matrix — write authorization and ownership (20-27)', () => {
  it('20. read-only permission cannot mark a conversation as read (403)', async () => {
    const res = await post(`${BASE}/${conversations.convA}/read`, actors.readerA, tenants.A);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_ACCESS_DENIED');
  });

  it('21. manager A marks its own conversation as read', async () => {
    const res = await post(`${BASE}/${conversations.convA}/read`, actors.managerA, tenants.A);
    expect(res.status).toBe(200);
    const cursor = await db.conversationRead.findUnique({
      where: {
        userId_conversationId: {
          userId: actors.managerA.id,
          conversationId: conversations.convA,
        },
      },
    });
    expect(cursor).not.toBeNull();
  });

  it('22. manager A cannot mark tenant B conversation as read', async () => {
    const res = await post(`${BASE}/${conversations.convB}/read`, actors.managerA, tenants.A);
    expect(res.status).toBe(404);
    const cursor = await db.conversationRead.findUnique({
      where: {
        userId_conversationId: {
          userId: actors.managerA.id,
          conversationId: conversations.convB,
        },
      },
    });
    expect(cursor).toBeNull();
  });

  it('23. manager A closes its own conversation', async () => {
    const res = await post(
      `${BASE}/${conversations.convA}/status`,
      actors.managerA,
      tenants.A,
      { status: 'closed' },
    );
    expect(res.status).toBe(200);
    const row = await db.conversation.findUniqueOrThrow({ where: { id: conversations.convA } });
    expect(row.status).toBe('closed');
  });

  it('24. manager A cannot change tenant B conversation status', async () => {
    const before = await db.conversation.findUniqueOrThrow({ where: { id: conversations.convB } });
    const res = await post(
      `${BASE}/${conversations.convB}/status`,
      actors.managerA,
      tenants.A,
      { status: 'closed' },
    );
    expect(res.status).toBe(404);
    const after = await db.conversation.findUniqueOrThrow({ where: { id: conversations.convB } });
    expect(after.status).toBe(before.status);
  });

  it('25. assigning a user from another tenant is rejected (422)', async () => {
    const res = await post(
      `${BASE}/${conversations.convA}/assign`,
      actors.managerA,
      tenants.A,
      { userId: actors.managerB.id },
    );
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('ASSIGNEE_NOT_TENANT_MEMBER');
  });

  it('26. assigning an active member of tenant A writes an A-owned assignment', async () => {
    const res = await post(
      `${BASE}/${conversations.convA}/assign`,
      actors.managerA,
      tenants.A,
      { userId: actors.readerA.id },
    );
    expect(res.status).toBe(200);
    const assignment = await db.assignment.findFirstOrThrow({
      where: { conversationId: conversations.convA, isActive: true },
    });
    expect(assignment.tenantId).toBe(tenants.A);
    expect(assignment.userId).toBe(actors.readerA.id);
  });

  it('27. manager A transfers its own conversation to a department', async () => {
    const res = await post(
      `${BASE}/${conversations.convA}/transfer`,
      actors.managerA,
      tenants.A,
      { departmentSlug: 'ventas', reason: 'matrix' },
    );
    expect(res.status).toBe(200);
    const row = await db.conversation.findUniqueOrThrow({ where: { id: conversations.convA } });
    expect(row.assignedDept).toBe('ventas');
    expect(row.attendanceMode).toBe('human');
    expect(row.transferredBy).toBe(actors.managerA.id);
  });
});

describe('2.4D HTTP matrix — outbound stays disabled (28)', () => {
  it('28. POST messages is rejected and never writes, even with a foreign tenantId in the body', async () => {
    const before = await db.message.count();
    const res = await post(
      `${BASE}/${conversations.convA}/messages`,
      actors.managerA,
      tenants.A,
      { body: 'should-never-send', tenantId: tenants.B },
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_MESSAGING_SEND_NOT_ENABLED');
    expect(await db.message.count()).toBe(before);
  });

  it('29. a send permission is not enough when the module gate is disabled', async () => {
    const res = await post(
      `${BASE}/${conversations.convA}/messages`,
      actors.managerA,
      tenants.A,
      { body: 'still-no' },
      { 'Idempotency-Key': 'http-matrix-29' },
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_MESSAGING_SEND_NOT_ENABLED');
  });

  it('30. a manager without tenant.messaging.send is rejected before the gate', async () => {
    const res = await post(
      `${BASE}/${conversations.convA}/messages`,
      actors.readerA,
      tenants.A,
      { body: 'no-send-permission' },
      { 'Idempotency-Key': 'http-matrix-30' },
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TENANT_ACCESS_DENIED');
  });


});

/**
 * Phase 2.8E.2 - the tenant-aware return-of-control contract.
 *
 * Same real middleware chain; the response is an allowlisted projection and
 * the transition is audited and durable.
 */
describe('2.8E.2 HTTP matrix — return of control', () => {
  let releaseId: string;

  beforeAll(async () => {
    releaseId = await makeConversation('convRelease', tenants.A!);
    await db.conversation.update({
      where: { id: releaseId },
      data: { attendanceMode: 'human', botEnabled: false, assignedUserId: actors.managerA!.id },
    });
    await db.conversationMeta.update({
      where: { conversationId: releaseId },
      data: { flowState: 'HUMAN_FLOW', handoverAt: new Date() },
    });
    await db.assignment.create({
      data: { tenantId: tenants.A!, conversationId: releaseId, userId: actors.managerA!.id },
    });
  });

  it('requires authentication and the manage permission', async () => {
    const anonymous = await post(`${BASE}/${releaseId}/release`, undefined, tenants.A);
    expect(anonymous.status).toBe(401);
    const reader = await post(`${BASE}/${releaseId}/release`, actors.readerA, tenants.A, {});
    expect(reader.status).toBe(403);
  });

  it('returns an opaque 404 for a conversation of another tenant', async () => {
    const res = await post(`${BASE}/${releaseId}/release`, actors.managerB, tenants.B, {});
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('CONVERSATION_NOT_FOUND');
    const row = await db.conversation.findUniqueOrThrow({ where: { id: releaseId } });
    expect(row.attendanceMode).toBe('human');
  });

  it('never exposes the FSM lock token in the control projection', async () => {
    await db.conversationMeta.update({
      where: { conversationId: releaseId },
      data: { fsmLockToken: 'SYNTHETIC_FSM_TOKEN_SENTINEL_28E2', fsmLockedAt: new Date() },
    });
    const detail = await get(`${BASE}/${releaseId}`, actors.readerA, tenants.A);
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).not.toContain('SYNTHETIC_FSM_TOKEN_SENTINEL_28E2');
    const list = await get(BASE, actors.readerA, tenants.A);
    expect(JSON.stringify(list.body)).not.toContain('SYNTHETIC_FSM_TOKEN_SENTINEL_28E2');
  });

  it('rejects a reason outside the bounded schema', async () => {
    const res = await post(`${BASE}/${releaseId}/release`, actors.managerA, tenants.A, {
      reason: 'x'.repeat(201),
    });
    expect(res.status).toBe(400);
  });

  it('returns control with an allowlisted response, audit and durable event', async () => {
    const res = await post(`${BASE}/${releaseId}/release`, actors.managerA, tenants.A, {
      reason: 'operator finished',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      conversationId: releaseId,
      changed: true,
      control: { previous: 'human_control', current: 'automated' },
    });
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toMatch(/token|lease|prompt|secret/i);

    const row = await db.conversation.findUniqueOrThrow({ where: { id: releaseId } });
    expect(row.attendanceMode).toBe('bot');
    expect(row.botEnabled).toBe(true);
    expect(row.assignedUserId).toBeNull();
    const meta = await db.conversationMeta.findUniqueOrThrow({
      where: { conversationId: releaseId },
    });
    expect(meta.flowState).toBe('BOT_FLOW');
    expect(meta.handoverAt).toBeNull();
    expect(
      await db.assignment.count({ where: { conversationId: releaseId, isActive: true } }),
    ).toBe(0);
    expect(
      await db.auditLog.count({
        where: { action: 'conversation.control_returned', targetId: releaseId },
      }),
    ).toBe(1);
    expect(
      await db.realtimeOutboxEvent.count({
        where: { conversationId: releaseId, eventType: 'conversation.handover' },
      }),
    ).toBe(1);
  });

  it('is idempotent: a second return writes nothing', async () => {
    const res = await post(`${BASE}/${releaseId}/release`, actors.managerA, tenants.A, {});
    expect(res.status).toBe(200);
    expect(res.body.data.changed).toBe(false);
    expect(
      await db.auditLog.count({
        where: { action: 'conversation.control_returned', targetId: releaseId },
      }),
    ).toBe(1);
    expect(
      await db.realtimeOutboxEvent.count({
        where: { conversationId: releaseId, eventType: 'conversation.handover' },
      }),
    ).toBe(1);
  });

  it('fails closed when the persisted state is inconsistent', async () => {
    await db.conversation.update({
      where: { id: releaseId },
      data: { attendanceMode: 'bot', botEnabled: true },
    });
    await db.conversationMeta.update({
      where: { conversationId: releaseId },
      data: { flowState: 'HUMAN_FLOW', handoverAt: null },
    });
    const res = await post(`${BASE}/${releaseId}/release`, actors.managerA, tenants.A, {});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONVERSATION_CONTROL_INCONSISTENT');
    const row = await db.conversation.findUniqueOrThrow({ where: { id: releaseId } });
    expect(row.attendanceMode).toBe('bot');
    expect(row.botEnabled).toBe(true);
  });
});
