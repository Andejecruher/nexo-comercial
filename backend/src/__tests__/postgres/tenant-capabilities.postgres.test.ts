import { randomUUID } from 'node:crypto';
import { PrismaClient, TenantStatus } from '@prisma/client';
import request from 'supertest';
import { TenantRepository } from '../../repositories/tenant.repository';
import { createTenantsRouter } from '../../routes/tenants.routes';
import type { PrismaService } from '../../services/prisma.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { TenantContextService } from '../../services/tenants/tenant-context.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.4I.1 — persisted per-tenant capabilities against real PostgreSQL.
 *
 * Verifies default deny, the closed catalog, the global kill switch, tenant
 * independence, idempotency, audit trail and the storage-level invariants.
 */
const admin = new PrismaClient();
const database = `nexo_capabilities_${randomUUID().replace(/-/g, '')}`;
const suffix = randomUUID().slice(0, 8);

let db: PrismaClient;
let service: TenantCapabilityService;
let outboundGloballyEnabled = true;

async function makeTenant(status: TenantStatus = TenantStatus.active): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: `Capability ${suffix}`,
      slug: `capability-${randomUUID()}`,
      contactEmail: `capability-${suffix}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status,
    },
  });
  return tenant.id;
}

async function makeUser(): Promise<string> {
  const user = await db.user.create({
    data: {
      email: `capability-admin-${randomUUID()}@example.test`,
      hashedPassword: 'test-only-hash',
      fullName: 'Capability Admin',
      isActive: true,
    },
  });
  return user.id;
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  service = new TenantCapabilityService(db as PrismaService, {
    messaging_outbound: () => outboundGloballyEnabled,
  });
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('default deny', () => {
  it('treats a missing row as disabled and never enables a new capability by default', async () => {
    const tenantId = await makeTenant();
    await expect(
      service.isEnabledForTenant(tenantId, 'messaging_outbound'),
    ).resolves.toBe(false);
    await expect(service.resolveSnapshot(tenantId)).resolves.toEqual({
      crm: false,
      tickets: false,
      messagingRead: false,
      messagingInbound: false,
      messagingOutbound: false,
      messagingMedia: false,
      campaigns: false,
      templates: false,
      messagingRealtime: false,
      aiExecution: false,
      workflowsExecution: false,
      externalTools: false,
      providerReconciliation: false,
      humanApproval: false,
      inventory: false,
      catalog: false,
    });
  });

  it('fails closed for an unknown capability', async () => {
    const tenantId = await makeTenant();
    const actor = await makeUser();
    await expect(
      service.setEnabled({
        tenantId,
        capability: 'billing',
        enabled: true,
        actorUserId: actor,
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_TENANT_CAPABILITY' });
    await expect(
      service.isEnabledForTenant(tenantId, 'billing' as never),
    ).resolves.toBe(false);
  });
});

describe('global gate', () => {
  it('prevents enabling when the global gate is off', async () => {
    const tenantId = await makeTenant();
    const actor = await makeUser();
    outboundGloballyEnabled = false;
    await service.setEnabled({
      tenantId,
      capability: 'messaging_outbound',
      enabled: true,
      actorUserId: actor,
    });
    await expect(
      service.isEnabledForTenant(tenantId, 'messaging_outbound'),
    ).resolves.toBe(false);
    await expect(service.resolveSnapshot(tenantId)).resolves.toMatchObject({
      messagingOutbound: false,
    });
    const row = await db.tenantCapability.findUnique({
      where: {
        tenantId_capability: { tenantId, capability: 'messaging_outbound' },
      },
    });
    expect(row?.enabled).toBe(true);
    outboundGloballyEnabled = true;
    await expect(
      service.isEnabledForTenant(tenantId, 'messaging_outbound'),
    ).resolves.toBe(true);
  });
});

describe('audited administration', () => {
  it('enables explicitly, is idempotent and records previous and new state', async () => {
    const tenantId = await makeTenant();
    const actor = await makeUser();
    outboundGloballyEnabled = true;

    const first = await service.setEnabled({
      tenantId,
      capability: 'messaging_outbound',
      enabled: true,
      actorUserId: actor,
      reason: 'controlled pilot',
    });
    expect(first).toMatchObject({
      tenantId,
      capability: 'messaging_outbound',
      enabled: true,
      previousEnabled: false,
      changed: true,
    });

    const second = await service.setEnabled({
      tenantId,
      capability: 'messaging_outbound',
      enabled: true,
      actorUserId: actor,
    });
    expect(second.changed).toBe(false);

    const audits = await db.auditLog.findMany({
      where: { targetType: 'TenantCapability', targetId: `${tenantId}:messaging_outbound` },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: actor,
      action: 'tenant.capability.enable',
    });
    expect(audits[0].metadata).toMatchObject({
      tenantId,
      capability: 'messaging_outbound',
      previousEnabled: false,
      enabled: true,
      reason: 'controlled pilot',
    });

    const disabled = await service.setEnabled({
      tenantId,
      capability: 'messaging_outbound',
      enabled: false,
      actorUserId: actor,
      reason: 'pilot ended',
    });
    expect(disabled).toMatchObject({ enabled: false, previousEnabled: true, changed: true });
    await expect(
      service.isEnabledForTenant(tenantId, 'messaging_outbound'),
    ).resolves.toBe(false);
    expect(
      await db.auditLog.count({
        where: { action: 'tenant.capability.disable', targetId: `${tenantId}:messaging_outbound` },
      }),
    ).toBe(1);
  });

  it('refuses to enable a capability for a non-active tenant', async () => {
    const tenantId = await makeTenant(TenantStatus.pending);
    const actor = await makeUser();
    await expect(
      service.setEnabled({
        tenantId,
        capability: 'messaging_read',
        enabled: true,
        actorUserId: actor,
      }),
    ).rejects.toMatchObject({ code: 'TENANT_NOT_ACTIVE' });
  });

  it('keeps two tenants independent', async () => {
    const [tenantA, tenantB] = await Promise.all([makeTenant(), makeTenant()]);
    const actor = await makeUser();
    await service.setEnabled({
      tenantId: tenantA,
      capability: 'messaging_read',
      enabled: true,
      actorUserId: actor,
    });
    await expect(
      service.isEnabledForTenant(tenantA, 'messaging_read'),
    ).resolves.toBe(true);
    await expect(
      service.isEnabledForTenant(tenantB, 'messaging_read'),
    ).resolves.toBe(false);
  });
});

describe('tenant context integration', () => {
  it('exposes effective capabilities without granting permissions', async () => {
    const repo = new TenantRepository(db as PrismaService);
    const provisioned = await repo.createProvisionedTenant({
      id: randomUUID(),
      name: 'Context Capability Company',
      slug: `context-capability-${randomUUID()}`,
      contactEmail: `${randomUUID()}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
      owner: {
        email: `${randomUUID()}@example.test`,
        fullName: 'Workspace Owner',
        hashedPassword: 'test-only-hash',
        isActive: true,
      },
    });
    await db.tenant.update({
      where: { id: provisioned.tenant.id },
      data: { status: TenantStatus.active },
    });
    const actor = await makeUser();
    await service.setEnabled({
      tenantId: provisioned.tenant.id,
      capability: 'messaging_read',
      enabled: true,
      actorUserId: actor,
    });

    const contexts = new TenantContextService(
      db as PrismaService,
      { publicUrl: (key: string) => `https://assets.example.test/${key}` },
      service,
    );
    const context = await contexts.resolveForUser(provisioned.owner.id, provisioned.tenant.id);
    expect(context.capabilities.messagingRead).toBe(true);
    expect(context.capabilities.messagingOutbound).toBe(false);
    // Capability is availability: it does not add permissions by itself.
    expect(context.permissions).not.toContain('tenant.messaging.send');
  });
});

describe('storage invariants', () => {  it('rejects an enabled row without actor or timestamp', async () => {
    const tenantId = await makeTenant();
    await expect(
      db.tenantCapability.create({
        data: { tenantId, capability: 'crm', enabled: true },
      }),
    ).rejects.toThrow();
  });

  it('rejects duplicate (tenant, capability) rows', async () => {
    const tenantId = await makeTenant();
    const actor = await makeUser();
    await db.tenantCapability.create({
      data: {
        tenantId,
        capability: 'crm',
        enabled: true,
        enabledAt: new Date(),
        enabledBy: actor,
      },
    });
    await expect(
      db.tenantCapability.create({
        data: { tenantId, capability: 'crm', enabled: false },
      }),
    ).rejects.toThrow();
  });

  it('restricts tenant deletion while capability configuration exists', async () => {
    const tenantId = await makeTenant();
    const actor = await makeUser();
    await service.setEnabled({
      tenantId,
      capability: 'crm',
      enabled: true,
      actorUserId: actor,
    });
    await expect(db.tenant.delete({ where: { id: tenantId } })).rejects.toThrow();
  });
});

describe('platform administration boundary', () => {
  function app() {
    return createTestApp((_app, router) => {
      router.use(
        '/api/v1/tenants',
        createTenantsRouter({
          tenantService: {} as never,
          provisioningService: {} as never,
          brandingService: {} as never,
          logoService: {} as never,
          audit: {} as never,
          capabilities: service,
        }),
      );
    });
  }

  function token(roles: Array<'SUPER_ADMIN'>, userId: string = randomUUID()): string {
    return `Bearer ${signAccessToken({
      id: userId as `${string}-${string}-${string}-${string}-${string}`,
      email: `${randomUUID()}@example.test`,
      fullName: 'Actor',
      roles,
    })}`;
  }

  it('a tenant Owner can never enable a commercial capability', async () => {
    const tenantId = await makeTenant();
    const res = await request(app())
      .put(`/api/v1/tenants/${tenantId}/capabilities/messaging_outbound`)
      .set('Authorization', token([]))
      .send({ enabled: true, reason: 'self-service' });
    expect(res.status).toBe(403);
    await expect(
      service.isEnabledForTenant(tenantId, 'messaging_outbound'),
    ).resolves.toBe(false);
  });

  it('a platform SUPER_ADMIN change is validated, audited and readable', async () => {
    const tenantId = await makeTenant();
    const authorization = token(['SUPER_ADMIN'], await makeUser());
    const res = await request(app())
      .put(`/api/v1/tenants/${tenantId}/capabilities/messaging_read`)
      .set('Authorization', authorization)
      .send({ enabled: true, reason: 'security review' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      tenantId,
      capability: 'messaging_read',
      enabled: true,
      previousEnabled: false,
      changed: true,
    });

    const list = await request(app())
      .get(`/api/v1/tenants/${tenantId}/capabilities`)
      .set('Authorization', authorization);
    expect(list.status).toBe(200);
    const row = (list.body.capabilities as Array<{ capability: string; enabled: boolean }>).find(
      (item) => item.capability === 'messaging_read',
    );
    expect(row?.enabled).toBe(true);

    const unknown = await request(app())
      .put(`/api/v1/tenants/${tenantId}/capabilities/billing`)
      .set('Authorization', authorization)
      .send({ enabled: true });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('UNKNOWN_TENANT_CAPABILITY');
  });
});
