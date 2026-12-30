import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import request from 'supertest';
import { createCommerceToolRegistry } from '../../ai/registry/commerce-tool.registry';
import { tenantIsolationExtension } from '../../database/prisma-tenant.extension';
import { runWithTenant } from '../../database/tenant-context';
import { createCommerceRouter } from '../../routes/commerce.routes';
import { BoardsService } from '../../services/boards/boards.service';
import { CommerceService } from '../../services/commerce/commerce.service';
import type { PrismaService } from '../../services/prisma.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import { grantTestCommercePermissions } from './support/commerce-permissions';
import { createPostgresTestTenant } from './support/test-tenant';

describe('Tableros dinámicos en PostgreSQL', () => {
  const database = 'boards_' + randomUUID().replaceAll('-', '');
  const admin = new PrismaClient();
  let db: PrismaClient;
  let scoped: PrismaClient;
  let boards: BoardsService;
  let commerce: CommerceService;
  let tenant: string;
  let other: string;
  let actor: string;

  beforeAll(async () => {
    const url = await migrateIsolatedDatabase(admin, database);
    db = new PrismaClient({ datasourceUrl: url.toString() });
    scoped = db.$extends(tenantIsolationExtension) as unknown as PrismaClient;
    boards = new BoardsService(scoped);
    commerce = new CommerceService(scoped);
    tenant = (await createPostgresTestTenant(db, 'boards')).id;
    other = (await createPostgresTestTenant(db, 'boards')).id;
    actor = (
      await db.user.create({
        data: { email: 'boards@example.test', hashedPassword: 'test' },
      })
    ).id;
    await db.tenantMembership.create({ data: { tenantId: tenant, userId: actor } });
  }, 90000);

  afterAll(async () => {
    await db?.$disconnect();
    await dropIsolatedDatabase(admin, database);
    await admin.$disconnect();
  });

  it('aplica auth y tenant, expone el esquema, administra columnas y archiva la jerarquía', async () => {
    const app = createTestApp((app) => {
      app.use('/commerce', createCommerceRouter(scoped as PrismaService));
    });
    const origin = '/commerce/boards';
    const bearer =
      'Bearer ' +
      signAccessToken({
        id: actor,
        email: 'boards@example.test',
        fullName: null,
        roles: ['COORDINADOR'],
      });
    const auth = (verb: 'get' | 'post' | 'patch' | 'delete', path: string) =>
      request(app)[verb](path).set('Authorization', bearer);
    await auth('get', origin).expect(403);
    await grantTestCommercePermissions(db, tenant, actor, [
      'tableros.view',
      'tableros.create',
      'tableros.update',
      'tableros.delete',
    ]);
    await request(app).get(origin).expect(401);
    await auth('get', origin).set('X-Tenant-Id', other).expect(403);

    const created = await auth('post', origin)
      .send({ name: 'Oportunidades', icon: 'folder' })
      .expect(201);
    const boardId = created.body.data.id as string;
    const board = origin + '/' + boardId;
    await auth('get', origin).expect(({ body }) => expect(body.data).toHaveLength(1));
    await auth('patch', board).send({ name: 'Ventas', icon: null }).expect(200);
    const c1 = await auth('post', board + '/columns')
      .send({ name: 'Texto', type: 'text' })
      .expect(201);
    const c2 = await auth('post', board + '/columns')
      .send({ name: 'Fecha', type: 'date' })
      .expect(201);
    const column1 = c1.body.data.id as string;
    const column2 = c2.body.data.id as string;
    await auth('patch', board + '/columns/reorder')
      .send({ columnIds: [column2, column2] })
      .expect(400);
    await auth('patch', board + '/columns/reorder')
      .send({ columnIds: [column2, column1] })
      .expect(200);
    await auth('patch', board + '/columns/' + column1)
      .send({ name: 'Etiqueta' })
      .expect(200);
    await auth('get', board)
      .expect(200)
      .expect(({ body }) => {
        expect(body.data.board).toMatchObject({ name: 'Ventas', icon: null, tenantId: tenant });
        expect(body.data.columns.map((column: { id: string }) => column.id)).toEqual([
          column2,
          column1,
        ]);
      });
    const createdItem = await auth('post', board + '/items')
      .send({
        title: 'Fila',
        values: { [column1]: 'Oeste' },
      })
      .expect(201);
    const itemId = createdItem.body.data.id as string;
    await auth('patch', board + '/items/' + itemId)
      .send({ values: { [column2]: '2024-02-29' } })
      .expect(200);
    await auth('post', board + '/items/search')
      .send({ q: 'Oeste' })
      .expect(200)
      .expect(({ body }) => expect(body.data).toMatchObject({ total: 1 }));
    await auth('delete', board + '/columns/' + column1).expect(200);
    await auth('post', board + '/items/search')
      .send({ q: 'Oeste' })
      .expect(200)
      .expect(({ body }) => expect(body.data).toEqual({ items: [], total: 0 }));
    await auth('delete', board + '/items/' + itemId).expect(200);
    await auth('patch', board + '/items/' + itemId)
      .send({ title: 'Otro' })
      .expect(404);
    const second = await auth('post', board + '/items')
      .send({ title: 'Segunda fila' })
      .expect(201);
    await auth('delete', board).expect(200);
    await auth('get', board).expect(404);
    await auth('post', board + '/items/search')
      .send({})
      .expect(404);
    expect(
      await db.boardColumn.count({
        where: { boardId, tenantId: tenant, deletedAt: { not: null } },
      }),
    ).toBe(2);
    expect(
      await db.boardItem.findFirst({ where: { id: second.body.data.id, tenantId: tenant } }),
    ).toHaveProperty('deletedAt', expect.any(Date));
  });

  it('valida los seis tipos, claves, requerido, nulidad y cambios de esquema', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Validación' });
      const create = (name: string, type: string, config?: unknown, isRequired = false) =>
        boards.createColumn(board.id, { name, type, config, isRequired });
      const number = await create('Total', 'number');
      const date = await create('Fecha', 'date');
      const bool = await create('Pagado', 'boolean');
      const text = await create('Cliente', 'text', undefined, true);
      const status = await create('Estado', 'status', { options: [{ label: 'Abierto' }] });
      const relation = await create('Persona', 'relation', { target_entity: 'contacts' });
      const contact = await commerce.createContact({ name: 'Carla' });
      const values = {
        [text.id]: 'Nexo',
        [date.id]: '2024-02-29',
        [number.id]: 0,
        [bool.id]: false,
        [status.id]: 'Abierto',
        [relation.id]: contact.id,
      };
      const createWith = async (patch: Record<string, unknown>) =>
        boards.createItem(board.id, { title: 'Primera', values: { ...values, ...patch } });

      for (const invalid of [
        { [number.id]: '0' },
        { [date.id]: '2023-02-29' },
        { [date.id]: '0000-01-01' },
        { [bool.id]: 0 },
        { [text.id]: '  ' },
        { [text.id]: 1 },
        { [status.id]: 'Desconocido' },
        { [randomUUID()]: true },
        { [relation.id]: 'Carla' },
        { [bool.id]: null },
      ]) {
        await expect(createWith(invalid)).rejects.toMatchObject({ statusCode: 400 });
      }
      const item = await createWith({});
      expect(item.values).toEqual(values);
      await expect(
        boards.updateItem(board.id, item.id, { values: { [text.id]: null } }),
      ).rejects.toMatchObject({ statusCode: 400 });
      await expect(
        boards.updateItem(board.id, item.id, { values: { [randomUUID()]: null } }),
      ).rejects.toMatchObject({ statusCode: 400 });
      await expect(
        boards.updateColumn(board.id, status.id, {
          config: { options: [{ label: 'Cerrado' }] },
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
      await expect(
        boards.updateColumn(board.id, number.id, { type: 'date' }),
      ).rejects.toMatchObject({ statusCode: 409 });
      await expect(create('Obligatoria', 'text', undefined, true)).rejects.toMatchObject({
        statusCode: 409,
      });
      const required = await create('Obligatoria', 'text');
      await boards.updateItem(board.id, item.id, {
        values: { [required.id]: 'Completo', [bool.id]: null },
      });
      await boards.updateColumn(board.id, required.id, { isRequired: true });
      expect((await boards.listItems(board.id)).items[0].values).toEqual({
        ...Object.fromEntries(Object.entries(values).filter(([column]) => column !== bool.id)),
        [required.id]: 'Completo',
      });
    }));

  it('filtra con tipos y parámetros, combina q y filtros y pagina resultados', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Filtros' });
      const punctuation = "O'Reilly [%] (_)";
      const amount = await boards.createColumn(board.id, { name: "Importe ' --", type: 'number' });
      const label = await boards.createColumn(board.id, { name: punctuation, type: 'text' });
      const status = await boards.createColumn(board.id, {
        name: 'Estado',
        type: 'status',
        config: { options: [{ label: punctuation }, { label: 'Pendiente' }] },
      });
      const date = await boards.createColumn(board.id, { name: 'Fecha', type: 'date' });
      const flag = await boards.createColumn(board.id, { name: 'Activo', type: 'boolean' });
      const main = await boards.createItem(board.id, {
        title: 'Zona comercial',
        values: {
          [amount.id]: 14.25,
          [label.id]: punctuation,
          [status.id]: punctuation,
          [date.id]: '2024-02-29',
          [flag.id]: false,
        },
      });
      const second = await boards.createItem(board.id, {
        title: 'Otra zona',
        values: {
          [amount.id]: 2,
          [label.id]: 'REILLY',
          [status.id]: 'Pendiente',
          [date.id]: '2024-01-01',
          [flag.id]: true,
        },
      });
      await boards.createItem(board.id, { title: 'Sin importe' });
      const search = async (filters: object[], q?: string) =>
        boards.listItems(board.id, { filters, q });
      const filter = (column_id: string, operator: string, value: unknown) => ({
        column_id,
        operator,
        value,
      });
      const match = await search(
        [
          filter(amount.id, 'gt', 10),
          filter(amount.id, 'lte', 14.25),
          filter(label.id, 'contains', '[%]'),
          filter(status.id, 'eq', punctuation),
          filter(date.id, 'gte', '2024-02-28'),
          filter(flag.id, 'eq', false),
        ],
        "o'reilly",
      );
      expect(match.items.map((item) => item.id)).toEqual([main.id]);
      expect(
        (await search([filter(status.id, 'neq', punctuation)])).items.map((item) => item.id),
      ).toEqual([second.id]);
      expect(await search([filter(amount.id, 'lt', 0)])).toEqual({ items: [], total: 0 });
      expect(await search([], 'comercial')).toMatchObject({ total: 1, items: [{ id: main.id }] });
      expect(await boards.listItems(board.id, { limit: 1, offset: 1 })).toMatchObject({
        total: 3,
        items: [{ id: second.id }],
      });
      expect(await boards.listItems(board.id, { offset: 50 })).toEqual({ total: 3, items: [] });
      for (const invalid of [
        filter(punctuation, 'eq', 5),
        filter(amount.id, 'eq', '14.25'),
        filter(flag.id, 'gt', true),
        filter(status.id, 'contains', punctuation),
        filter(date.id, 'lte', '0000-01-01'),
      ]) {
        await expect(search([invalid])).rejects.toMatchObject({ statusCode: 400 });
      }
      const otherBoard = await boards.createBoard({ name: 'Otro tablero' });
      const otherColumn = await boards.createColumn(otherBoard.id, {
        name: 'Otra',
        type: 'number',
      });
      await expect(search([filter(otherColumn.id, 'eq', 14.25)])).rejects.toMatchObject({
        statusCode: 400,
      });
      const precise = await boards.createItem(board.id, {
        title: 'Importe exacto',
        values: { [amount.id]: 1234567890123456 },
      });
      expect((await search([filter(amount.id, 'eq', 1234567890123456)])).items).toMatchObject([
        { id: precise.id },
      ]);
      expect((await boards.getBoardSchema(board.id)).columns).toHaveLength(5);
    }));

  it('protege el acceso entre tenants y expande relaciones activas con resúmenes mínimos', async () => {
    const outsider = await runWithTenant(other, () => commerce.createContact({ name: 'Externa' }));
    const boardId = await runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Relaciones' });
      const contact = await commerce.createContact({ name: 'Local', email: 'local@example.test' });
      const product = await commerce.createProduct(
        {
          name: 'Servicio',
          sku: randomUUID(),
          price: '42.50',
          trackInventory: false,
        },
        actor,
      );
      const person = await boards.createColumn(board.id, {
        name: 'Cliente',
        type: 'relation',
        config: { target_entity: 'contacts' },
      });
      const thing = await boards.createColumn(board.id, {
        name: 'Producto',
        type: 'relation',
        config: { target_entity: 'products' },
      });
      await expect(
        boards.createItem(board.id, {
          title: 'Externa',
          values: { [person.id]: outsider.id },
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
      const item = await boards.createItem(board.id, {
        title: 'Local',
        values: { [person.id]: contact.id, [thing.id]: product.id },
      });
      const expanded = await boards.listItems(board.id, { expand_relations: true });
      expect(JSON.parse(JSON.stringify(expanded.items[0]))).toMatchObject({
        relations: {
          [person.id]: { id: contact.id, name: 'Local', email: 'local@example.test' },
          [thing.id]: { id: product.id, name: 'Servicio', price: '42.5' },
        },
      });
      await commerce.deleteContact(contact.id);
      const archived = await boards.listItems(board.id, { expand_relations: true });
      expect(archived.items[0]).toMatchObject({ values: { [person.id]: contact.id } });
      expect(archived.items[0]).not.toHaveProperty(['relations', person.id]);
      await expect(
        boards.updateItem(board.id, item.id, { values: { [person.id]: outsider.id } }),
      ).rejects.toMatchObject({ statusCode: 400 });
      await boards.updateItem(board.id, item.id, { values: { [person.id]: null } });
      return board.id;
    });
    await runWithTenant(other, async () => {
      await expect(boards.listItems(boardId)).rejects.toMatchObject({ statusCode: 404 });
      await expect(boards.deleteBoard(boardId)).rejects.toMatchObject({ statusCode: 404 });
      await expect(
        db.boardItem.create({ data: { boardId, tenantId: other, title: 'Inválida' } }),
      ).rejects.toHaveProperty('code', 'P2003');
    });
  });

  it('serializa una columna obligatoria con la creación de una fila', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Concurrente' });
      const [column, item] = await Promise.allSettled([
        boards.createColumn(board.id, { name: 'Necesaria', type: 'text', isRequired: true }),
        boards.createItem(board.id, { title: 'Sin valor' }),
      ]);
      expect([column, item].filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(
        (await boards.getBoardSchema(board.id)).columns.length +
          (await boards.listItems(board.id)).total,
      ).toBe(1);
    }));

  it('vuelve a comprobar la relación si el contacto se archiva durante la escritura', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Referencia concurrente' });
      const person = await boards.createColumn(board.id, {
        name: 'Cliente',
        type: 'relation',
        config: { target_entity: 'contacts' },
      });
      const contact = await commerce.createContact({ name: 'En archivo' });
      const { writing } = await db
        .$transaction(async (tx) => {
          await tx.contact.update({
            where: { id: contact.id, tenantId: tenant },
            data: { deletedAt: new Date() },
          });
          const writing = Promise.allSettled([
            boards.createItem(board.id, {
              title: 'Debe fallar',
              values: { [person.id]: contact.id },
            }),
          ]);
          for (let attempt = 0; attempt < 40; attempt += 1) {
            // PostgreSQL reutiliza la instantánea de pg_stat_activity dentro de esta transacción.
            await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`;
            const [state] = await tx.$queryRaw<{ waiting: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE datname = current_database() AND strpos(query, 'FOR SHARE') > 0
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            ) AS waiting
          `;
            if (state.waiting) return { writing };
            await pause(50);
          }
          return { writing, waitExpired: true };
        })
        .then((result) => {
          expect(result.waitExpired).toBeUndefined();
          return result;
        });
      await expect(writing).resolves.toMatchObject([
        { status: 'rejected', reason: { statusCode: 400 } },
      ]);
      expect(await boards.listItems(board.id)).toEqual({ items: [], total: 0 });
    }));

  it('ejecuta el registro tipado solo con un tenant autorizado en contexto', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Automatización' });
      const tools = createCommerceToolRegistry(boards, commerce, actor);
      expect(Object.keys(tools)).toEqual([
        'search_products',
        'get_product_detail',
        'search_contacts',
        'create_contact',
        'list_orders',
        'get_order_detail',
        'cancel_order',
        'get_board_schema',
        'list_board_items',
        'create_board_item',
        'update_board_item',
        'delete_board_item',
        'create_order',
        'adjust_stock',
      ]);
      runWithTenant(other, () => {
        expect(() => tools.get_board_schema.execute({ boardId: board.id })).toThrow(
          'pertenece a otro tenant',
        );
      });
      expect(tools.create_board_item.inputSchema).toHaveProperty('type', 'object');
      expect(() =>
        tools.create_board_item.execute({ boardId: board.id, title: 'Fila', tenantId: other }),
      ).toThrow('Revisa los campos');
      const item = await tools.create_board_item.execute({ boardId: board.id, title: 'Fila' });
      await tools.update_board_item.execute({
        boardId: board.id,
        itemId: item.id,
        title: 'Actualizada',
      });
      expect(
        await tools.list_board_items.execute({ boardId: board.id, q: 'Actualizada' }),
      ).toMatchObject({ total: 1 });
      expect(await tools.get_board_schema.execute({ boardId: board.id })).toMatchObject({
        board: { id: board.id },
      });
      await tools.delete_board_item.execute({ boardId: board.id, itemId: item.id });
      const contact = await commerce.createContact({ name: 'Venta' });
      const product = await commerce.createProduct(
        { name: 'Pedido', sku: randomUUID(), price: '5.00' },
        actor,
      );
      await tools.adjust_stock.execute({ productId: product.id, delta: 2, reason: 'restock' });
      const order = await tools.create_order.execute({
        contactId: contact.id,
        items: [{ productId: product.id, quantity: 1 }],
      });
      expect(order.total.toString()).toBe('5');
      expect(await commerce.getProduct(product.id)).toHaveProperty('stock', 1);
    }));
});
