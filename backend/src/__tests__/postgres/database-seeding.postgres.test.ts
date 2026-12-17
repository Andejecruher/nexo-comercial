import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { CatalogService } from '../../services/catalog/catalog.service';
import type { PrismaService } from '../../services/prisma.service';
import { createCommercialCapabilityGate } from '../../services/billing/commercial-access';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { InventoryService } from '../../services/inventory/inventory.service';
import { seedStorage } from '../../../prisma/seed/catalog';
import { seedId, userEmail } from '../../../prisma/seed/dataset';
import { runSeed } from '../../../prisma/seed';

describe('local database seed profiles on PostgreSQL', () => {
  const database = `nexo_seed_${randomUUID().replace(/-/g, '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let created = false;
  let settings: NodeJS.ProcessEnv;
  let directory: string;

  beforeAll(async () => {
    const base = new URL(process.env.DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
      throw new Error('The seed integration suite requires the local PostgreSQL runner.');
    }
    if (base.hostname === 'localhost') base.hostname = '127.0.0.1';
    base.search = '';
    admin = new PrismaClient({ datasourceUrl: base.href });
    // The identifier comes exclusively from randomUUID above.
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    created = true;
    base.pathname = `/${database}`;
    db = new PrismaClient({ datasourceUrl: base.href });
    directory = await mkdtemp(path.join(tmpdir(), 'nexo-seed-'));
    settings = {
      NODE_ENV: 'test', DATABASE_URL: base.href, NEXO_SEED_DATABASE: database,
      NEXO_SEED_ALLOW_CORE: '1', NEXO_SEED_ALLOW_DEMO: '1',
      NEXO_SEED_ADMIN_EMAIL: userEmail('test.platform'),
      NEXO_SEED_ADMIN_PASSWORD: randomUUID(),
      NEXO_SEED_OWNER_PASSWORD: randomUUID(),
      NEXO_SEED_MEMBER_PASSWORD: randomUUID(),
      TENANT_OUTBOUND_MESSAGING_ENABLED: 'false',
      TENANT_PRIVATE_AI_EXECUTION_ENABLED: 'false',
      TENANT_WORKFLOW_EXECUTION_ENABLED: 'false',
      CATALOG_IMAGE_LOCAL_DIR: path.join(directory, 'images'),
    };
    execFileSync(process.execPath, [
      require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema',
      path.resolve(__dirname, '../../../prisma/schema.prisma'),
    ], { env: { ...process.env, DATABASE_URL: base.href }, stdio: 'pipe' });
  });

  afterAll(async () => {
    await db?.$disconnect();
    try {
      if (created) await admin.$executeRawUnsafe(`DROP DATABASE "${database}" WITH (FORCE)`);
    } finally {
      await admin?.$disconnect();
    }
  });

  async function snapshot() {
    const rows = await Promise.all([
      db.user.findMany({ orderBy: { id: 'asc' }, select: { id: true, hashedPassword: true, fullName: true, isActive: true } }),
      db.tenant.findMany({ orderBy: { id: 'asc' } }),
      db.tenantMembership.findMany({ orderBy: { id: 'asc' } }),
      db.tenantRole.findMany({ orderBy: { id: 'asc' } }),
      db.subscription.findMany({ orderBy: { id: 'asc' } }),
      db.checkoutSession.findMany({ orderBy: { id: 'asc' } }),
      db.paymentEvent.findMany({ orderBy: { id: 'asc' } }),
      db.billingInvoice.findMany({ orderBy: { id: 'asc' } }),
      db.planVersion.findMany({ orderBy: { id: 'asc' } }),
      db.inventoryMovement.findMany({ orderBy: { id: 'asc' } }),
      db.inventoryBalance.findMany({ orderBy: { id: 'asc' } }),
      db.catalogItem.findMany({ orderBy: { id: 'asc' } }),
      db.catalogImage.findMany({ orderBy: { id: 'asc' } }),
      db.message.count(), db.citizen.count(), db.managedTemplate.count(), db.wabaOwnership.count(),
    ]);
    return createHash('sha256').update(JSON.stringify(rows, (_, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    )).digest('hex');
  }

  it('rejects production, non-local, unmarked, wrong-name and unopted destinations before writes', async () => {
    await expect(runSeed('all', { ...settings, NODE_ENV: 'production' })).rejects.toThrow('requires NODE_ENV');
    await expect(runSeed('demo', { ...settings, DATABASE_URL: settings.DATABASE_URL!.replace('127.0.0.1', 'remote.example.test') })).rejects.toThrow('Unauthorized destination');
    await expect(runSeed('all', { ...settings, NEXO_SEED_DATABASE: 'nexo_saas_local' })).rejects.toThrow('Unauthorized destination');
    await expect(runSeed('all', { ...settings, NEXO_SEED_ALLOW_CORE: '0' })).rejects.toThrow('NEXO_SEED_ALLOW_CORE');
    await expect(runSeed('demo', { ...settings, NEXO_SEED_ALLOW_DEMO: '0' })).rejects.toThrow('NEXO_SEED_ALLOW_DEMO');
    await expect(runSeed('scenarios', { ...settings, TENANT_OUTBOUND_MESSAGING_ENABLED: 'true' })).rejects.toThrow('must be explicitly false');
    await expect(runSeed('core', settings)).rejects.toThrow('must mark the dedicated');
    expect(await db.tenant.count()).toBe(0);
    expect(await db.user.count()).toBe(0);
  });

  it('applies core, scenarios and demo, recovers a partial run, and preserves manually changed fixtures across replays', async () => {
    const provider = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('External effects forbidden in seed'));
    try {
      await admin.$executeRawUnsafe(`COMMENT ON DATABASE "${database}" IS 'nexo:seed:local:v1'`);
      const [migrations] = await db.$queryRaw<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      `;
      expect(migrations!.count).toBeGreaterThanOrEqual(112);
      await runSeed('test', settings);
      expect(await db.user.count()).toBe(0);
      await runSeed('core', settings);
      expect(await db.tenantCapability.count()).toBe(0);
      expect(await db.providerOperationCatalog.count()).toBeGreaterThan(0);
      expect(await db.providerOperationCatalog.count({ where: { availability: { not: 'blocked' } } })).toBe(0);

      await runSeed('scenarios', settings);
      expect(await db.tenant.count()).toBe(2);
      const legacy = await db.tenant.create({ data: {
        slug: 'nexo-demo-beta', name: 'Previously edited Beta', contactEmail: userEmail('historical'),
        timezone: 'America/Mexico_City', currency: 'MXN', status: 'active', legacyCommercialExempt: false,
        subscription: { create: {
          planVersionId: seedId('plan-version', 'basic'), planPriceId: seedId('plan-price', 'basic'),
          status: 'expired', currentPeriodStart: new Date('2025-01-01'), currentPeriodEnd: new Date('2025-02-01'),
        } },
      }, include: { subscription: true } });
      const blockedPath = path.join(directory, 'not-a-directory');
      await writeFile(blockedPath, 'test failure');
      await expect(runSeed('demo', { ...settings, CATALOG_IMAGE_LOCAL_DIR: blockedPath })).rejects.toThrow();
      expect(await db.inventoryMovement.count({ where: { tenantId: seedId('tenant', 'alfa') } })).toBe(150);
      expect(await db.catalogItem.count()).toBe(0);
      await Promise.all([runSeed('demo', settings), runSeed('all', settings)]);
      await runSeed('verify', settings);

      const alfa = seedId('tenant', 'alfa');
      const beta = seedId('tenant', 'beta');
      expect(await db.tenant.findUnique({ where: { id: legacy.id }, include: { subscription: true } })).toEqual(legacy);
      expect(await db.tenant.findUnique({ where: { id: beta } })).toMatchObject({ slug: 'nexo-demo-beta-local', status: 'active' });
      const contacts = await db.citizen.findMany({
        where: { id: { in: [seedId('citizen', 'alfa', 0), seedId('citizen', 'beta', 0)] } },
      });
      expect(contacts).toHaveLength(2);
      expect(contacts[0]?.phone).toBe(contacts[1]?.phone);
      expect(contacts[0]?.tenantId).not.toBe(contacts[1]?.tenantId);
      const service = new InventoryService(db as PrismaService);
      await expect(service.getProduct(beta, seedId('product', 'alfa', 0))).rejects.toMatchObject({ statusCode: 404 });
      const gate = createCommercialCapabilityGate(db);
      const capabilities = new TenantCapabilityService(db as PrismaService, {}, gate);
      const catalog = new CatalogService(db as PrismaService, seedStorage(settings), capabilities);
      const productSlug = 'demo-item-27';
      expect((await catalog.getPublicItem('nexo-demo-alfa', productSlug)).availability).toBe('out_of_stock');
      await service.registerMovement(alfa, seedId('user', 'owner.alfa'), {
        type: 'input', items: [{ warehouseId: seedId('warehouse', 'alfa', 2), variantId: seedId('variant', 'alfa', 26, 0), quantity: '1.250' }],
      }, 'manual-test-input');
      expect((await catalog.getPublicItem('nexo-demo-alfa', productSlug)).availability).toBe('available');
      await catalog.unpublishItem(alfa, seedId('user', 'owner.alfa'), seedId('catalog-item', 'alfa', 0));
      await db.user.update({ where: { id: seedId('user', 'owner.alfa') }, data: { fullName: 'Manual test edit' } });
      const stable = await snapshot();
      const changedPasswords = { ...settings, NEXO_SEED_OWNER_PASSWORD: randomUUID(), NEXO_SEED_ADMIN_PASSWORD: randomUUID() };
      await runSeed('all', changedPasswords);
      await runSeed('all', changedPasswords);
      await runSeed('verify', settings);
      expect(await snapshot()).toBe(stable);
      expect(await db.tenantCapability.count({ where: { tenantId: alfa, source: 'plan', enabled: true,
        capability: { in: ['inventory', 'catalog'] } } })).toBe(2);
      expect(await db.campaignExecution.count()).toBe(0);
      expect(await db.outboxEvent.count()).toBe(0);
      expect(provider).not.toHaveBeenCalled();
    } finally {
      provider.mockRestore();
    }
  });
});
