import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { tenantIsolationExtension } from '../../database/prisma-tenant.extension';
import {
  getCurrentTenantId,
  runAsSystem,
  runWithTenant,
  TenantSecurityError,
} from '../../database/tenant-context';
import { createTenantContextMiddleware } from '../../middlewares/tenant-context.middleware';
import {
  resolveTenantByCommunicationLine,
  resolveTenantForRequest,
  type TenantResolverClient,
} from '../../services/tenants/tenant-resolver.service';
import type { AuthenticatedUser } from '../../types/auth.types';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

type Row = Record<string, unknown>;
type Delegate = {
  findMany(args?: unknown): Promise<Row[]>;
  findFirst(args?: unknown): Promise<Row | null>;
  findUnique(args: unknown): Promise<Row | null>;
  findUniqueOrThrow(args: unknown): Promise<Row>;
  count(args?: unknown): Promise<number>;
  create(args: unknown): Promise<Row>;
  createMany(args: unknown): Promise<{ count: number }>;
  update(args: unknown): Promise<Row>;
  updateMany(args: unknown): Promise<{ count: number }>;
  delete(args: unknown): Promise<Row>;
  upsert(args: unknown): Promise<Row>;
};

type LooseClient = {
  citizen: Delegate;
  aiTool: Delegate;
  auditLog: Delegate;
  communicationLine: Delegate;
  tenant: Delegate;
  tenantMembership: Delegate;
};

async function expectSecurityError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(TenantSecurityError);
  await promise.catch((err: TenantSecurityError) => {
    expect(err.code).toBe(code);
  });
}

describe('tenant isolation — real PostgreSQL', () => {
  const database = `tenant_isolation_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let raw: PrismaClient;
  let isolated: LooseClient;
  let resolverClient: TenantResolverClient;

  let t1: { id: string };
  let t2: { id: string };
  let citizenT1: { id: string };
  let citizenT2: { id: string };
  let toolGlobal: { id: string };
  let toolT1: { id: string };
  let toolT2: { id: string };
  let lineT1: { externalIdentifier: string };
  let userSingle: { id: string };
  let userMulti: { id: string };
  let userNone: { id: string };

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    raw = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    const extended = raw.$extends(tenantIsolationExtension);
    isolated = extended as unknown as LooseClient;
    resolverClient = extended as unknown as TenantResolverClient;

    t1 = await raw.tenant.create({
      data: {
        name: 'Tenant One',
        slug: 'default',
        contactEmail: 't1@example.test',
        timezone: 'America/Mexico_City',
        currency: 'MXN',
        status: 'active',
      },
      select: { id: true },
    });
    t2 = await raw.tenant.create({
      data: {
        name: 'Tenant Two',
        slug: 'tenant-two',
        contactEmail: 't2@example.test',
        timezone: 'America/Mexico_City',
        currency: 'MXN',
        status: 'active',
      },
      select: { id: true },
    });

    citizenT1 = await raw.citizen.create({
      data: { tenantId: t1.id, phone: '+525511110001', name: 'Citizen T1' },
      select: { id: true },
    });
    citizenT2 = await raw.citizen.create({
      data: { tenantId: t2.id, phone: '+525522220002', name: 'Citizen T2' },
      select: { id: true },
    });

    toolGlobal = await raw.aiTool.create({
      data: { name: 'global-tool', description: 'global', kind: 'internal', tenantId: null },
      select: { id: true },
    });
    toolT1 = await raw.aiTool.create({
      data: { name: 't1-tool', description: 't1', kind: 'external', tenantId: t1.id },
      select: { id: true },
    });
    toolT2 = await raw.aiTool.create({
      data: { name: 't2-tool', description: 't2', kind: 'external', tenantId: t2.id },
      select: { id: true },
    });

    await raw.auditLog.createMany({
      data: [
        { action: 'test.global', targetType: 'Test', tenantId: null },
        { action: 'test.t1', targetType: 'Test', tenantId: t1.id },
        { action: 'test.t2', targetType: 'Test', tenantId: t2.id },
      ],
    });

    const line = await raw.communicationLine.create({
      data: {
        tenantId: t1.id,
        displayName: 'Line T1',
        externalIdentifier: '123456789012345',
      },
      select: { externalIdentifier: true },
    });
    lineT1 = line;

    userSingle = await raw.user.create({
      data: { email: 'single@example.test', hashedPassword: 'x' },
      select: { id: true },
    });
    userMulti = await raw.user.create({
      data: { email: 'multi@example.test', hashedPassword: 'x' },
      select: { id: true },
    });
    userNone = await raw.user.create({
      data: { email: 'none@example.test', hashedPassword: 'x' },
      select: { id: true },
    });
    await raw.tenantMembership.create({
      data: { tenantId: t1.id, userId: userSingle.id, status: 'active' },
    });
    await raw.tenantMembership.createMany({
      data: [
        { tenantId: t1.id, userId: userMulti.id, status: 'active' },
        { tenantId: t2.id, userId: userMulti.id, status: 'active' },
      ],
    });
  }, 60000);

  afterAll(async () => {
    await raw?.$disconnect();
    if (admin) {
      await dropIsolatedDatabase(admin, database);
      await admin.$disconnect();
    }
  });

  it('(a) fails closed without context and allows explicit runAsSystem bypass', async () => {
    await expectSecurityError(isolated.citizen.findMany(), 'TENANT_CONTEXT_MISSING');
    await expectSecurityError(
      isolated.citizen.create({ data: { phone: '+525500000000' } }),
      'TENANT_CONTEXT_MISSING',
    );
    await expectSecurityError(isolated.aiTool.findMany(), 'TENANT_CONTEXT_MISSING');

    // Global models are not tenant-scoped.
    const tenants = await isolated.tenant.findMany({ select: { id: true } });
    expect(tenants).toHaveLength(2);

    const allCitizens = await runAsSystem(
      () => isolated.citizen.findMany({ select: { id: true } }),
      'test:system-bypass',
    );
    expect(allCitizens.map((c) => c.id)).toEqual(
      expect.arrayContaining([citizenT1.id, citizenT2.id]),
    );
  });

  it('(b) T1 cannot read, update or delete a T2 record by direct ID', async () => {
    const list = await runWithTenant(t1.id, () =>
      isolated.citizen.findMany({ select: { id: true } }),
    );
    expect(list.map((c) => c.id)).toContain(citizenT1.id);
    expect(list.map((c) => c.id)).not.toContain(citizenT2.id);

    await expect(
      runWithTenant(t1.id, () => isolated.citizen.findUnique({ where: { id: citizenT2.id } })),
    ).resolves.toBeNull();

    await expect(
      runWithTenant(t1.id, () =>
        isolated.citizen.findUniqueOrThrow({ where: { id: citizenT2.id } }),
      ),
    ).rejects.toThrow();

    await expect(
      runWithTenant(t1.id, () =>
        isolated.citizen.update({
          where: { id: citizenT2.id },
          data: { name: 'hacked' },
        }),
      ),
    ).rejects.toThrow();

    const updatedMany = await runWithTenant(t1.id, () =>
      isolated.citizen.updateMany({
        where: { id: citizenT2.id },
        data: { name: 'hacked-many' },
      }),
    );
    expect(updatedMany.count).toBe(0);

    await expect(
      runWithTenant(t1.id, () => isolated.citizen.delete({ where: { id: citizenT2.id } })),
    ).rejects.toThrow();

    const untouched = await raw.citizen.findUniqueOrThrow({ where: { id: citizenT2.id } });
    expect(untouched.name).toBe('Citizen T2');
    expect(untouched.tenantId).toBe(t2.id);

    await expectSecurityError(
      runWithTenant(t1.id, () => isolated.citizen.findMany({ where: { tenantId: t2.id } })),
      'TENANT_ISOLATION_VIOLATION',
    );
  });

  it('(c) creating with tenantId T2 inside T1 throws; omitted tenantId is injected', async () => {
    await expectSecurityError(
      runWithTenant(t1.id, () =>
        isolated.citizen.create({
          data: { tenantId: t2.id, phone: '+525500009991' },
        }),
      ),
      'TENANT_ISOLATION_VIOLATION',
    );
    expect(await raw.citizen.count({ where: { phone: '+525500009991' } })).toBe(0);

    const created = await runWithTenant(t1.id, () =>
      isolated.citizen.create({ data: { phone: '+525500009992' } }),
    );
    expect(created.tenantId).toBe(t1.id);

    const many = await runWithTenant(t1.id, () =>
      isolated.citizen.createMany({ data: [{ phone: '+525500009993' }] }),
    );
    expect(many.count).toBe(1);
    expect(await raw.citizen.count({ where: { tenantId: t1.id, phone: '+525500009993' } })).toBe(1);

    await expectSecurityError(
      runWithTenant(t1.id, () =>
        isolated.citizen.createMany({
          data: [{ tenantId: t2.id, phone: '+525500009994' }],
        }),
      ),
      'TENANT_ISOLATION_VIOLATION',
    );

    await expectSecurityError(
      runWithTenant(t1.id, () =>
        isolated.citizen.upsert({
          where: { id: randomUUID() },
          create: { tenantId: t2.id, phone: '+525500009995' },
          update: { name: 'nope' },
        }),
      ),
      'TENANT_ISOLATION_VIOLATION',
    );

    const upserted = await runWithTenant(t1.id, () =>
      isolated.citizen.upsert({
        where: { id: randomUUID() },
        create: { phone: '+525500009996' },
        update: { name: 'unused' },
      }),
    );
    expect(upserted.tenantId).toBe(t1.id);
  });

  it('(d) ai_tools in T1 returns T1 + global (null), never T2; audit_logs behaves hybrid too', async () => {
    const tools = await runWithTenant(t1.id, () =>
      isolated.aiTool.findMany({ select: { id: true, name: true, tenantId: true } }),
    );
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(['global-tool', 't1-tool']);
    expect(tools.every((t) => t.tenantId === t1.id || t.tenantId === null)).toBe(true);
    expect(tools.some((t) => t.tenantId === t2.id)).toBe(false);

    await expect(
      runWithTenant(t1.id, () => isolated.aiTool.findUnique({ where: { id: toolT2.id } })),
    ).resolves.toBeNull();
    await expect(runWithTenant(t1.id, () => isolated.aiTool.count())).resolves.toBe(2);

    await expectSecurityError(
      runWithTenant(t1.id, () => isolated.aiTool.findMany({ where: { tenantId: t2.id } })),
      'TENANT_ISOLATION_VIOLATION',
    );

    // Tenant context cannot update or create global tools.
    await expect(
      runWithTenant(t1.id, () =>
        isolated.aiTool.update({
          where: { id: toolGlobal.id },
          data: { description: 'hacked' },
        }),
      ),
    ).rejects.toThrow();
    const globalAfter = await raw.aiTool.findUniqueOrThrow({ where: { id: toolGlobal.id } });
    expect(globalAfter.description).toBe('global');

    await expectSecurityError(
      runWithTenant(t1.id, () =>
        isolated.aiTool.create({
          data: { name: 'global-2', description: 'x', kind: 'internal', tenantId: null },
        }),
      ),
      'TENANT_ISOLATION_VIOLATION',
    );

    const createdTool = await runWithTenant(t1.id, () =>
      isolated.aiTool.create({
        data: { name: 't1-created', description: 'x', kind: 'external' },
      }),
    );
    expect(createdTool.tenantId).toBe(t1.id);

    const logs = await runWithTenant(t1.id, () =>
      isolated.auditLog.findMany({ select: { action: true, tenantId: true } }),
    );
    expect(logs.map((l) => l.action).sort()).toEqual(['test.global', 'test.t1']);
    expect(logs.some((l) => l.tenantId === t2.id)).toBe(false);
  });

  it('resolves tenant from header, claim and active membership; webhook helper uses runAsSystem', async () => {
    await expect(
      resolveTenantForRequest(resolverClient, {
        userId: userSingle.id,
        headerTenantId: t1.id,
      }),
    ).resolves.toEqual({ tenantId: t1.id, source: 'header' });

    await expect(
      resolveTenantForRequest(resolverClient, { userId: userSingle.id }),
    ).resolves.toEqual({ tenantId: t1.id, source: 'membership' });

    await expectSecurityError(
      resolveTenantForRequest(resolverClient, {
        userId: userSingle.id,
        headerTenantId: t2.id,
      }),
      'TENANT_ACCESS_DENIED',
    );

    await expectSecurityError(
      resolveTenantForRequest(resolverClient, { userId: userMulti.id }),
      'TENANT_AMBIGUOUS',
    );

    await expectSecurityError(
      resolveTenantForRequest(resolverClient, { userId: userNone.id }),
      'TENANT_REQUIRED',
    );

    await expect(
      resolveTenantForRequest(
        resolverClient,
        { userId: userNone.id },
        { allowDefaultTenantFallback: true, defaultTenantSlug: 'default' },
      ),
    ).resolves.toEqual({ tenantId: t1.id, source: 'default-fallback' });

    await expect(
      resolveTenantByCommunicationLine(resolverClient, 'whatsapp', lineT1.externalIdentifier),
    ).resolves.toBe(t1.id);
    await expect(
      resolveTenantByCommunicationLine(resolverClient, 'whatsapp', '999999999999999'),
    ).resolves.toBeNull();
  });

  it('middleware runs the request inside runWithTenant and isolates queries', async () => {
    const app = createTestApp((_app, router) => {
      router.use((req, _res, next) => {
        const requestedUser = req.headers['x-test-user'];
        const userId = typeof requestedUser === 'string' ? requestedUser : userSingle.id;
        const user: AuthenticatedUser = {
          id: userId,
          email: 'test@example.test',
          fullName: 'Test User',
          roles: ['SUPER_ADMIN'],
        };
        req.user = user;
        next();
      });
      router.use(createTenantContextMiddleware(resolverClient));
      router.get('/whoami', (req, res) => {
        void (async () => {
          const citizens = await isolated.citizen.findMany({ select: { id: true } });
          res.json({
            tenantId: getCurrentTenantId(),
            reqTenantId: req.tenantId,
            citizenIds: citizens.map((c) => c.id),
          });
        })();
      });
    });

    const single = await request(app)
      .get('/whoami')
      .set('X-Tenant-Id', t1.id)
      .set('X-Test-User', userSingle.id);
    expect(single.status).toBe(200);
    expect(single.body.tenantId).toBe(t1.id);
    expect(single.body.reqTenantId).toBe(t1.id);
    expect(single.body.citizenIds).toContain(citizenT1.id);
    expect(single.body.citizenIds).not.toContain(citizenT2.id);

    const multiT2 = await request(app)
      .get('/whoami')
      .set('X-Tenant-Id', t2.id)
      .set('X-Test-User', userMulti.id);
    expect(multiT2.status).toBe(200);
    expect(multiT2.body.tenantId).toBe(t2.id);
    expect(multiT2.body.citizenIds).toContain(citizenT2.id);
    expect(multiT2.body.citizenIds).not.toContain(citizenT1.id);

    const denied = await request(app).get('/whoami').set('X-Test-User', userNone.id);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('TENANT_REQUIRED');
  });
});
