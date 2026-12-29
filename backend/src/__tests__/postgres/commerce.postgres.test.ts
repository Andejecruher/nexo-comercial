import request from 'supertest';
import { createTestApp } from '../setup/test-app';
import { createCommerceRouter } from '../../routes/commerce.routes';
import type { PrismaService } from '../../services/prisma.service';
import { signAccessToken } from '../../utils/token.util';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { tenantIsolationExtension } from '../../database/prisma-tenant.extension';
import { runWithTenant } from '../../database/tenant-context';
import { UserRepository } from '../../repositories/user.repository';
import { CommerceService } from '../../services/commerce/commerce.service';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import { grantTestCommercePermissions } from './support/commerce-permissions';
import { createPostgresTestTenant } from './support/test-tenant';

describe('Núcleo comercial en PostgreSQL', () => {
  const database = 'commerce_' + randomUUID().replaceAll('-', '');
  const admin = new PrismaClient();
  let db: PrismaClient;
  let service: CommerceService;
  let tenant: string;
  let other: string;
  let actor: string;
  let contactId: string;
  const createProduct = (price: string, stock: number, trackInventory = true) =>
    service.createProduct(
      { sku: randomUUID(), name: 'Artículo', price, stock, trackInventory },
      actor,
    );
  beforeAll(async () => {
    const url = await migrateIsolatedDatabase(admin, database);
    db = new PrismaClient({ datasourceUrl: url.toString() });
    service = new CommerceService(db.$extends(tenantIsolationExtension) as unknown as PrismaClient);
    tenant = (await createPostgresTestTenant(db, 'commerce')).id;
    other = (await createPostgresTestTenant(db, 'commerce')).id;
    actor = (
      await db.user.create({ data: { email: 'commerce@example.test', hashedPassword: 'test' } })
    ).id;
    await db.tenantMembership.create({ data: { tenantId: tenant, userId: actor } });
    contactId = (await runWithTenant(tenant, () => service.createContact({ name: 'María' }))).id;
  }, 90000);
  afterAll(async () => {
    await db?.$disconnect();
    await dropIsolatedDatabase(admin, database);
    await admin.$disconnect();
  });

  it('protege el API y normaliza validación, conflicto, recurso ausente y soft delete', async () => {
    const app = createTestApp((app) => {
      app.use(
        '/commerce',
        createCommerceRouter(db.$extends(tenantIsolationExtension) as unknown as PrismaService),
      );
    });
    const user = { id: actor, email: 'commerce@example.test', fullName: null };
    const bearer = 'Bearer ' + signAccessToken({ ...user, roles: ['COORDINADOR'] });
    await request(app).get('/commerce/products').expect(401);
    await request(app)
      .get('/commerce/products')
      .set('Authorization', 'Bearer ' + signAccessToken({ ...user, roles: [] }))
      .expect(403);
    await request(app)
      .get('/commerce/products')
      .set('Authorization', bearer)
      .set('X-Tenant-Id', other)
      .expect(403);
    const payload = { sku: randomUUID(), name: 'Venta', price: '5.20' };
    await grantTestCommercePermissions(db, other, actor, ['inventario.view', 'inventario.create']);
    await request(app).get('/commerce/products').set('Authorization', bearer).expect(403);
    await grantTestCommercePermissions(db, tenant, actor, ['inventario.view']);
    await request(app).get('/commerce/products').set('Authorization', bearer).expect(200);
    await request(app)
      .post('/commerce/products')
      .set('Authorization', bearer)
      .send(payload)
      .expect(403);
    await grantTestCommercePermissions(db, tenant, actor, [
      'inventario.create',
      'inventario.delete',
    ]);
    await request(app)
      .post('/commerce/products')
      .set('Authorization', bearer)
      .send({ ...payload, price: -1 })
      .expect(400);
    const response = await request(app)
      .post('/commerce/products')
      .set('Authorization', bearer)
      .send(payload)
      .expect(201);
    expect(response.body).toMatchObject({
      success: true,
      data: { tenantId: tenant, price: '5.2' },
    });
    await request(app)
      .post('/commerce/products')
      .set('Authorization', bearer)
      .send(payload)
      .expect(409);
    const path = '/commerce/products/' + String(response.body.data.id);
    await request(app).delete(path).set('Authorization', bearer).expect(200);
    await request(app).get(path).set('Authorization', bearer).expect(404);
  });

  it('mantiene búsquedas actualizadas y archiva contactos y productos', () =>
    runWithTenant(tenant, async () => {
      const c = await service.createContact({
        name: 'Cliente',
        customFields: { label: ['Oriente'] },
      });
      expect(await service.listContacts({ q: 'oriente' })).toHaveLength(1);
      await service.updateContact(c.id, { customFields: { city: 'Poniente' } });
      expect(await service.listContacts({ q: 'oriente' })).toHaveLength(0);
      expect(await service.getContact(c.id)).toHaveProperty(
        'searchText',
        expect.stringContaining('Poniente'),
      );
      await service.deleteContact(c.id);
      expect(await service.listContacts({ q: 'Poniente' })).toHaveLength(0);
      const p = await createProduct('2.05', 0);
      await service.updateProduct(p.id, { customFields: { zone: 'Sur oeste' } });
      expect(await service.listProducts({ q: 'sur oeste' })).toHaveLength(1);
      expect(await service.listProducts({ q: 'oeste sur' })).toHaveLength(1);
      expect(await service.listProducts({ q: 'oest' })).toHaveLength(1);
      expect(await service.listProducts({ q: '%' })).toHaveLength(0);
      await service.deleteProduct(p.id);
      await expect(service.getProduct(p.id)).rejects.toMatchObject({ code: 'P2025' });
    }));

  it('ignora precios enviados, calcula importes exactos y cancela una sola vez usando movimientos originales', () =>
    runWithTenant(tenant, async () => {
      const p = await createProduct('10.15', 8);
      const s = await createProduct('0.10', 0, false);
      const order = await service.createOrder(
        {
          contactId,
          items: [
            { productId: p.id, quantity: 2, unitPrice: '0.01' },
            { productId: s.id, quantity: 3 },
          ],
        },
        actor,
      );
      expect(order.total.toFixed(2)).toBe('20.60');
      expect((await service.getProduct(p.id)).stock).toBe(6);
      expect(await service.listMovements(s.id)).toHaveLength(0);
      await service.updateProduct(p.id, { trackInventory: false });
      await service.updateProduct(s.id, { trackInventory: true });
      await service.deleteProduct(p.id);
      await Promise.all([
        service.cancelOrder(order.id, actor),
        service.cancelOrder(order.id, actor),
      ]);
      expect(
        (await db.product.findUniqueOrThrow({ where: { tenantId: tenant, id: p.id } })).stock,
      ).toBe(8);
      expect((await service.getProduct(s.id)).stock).toBe(0);
      expect(
        await db.stockMovement.count({
          where: { tenantId: tenant, orderId: order.id, reason: 'cancellation' },
        }),
      ).toBe(1);
      expect((await service.getOrder(order.id)).items).toHaveLength(2);
      expect(await service.listOrders({ status: 'cancelled' })).toHaveLength(1);
    }));

  it('revierte todo el pedido al faltar stock en el segundo producto', () =>
    runWithTenant(tenant, async () => {
      const products = [await createProduct('2', 3), await createProduct('3', 3)].sort((a, b) =>
        a.id.localeCompare(b.id),
      );
      const before = await service.listOrders();
      await expect(
        service.createOrder(
          { contactId, items: products.map((p, i) => ({ productId: p.id, quantity: i ? 4 : 2 })) },
          actor,
        ),
      ).rejects.toThrow('Stock insuficiente');
      expect(await service.listOrders()).toHaveLength(before.length);
      for (const p of products) {
        expect(await service.listMovements(p.id)).toHaveLength(1);
        expect((await service.getProduct(p.id)).stock).toBe(3);
      }
    }));

  it('serializa ventas concurrentes y ajustes sin inventario negativo', () =>
    runWithTenant(tenant, async () => {
      const p = await createProduct('2', 1);
      const makeSale = () =>
        service.createOrder({ contactId, items: [{ productId: p.id, quantity: 1 }] }, actor);
      const results = await Promise.allSettled([makeSale(), makeSale()]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await service.getProduct(p.id)).stock).toBe(0);
      await expect(
        service.adjustStock({ productId: p.id, delta: -1, reason: 'manual_adjustment' }, actor),
      ).rejects.toThrow('Stock insuficiente');
      await service.adjustStock({ productId: p.id, delta: 3, reason: 'restock' }, actor);
      expect((await service.getProduct(p.id)).stock).toBe(3);
    }));

  it('aísla consultas, mutaciones, referencias y actores entre tenants', async () => {
    const p = await runWithTenant(tenant, () => createProduct('4', 1));
    const foreign = await runWithTenant(other, () => service.createContact({ name: 'Ajeno' }));
    await runWithTenant(other, async () => {
      expect(await service.listProducts()).toHaveLength(0);
      await expect(
        service.adjustStock({ productId: p.id, delta: 1, reason: 'restock' }, actor),
      ).rejects.toThrow('Producto no encontrado');
      await expect(
        service.createOrder(
          { contactId: foreign.id, items: [{ productId: p.id, quantity: 1 }] },
          actor,
        ),
      ).rejects.toThrow('Producto no encontrado');
    });
    await runWithTenant(tenant, async () => {
      await expect(
        service.createOrder(
          { contactId: foreign.id, items: [{ productId: p.id, quantity: 1 }] },
          actor,
        ),
      ).rejects.toThrow('Contacto no encontrado');
      await expect(
        db.order.create({
          data: { tenantId: tenant, contactId: foreign.id, subtotal: 0, total: 0 },
        }),
      ).rejects.toMatchObject({ code: 'P2003' });
      await expect(
        service.adjustStock({ productId: p.id, delta: 1, reason: 'restock' }, randomUUID()),
      ).rejects.toMatchObject({ code: 'P2003' });
      expect((await service.getProduct(p.id)).stock).toBe(1);
    });
  });

  it('conserva el actor histórico al retirar su membresía y rechaza nuevos ajustes', async () => {
    const operator = await db.user.create({
      data: { email: 'former-operator@example.test', hashedPassword: 'test' },
    });
    await db.tenantMembership.createMany({
      data: [tenant, other].map((tenantId) => ({ tenantId, userId: operator.id })),
    });
    const users = new UserRepository(
      db.$extends(tenantIsolationExtension) as unknown as PrismaService,
    );

    await runWithTenant(tenant, async () => {
      const product = await createProduct('4', 0);
      const adjustment = { productId: product.id, delta: 2, reason: 'restock' };
      await service.adjustStock(adjustment, operator.id);
      await users.removeUserFromTenant(operator.id);

      expect(await service.listMovements(product.id)).toMatchObject([
        { createdBy: operator.id, delta: 2 },
      ]);
      await expect(service.adjustStock(adjustment, operator.id)).rejects.toMatchObject({
        code: 'P2003',
      });
      expect((await service.getProduct(product.id)).stock).toBe(2);
    });
  });
});
