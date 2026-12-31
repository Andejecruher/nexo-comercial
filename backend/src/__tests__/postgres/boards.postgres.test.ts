import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import request from 'supertest';
import { createCommerceToolRegistry } from '../../ai/registry/commerce-tool.registry';
import { tenantIsolationExtension } from '../../database/prisma-tenant.extension';
import { runWithBoardActor } from '../../services/boards/board-access';
import { runWithTenant as inTenant } from '../../database/tenant-context';
import { createCommerceRouter } from '../../routes/commerce.routes';
import { BoardsService } from '../../services/boards/boards.service';
import { CommerceService } from '../../services/commerce/commerce.service';
import type { PrismaService } from '../../services/prisma.service';
import { signAccessToken } from '../../utils/token.util';
import { createTestApp } from '../setup/test-app';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';
import { grantTestCommercePermissions } from './support/commerce-permissions';
import { createPostgresTestTenant } from './support/test-tenant';

jest.setTimeout(30000);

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

  function runWithTenant<T>(tenantId: string, fn: () => T) {
    return inTenant(tenantId, () =>
      runWithBoardActor({ admin: true, userId: actor, roles: ['TENANT_ADMIN'], groupIds: [] }, fn),
    );
  }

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
        data: { email: 'boards@example.test', fullName: 'Lucía Rivera', hashedPassword: 'test' },
      })
    ).id;
    await db.tenantMembership.create({ data: { tenantId: tenant, userId: actor, isOwner: true } });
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
      .send({ name: 'Texto', type: 'string' })
      .expect(201);
    const c2 = await auth('post', board + '/columns')
      .send({ name: 'Fecha', type: 'date' })
      .expect(201);
    const column1 = c1.body.data.id as string;
    const column2 = c2.body.data.id as string;
    await auth('patch', board + '/columns/reorder')
      .send({ expectedRevision: 3, columnIds: [column2, column2] })
      .expect(400);
    await auth('patch', board + '/columns/reorder')
      .send({ expectedRevision: 3, columnIds: [column2, column1] })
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
        values: { texto: 'Oeste' },
      })
      .expect(201);
    const itemId = createdItem.body.data.id as string;
    await auth('patch', board + '/items/' + itemId)
      .send({ expectedRevision: 1, values: { fecha: '2024-02-29' } })
      .expect(200);
    const outsideActor = await db.user.create({
      data: {
        email: 'outside-boards@example.test',
        fullName: 'Otro tenant',
        hashedPassword: 'test',
      },
    });
    await db.tenantMembership.create({ data: { tenantId: other, userId: outsideActor.id } });
    const deletedActorId = randomUUID();
    await db.boardItemHistory.createMany({
      data: [outsideActor.id, deletedActorId].map((actorUserId) => ({
        tenantId: tenant,
        boardId,
        itemId,
        actorUserId,
        changes: [],
      })),
    });
    await auth('get', board + '/items/' + itemId + '/history')
      .expect(200)
      .expect(({ body }) => {
        expect(body.data).toHaveLength(3);
        expect(
          body.data.find((entry: { actorUserId: string }) => entry.actorUserId === actor),
        ).toMatchObject({ actorName: 'Lucía Rivera', actorEmail: 'boards@example.test' });
        for (const actorUserId of [outsideActor.id, deletedActorId]) {
          const entry = body.data.find(
            (row: { actorUserId: string }) => row.actorUserId === actorUserId,
          );
          expect(entry).toBeDefined();
          expect(entry).not.toHaveProperty('actorName');
          expect(entry).not.toHaveProperty('actorEmail');
        }
      });
    await auth('post', board + '/items/search')
      .send({ q: 'Oeste' })
      .expect(200)
      .expect(({ body }) => expect(body.data).toMatchObject({ total: 1 }));
    await auth('delete', board + '/columns/' + column1).expect(200);
    await auth('post', board + '/items/search')
      .send({ q: 'Oeste' })
      .expect(200)
      .expect(({ body }) => expect(body.data).toMatchObject({ items: [], total: 0 }));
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
    ).toBe(1);
    expect(
      await db.boardItem.findFirst({ where: { id: second.body.data.id, tenantId: tenant } }),
    ).toHaveProperty('deletedAt', null);
    const restored = await auth('post', board + '/restore').expect(200);
    expect(restored.body.data).toMatchObject({ deletedAt: null, purgeAt: null });
    await auth('get', board + '/items/' + second.body.data.id).expect(200);
    await auth('delete', board).expect(200);
    await db.board.update({
      where: { id: boardId, tenantId: tenant },
      data: { purgeAt: new Date(0) },
    });
    await auth('post', board + '/restore').expect(404);
  }, 30000);

  it('restaura dentro de 30 días para el propietario o un administrador del tenant', async () => {
    const app = createTestApp((app) => {
      app.use('/commerce', createCommerceRouter(scoped as PrismaService));
    });
    const permissions = ['tableros.create', 'tableros.update', 'tableros.delete'];
    const bearerFor = (userId: string, email: string) =>
      'Bearer ' + signAccessToken({ id: userId, email, fullName: null, roles: ['COORDINADOR'] });
    async function createMember(email: string) {
      const user = await db.user.create({ data: { email, hashedPassword: 'test' } });
      await db.tenantMembership.create({ data: { tenantId: tenant, userId: user.id } });
      await grantTestCommercePermissions(db, tenant, user.id, permissions);
      return bearerFor(user.id, email);
    }
    const owner = await createMember('board-owner@example.test');
    const otherMember = await createMember('other-board-member@example.test');
    await grantTestCommercePermissions(db, tenant, actor, permissions);
    const administrator = bearerFor(actor, 'boards@example.test');
    const created = await request(app)
      .post('/commerce/boards')
      .set('Authorization', owner)
      .send({ name: 'Tablero recuperable', visibility: 'private' })
      .expect(201);
    const board = `/commerce/boards/${created.body.data.id as string}`;
    const archived = await request(app).delete(board).set('Authorization', owner).expect(200);
    const { deletedAt, purgeAt } = archived.body.data as { deletedAt: string; purgeAt: string };
    expect(Date.parse(purgeAt) - Date.parse(deletedAt)).toBe(30 * 24 * 60 * 60 * 1000);

    await request(app).post(`${board}/restore`).set('Authorization', otherMember).expect(404);
    await request(app).post(`${board}/restore`).set('Authorization', owner).expect(200);
    await request(app).delete(board).set('Authorization', owner).expect(200);
    await request(app)
      .post(`${board}/restore`)
      .set('Authorization', administrator)
      .expect(200)
      .expect(({ body }) => expect(body.data).toMatchObject({ deletedAt: null, purgeAt: null }));
  }, 30000);

  it('valida los seis tipos, claves, requerido, nulidad y cambios de esquema', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Validación' });
      const create = (name: string, type: string, config?: unknown, isRequired = false) =>
        boards.createColumn(board.id, { name, type, config, isRequired });
      const number = await create('Total', 'number');
      const date = await create('Fecha', 'date');
      const bool = await create('Pagado', 'boolean');
      const text = await create('Cliente', 'string', undefined, true);
      const status = await create('Estado', 'enum', {
        options: [{ id: 'abierto', label: 'Abierto', order: 0 }],
      });
      const relation = await create('Persona', 'contact_single');
      const contact = await commerce.createContact({ name: 'Carla' });
      const values = {
        [text.key]: 'Nexo',
        [date.key]: '2024-02-29',
        [number.key]: 0,
        [bool.key]: false,
        [status.key]: 'abierto',
        [relation.key]: contact.id,
      };
      const createWith = async (patch: Record<string, unknown>) =>
        boards.createItem(board.id, { title: 'Primera', values: { ...values, ...patch } });

      for (const invalid of [
        { [number.key]: '0' },
        { [date.key]: '2023-02-29' },
        { [date.key]: '0000-01-01' },
        { [bool.key]: 0 },
        { [text.key]: '  ' },
        { [text.key]: 1 },
        { [status.key]: 'Desconocido' },
        { [randomUUID()]: true },
        { [relation.key]: 'Carla' },
      ]) {
        await expect(createWith(invalid)).rejects.toMatchObject({ statusCode: 400 });
      }
      const item = await createWith({});
      expect(item.values).toEqual({ ...values, [date.key]: '2024-02-29T00:00:00.000Z' });
      await expect(
        boards.updateItem(board.id, item.id, {
          expectedRevision: item.revision,
          values: { [text.key]: null },
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
      await expect(
        boards.updateItem(board.id, item.id, {
          expectedRevision: item.revision,
          values: { [randomUUID()]: null },
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
      await expect(
        boards.updateColumn(board.id, status.id, {
          config: { options: [{ id: 'cerrado', label: 'Cerrado', order: 0 }] },
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
      await expect(
        boards.updateColumn(board.id, number.id, { type: 'date' }),
      ).rejects.toMatchObject({ statusCode: 400 });
      await expect(create('Obligatoria', 'string', undefined, true)).rejects.toMatchObject({
        statusCode: 409,
      });
      const required = await create('Obligatoria', 'string');
      await boards.updateItem(board.id, item.id, {
        expectedRevision: item.revision,
        values: { [required.key]: 'Completo', [bool.key]: null },
      });
      await boards.updateColumn(board.id, required.id, { isRequired: true });
      expect((await boards.listItems(board.id)).items[0].values).toEqual({
        ...values,
        [date.key]: '2024-02-29T00:00:00.000Z',
        [bool.key]: null,
        [required.key]: 'Completo',
      });
    }));

  it('filtra con tipos y parámetros, combina q y filtros y pagina resultados', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Filtros' });
      const punctuation = "O'Reilly [%] (_)";
      const amount = await boards.createColumn(board.id, { name: "Importe ' --", type: 'number' });
      const label = await boards.createColumn(board.id, { name: punctuation, type: 'string' });
      const status = await boards.createColumn(board.id, {
        name: 'Estado',
        type: 'enum',
        config: {
          options: [
            { id: 'principal', label: punctuation, order: 0 },
            { id: 'pendiente', label: 'Pendiente', order: 1 },
          ],
        },
      });
      const date = await boards.createColumn(board.id, { name: 'Fecha', type: 'date' });
      const flag = await boards.createColumn(board.id, { name: 'Activo', type: 'boolean' });
      const main = await boards.createItem(board.id, {
        title: 'Zona comercial',
        values: {
          [amount.key]: 14.25,
          [label.key]: punctuation,
          [status.key]: 'principal',
          [date.key]: '2024-02-29',
          [flag.key]: false,
        },
      });
      const second = await boards.createItem(board.id, {
        title: 'Otra zona',
        values: {
          [amount.key]: 2,
          [label.key]: 'REILLY',
          [status.key]: 'pendiente',
          [date.key]: '2024-01-01',
          [flag.key]: true,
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
          filter(status.id, 'eq', 'principal'),
          filter(date.id, 'gte', '2024-02-28'),
          filter(flag.id, 'eq', false),
        ],
        "o'reilly",
      );
      expect(match.items.map((item) => item.id)).toEqual([main.id]);
      expect(
        (await search([filter(status.id, 'neq', 'principal')])).items.map((item) => item.id),
      ).toEqual([second.id]);
      expect(await search([filter(amount.id, 'lt', 0)])).toMatchObject({ items: [], total: 0 });
      expect(await search([], 'comercial')).toMatchObject({ total: 1, items: [{ id: main.id }] });
      expect(await boards.listItems(board.id, { limit: 5, offset: 1 })).toMatchObject({
        total: 3,
        items: [{ id: second.id }, { title: 'Sin importe' }],
      });
      expect(await boards.listItems(board.id, { offset: 50 })).toMatchObject({
        total: 3,
        items: [],
      });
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
        values: { [amount.key]: 1234567890123456 },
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
        type: 'contact_single',
      });
      const thing = await boards.createColumn(board.id, {
        name: 'Producto',
        type: 'product_single',
      });
      await expect(
        boards.createItem(board.id, {
          title: 'Externa',
          values: { [person.key]: outsider.id },
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
      const item = await boards.createItem(board.id, {
        title: 'Local',
        values: { [person.key]: contact.id, [thing.key]: product.id },
      });
      const expanded = await boards.listItems(board.id, { expand_relations: true });
      expect(JSON.parse(JSON.stringify(expanded.items[0]))).toMatchObject({
        relations: {
          [person.key]: { id: contact.id, name: 'Local', email: 'local@example.test' },
          [thing.key]: { id: product.id, name: 'Servicio', price: '42.5' },
        },
      });
      await commerce.deleteContact(contact.id);
      const archived = await boards.listItems(board.id, { expand_relations: true });
      expect(archived.items[0]).toMatchObject({ values: { [person.key]: contact.id } });
      expect(archived.items[0]).not.toHaveProperty(['relations', person.key]);
      await expect(
        boards.updateItem(board.id, item.id, {
          expectedRevision: item.revision,
          values: { [person.key]: outsider.id },
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
      await boards.updateItem(board.id, item.id, {
        expectedRevision: item.revision,
        values: { [person.key]: null },
      });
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
        boards.createColumn(board.id, { name: 'Necesaria', type: 'string', isRequired: true }),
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
        type: 'contact_single',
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
              values: { [person.key]: contact.id },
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
      expect(await boards.listItems(board.id)).toMatchObject({ items: [], total: 0 });
    }));

  it('mantiene pares, reemplazos e historial atómicos y limita los lookups por permisos', () =>
    runWithTenant(tenant, async () => {
      const a = await boards.createBoard({ name: 'Clientes' }),
        b = await boards.createBoard({ name: 'Agentes', visibility: 'private' });
      const name = await boards.createColumn(a.id, {
        name: 'Nombre',
        type: 'string',
        isRequired: true,
      });
      const secret = await boards.createColumn(b.id, {
        name: 'Comisión',
        type: 'number',
        isConfidential: true,
        defaultValue: 9,
      });
      const links = await boards.createColumn(b.id, {
        name: 'Clientes',
        type: 'relation_multi',
        config: { toBoardId: a.id, displayFieldId: name.id },
      });
      const link = await boards.createColumn(a.id, {
        name: 'Agente',
        type: 'relation_single',
        config: { toBoardId: b.id, displayFieldId: secret.id, pairedFieldId: links.id },
      });
      const lookup = await boards.createColumn(a.id, {
        name: 'Comisión',
        type: 'lookup',
        config: { relationFieldId: link.id, targetFieldId: secret.id, aggregation: 'firstValue' },
      });
      await expect(boards.updateColumn(a.id, name.id, { key: 'otra' })).rejects.toMatchObject({
        statusCode: 400,
      });
      await expect(boards.updateColumn(a.id, name.id, { id: randomUUID() })).rejects.toMatchObject({
        statusCode: 400,
      });
      await expect(boards.deleteColumn(b.id, secret.id)).rejects.toMatchObject({ statusCode: 409 });
      await expect(boards.deleteColumn(a.id, link.id)).rejects.toMatchObject({ statusCode: 409 });
      await expect(boards.deleteBoard(b.id)).rejects.toMatchObject({ statusCode: 409 });
      const first = await boards.createItem(b.id, {}),
        second = await boards.createItem(b.id, { values: { [secret.key]: null } });
      const item = await boards.createItem(a.id, {
        values: { [name.key]: 'Ana', [link.key]: first.id },
      });
      expect(item.values[lookup.key]).toBe(9);
      expect((await boards.listItems(b.id)).items[0].values[links.key]).toEqual([item.id]);
      expect(await boards.history(a.id, item.id)).toHaveLength(0);
      await boards.updateItem(a.id, item.id, {
        values: { [name.key]: 'Ana' },
        expectedRevision: item.revision,
      });
      expect(await boards.history(a.id, item.id)).toHaveLength(0);
      await expect(
        boards.updateItem(a.id, item.id, {
          values: { [name.key]: null },
          expectedRevision: item.revision,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
      await expect(
        boards.updateItem(a.id, item.id, {
          values: { [lookup.key]: 2 },
          expectedRevision: item.revision,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
      const changed = await boards.changeRelation(a.id, item.id, link.id, {
        targetId: second.id,
        operation: 'link',
        expectedRevision: item.revision,
      });
      expect(changed.values[lookup.key]).toBeNull();
      expect((await boards.listItems(b.id)).items.map((r) => r.values[links.key])).toEqual([
        [],
        [item.id],
      ]);
      const history = await boards.history(a.id, item.id);
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        actorUserId: actor,
        changes: [{ fieldKey: link.key, previousValue: first.id, newValue: second.id }],
      });
      await expect(
        boards.updateItem(a.id, item.id, {
          values: { [name.key]: 'Otro' },
          expectedRevision: item.revision,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
      const relinked = await boards.changeRelation(a.id, item.id, link.id, {
        targetId: first.id,
        operation: 'link',
        expectedRevision: changed.revision,
      });
      const reader = { userId: randomUUID(), admin: false, roles: [], groupIds: [] };
      const view = () => runWithBoardActor(reader, () => boards.listItems(a.id));
      expect((await view()).items[0].values[lookup.key]).toBeNull();
      await boards.updateBoard(b.id, { visibility: 'public' });
      expect((await view()).items[0]).toMatchObject({
        values: { [lookup.key]: null },
        redactedFields: [lookup.key],
      });
      await boards.updateColumn(b.id, links.id, { isConfidential: true });
      await expect(
        runWithBoardActor(reader, () =>
          boards.changeRelation(a.id, item.id, link.id, {
            targetId: second.id,
            operation: 'link',
            expectedRevision: relinked.revision,
          }),
        ),
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(await boards.getRecord(a.id, item.id)).toMatchObject({
        revision: relinked.revision,
        values: { [link.key]: first.id },
      });
      expect(await boards.history(a.id, item.id)).toHaveLength(2);
      await boards.deleteItem(a.id, item.id);
      expect(
        await db.boardItemHistory.count({ where: { tenantId: tenant, itemId: item.id } }),
      ).toBe(0);
      expect((await boards.listItems(b.id)).items[0].values[links.key]).toEqual([]);
    }));

  it('desplaza el inverso single, preserva la revisión y rechaza pares multi-multi', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Mentoría' });
      const title = await boards.createColumn(board.id, { name: 'Título', type: 'string' });
      const duplicate = await boards.createColumn(board.id, { name: 'Título', type: 'string' });
      expect(duplicate.key).toBe('titulo_1');
      const target = { toBoardId: board.id, displayFieldId: title.id };
      const mentor = await boards.createColumn(board.id, {
        name: 'Mentor',
        type: 'relation_single',
        config: target,
      });
      const mentee = await boards.createColumn(board.id, {
        name: 'Alumno',
        type: 'relation_single',
        config: { ...target, pairedFieldId: mentor.id },
      });
      const multi = await boards.createColumn(board.id, {
        name: 'Afines',
        type: 'relation_multi',
        config: target,
      });
      await expect(
        boards.createColumn(board.id, {
          name: 'Otros',
          type: 'relation_multi',
          config: { ...target, pairedFieldId: multi.id },
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
      const bulk = await boards.bulkCreate(board.id, {
        rows: [{}, {}, {}, { values: { inexistente: '1' } }],
      });
      expect(bulk.summary).toEqual({ total: 4, created: 3, failed: 1 });
      const [a, b, c] = bulk.created;
      for (const row of [a, b])
        await boards.changeRelation(board.id, row.id, mentee.id, {
          expectedRevision: row.revision,
          targetId: c.id,
          operation: 'link',
        });
      const result = (await boards.listItems(board.id)).items;
      expect(result.find((r) => r.id === a.id)?.values[mentee.key]).toBeNull();
      expect(result.find((r) => r.id === b.id)?.values[mentee.key]).toBe(c.id);
      expect(result.find((r) => r.id === c.id)?.values[mentor.key]).toBe(b.id);
      await boards.updateColumn(board.id, mentee.id, { config: target });
      const fields = (await boards.getBoardSchema(board.id)).columns;
      expect(fields.find((col) => col.id === mentor.id)?.config).toEqual(target);
      expect((await boards.getRecord(board.id, c.id)).values[mentor.key]).toBe(b.id);
      await boards.deleteColumn(board.id, mentee.id);
      await expect(
        boards.reorderColumns(board.id, {
          columnIds: (await boards.getBoardSchema(board.id)).columns.map((c) => c.id),
          expectedRevision: 1,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    }));

  it('recorre páginas deterministas, tolera prefijos y errores y combina filtros de vacíos', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Paginación 2' });
      const amount = await boards.createColumn(board.id, { name: 'Importe', type: 'number' });
      const text = await boards.createColumn(board.id, { name: 'Texto', type: 'string' });
      const date = await boards.createColumn(board.id, { name: 'Fecha', type: 'date' });
      const created: { id: string }[] = [];
      for (let i = 1; i <= 12; i++) {
        created.push(
          await boards.createItem(board.id, {
            title: `Campaña ${i}`,
            values: {
              [amount.key]: i === 12 ? null : i,
              [text.key]: i === 12 ? '  ' : 'Distribución regional',
              [date.key]: '2026-12-15',
            },
          }),
        );
      }
      const sort = [{ fieldId: amount.id, direction: 'desc' }];
      const first = await boards.listItems(board.id, { pageSize: 5, sort });
      expect(first.items.map((item) => item.id)).toEqual(
        created
          .slice(6, 11)
          .reverse()
          .map((item) => item.id),
      );
      expect(first.pagination).toMatchObject({ page: 1, nextPage: 2, nextOffset: 5 });
      const second = await boards.listItems(board.id, {
        page: first.pagination.nextPage,
        pageSize: 5,
        sort,
      });
      expect(second.items.map((item) => item.id)).toEqual(
        created
          .slice(1, 6)
          .reverse()
          .map((item) => item.id),
      );
      expect(second.pagination).toMatchObject({ previousPage: 1, nextPage: 3 });
      const third = await boards.listItems(board.id, {
        page: second.pagination.nextPage,
        pageSize: 5,
        sort,
      });
      expect(third.items.map((item) => item.id)).toEqual([created[0].id, created[11].id]);
      expect(third.pagination.nextPage).toBeUndefined();
      expect(
        (
          await boards.listItems(board.id, {
            page: second.pagination.previousPage,
            pageSize: 5,
            sort,
          })
        ).items,
      ).toEqual(first.items);
      for (const q of ['distribu', 'distribucón']) {
        expect((await boards.listItems(board.id, { q })).items.map((item) => item.id)).toEqual(
          created.slice(0, 11).map((item) => item.id),
        );
      }
      const filter = (
        fieldId: string,
        operator: string,
        value?: unknown,
        includeEmpty?: boolean,
      ) => ({
        column_id: fieldId,
        operator,
        value,
        ...(includeEmpty === undefined ? {} : { includeEmpty }),
      });
      const combined = await boards.listItems(board.id, {
        filters: [
          filter(amount.id, 'between', [3, 5]),
          filter(amount.id, 'in', [2, 3, 5]),
          filter(date.id, 'between', ['2026-12-15', '2026-12-15']),
        ],
      });
      expect(combined.items.map((item) => item.id)).toEqual([created[2].id, created[4].id]);
      expect(
        (await boards.listItems(board.id, { filters: [filter(amount.id, 'neq', 1)] })).total,
      ).toBe(10);
      expect(
        (await boards.listItems(board.id, { filters: [filter(amount.id, 'neq', 1, true)] })).total,
      ).toBe(11);
      expect(
        (await boards.listItems(board.id, { filters: [filter(text.id, 'isEmpty')] })).items.map(
          (item) => item.id,
        ),
      ).toEqual([created[11].id]);
      expect(
        (await boards.listItems(board.id, { recordIds: [created[11].id, created[0].id] })).total,
      ).toBe(2);
      await expect(async () =>
        boards.listItems(board.id, { recordIds: Array(1001).fill(created[0].id) }),
      ).rejects.toMatchObject({ statusCode: 400 });
      await expect(async () =>
        boards.listItems(board.id, { filters: [filter(amount.id, 'in', Array(51).fill(1))] }),
      ).rejects.toMatchObject({ statusCode: 400 });
    }));

  it('aplica 404, RLS, revisión de vistas y redacción en API, búsqueda, incluidos y CSV', async () => {
    const readerEmail = 'board-reader@example.test';
    const reader = await db.user.create({ data: { email: readerEmail, hashedPassword: 'test' } });
    await db.tenantMembership.create({ data: { tenantId: tenant, userId: reader.id } });
    await grantTestCommercePermissions(db, tenant, reader.id, ['tableros.view', 'tableros.update']);
    const app = createTestApp((app) =>
      app.use('/commerce', createCommerceRouter(scoped as PrismaService)),
    );
    const auth = (verb: 'get' | 'post' | 'patch' | 'delete', path: string, admin = false) => {
      const call = request(app)[verb](path);
      return call
        .set(
          'Authorization',
          'Bearer ' +
            signAccessToken({
              id: admin ? actor : reader.id,
              email: admin ? 'boards@example.test' : readerEmail,
              fullName: null,
              roles: ['COORDINADOR'],
            }),
        )
        .set('X-Tenant-Id', tenant);
    };
    await runWithTenant(tenant, async () => {
      const target = await boards.createBoard({
        name: 'Destino privado',
        visibility: 'private',
        rowLevelSecurityEnabled: true,
      });
      const display = await boards.createColumn(target.id, {
        name: 'Nombre confidencial',
        type: 'string',
        isConfidential: true,
      });
      const related = await boards.createItem(target.id, {
        title: 'Destino visible como título',
        values: { [display.key]: 'Etiqueta secreta' },
      });
      const isolated = await boards.createBoard({
        name: 'Tercer tablero aislado',
        visibility: 'private',
      });
      const isolatedText = await boards.createColumn(isolated.id, {
        name: 'Nombre reservado',
        type: 'string',
      });
      const isolatedRecord = await boards.createItem(isolated.id, { title: 'Tercer registro' });
      const secondary = await boards.createColumn(target.id, {
        name: 'Relación secundaria',
        type: 'relation_single',
        config: { toBoardId: isolated.id, displayFieldId: isolatedText.id },
      });
      await boards.updateItem(target.id, related.id, {
        expectedRevision: related.revision,
        values: { [secondary.key]: isolatedRecord.id },
      });
      const board = await boards.createBoard({
        name: 'Origen compartido',
        visibility: 'shared',
        rowLevelSecurityEnabled: true,
      });
      const name = await boards.createColumn(board.id, { name: 'Texto visible', type: 'string' });
      const secret = await boards.createColumn(board.id, {
        name: 'Columna confidencial',
        type: 'string',
        isConfidential: true,
      });
      const relation = await boards.createColumn(board.id, {
        name: 'Destino',
        type: 'relation_single',
        config: { toBoardId: target.id, displayFieldId: display.id },
      });
      await boards.createColumn(board.id, {
        name: 'Lookup confidencial',
        type: 'lookup',
        config: {
          relationFieldId: relation.id,
          targetFieldId: display.id,
          aggregation: 'firstValue',
        },
      });
      const lookupSecondary = await boards.createColumn(board.id, {
        name: 'Lookup secundario',
        type: 'lookup',
        config: {
          relationFieldId: relation.id,
          targetFieldId: secondary.id,
          aggregation: 'firstValue',
        },
      });
      const visible = await boards.createItem(board.id, {
        title: 'Fila libre',
        values: {
          [name.key]: 'Visible',
          [secret.key]: 'Elefantástico',
          [relation.key]: related.id,
        },
      });
      await db.boardItem.update({ where: { id: visible.id }, data: { ownerUserId: reader.id } });
      const excluded = await boards.createItem(board.id, {
        title: 'Fila privada',
        values: { [name.key]: 'Visible' },
      });
      const route = '/commerce/boards/' + board.id;
      const targetRoute = '/commerce/boards/' + target.id;
      await auth('get', route).expect(404);
      await auth('get', targetRoute).expect(404);
      await boards.updateBoard(board.id, { sharedUserIds: [reader.id] });
      await auth('get', route + '/items/' + excluded.id).expect(404);
      await auth('post', route + '/columns')
        .send({ name: 'Prohibido', type: 'string' })
        .expect(403);
      const result = await auth('post', route + '/items/search')
        .send({})
        .expect(200);
      expect(result.body.data).toMatchObject({
        items: [
          {
            id: visible.id,
            values: { [secret.key]: null, [relation.key]: null },
            redactedFields: [secret.key],
          },
        ],
        total: 1,
        included: { [relation.key]: [] },
      });
      await auth('post', route + '/items/search')
        .send({ q: 'Elefantástico' })
        .expect(200)
        .expect(({ body }) => expect(body.data.total).toBe(0));
      await auth('post', route + '/items/search')
        .send({ filters: [{ column_id: secret.id, operator: 'isEmpty' }] })
        .expect(400);
      await auth('post', route + '/items/search')
        .send({ sort: [{ fieldId: secret.id, direction: 'asc' }] })
        .expect(400);
      await auth('post', route + '/items/search')
        .send({ q: 'Elefantástico' })
        .expect(200)
        .expect(({ body }) => expect(body.data.items).toHaveLength(0));
      await boards.updateBoard(target.id, { visibility: 'shared', sharedUserIds: [reader.id] });
      await auth('post', route + '/items/search')
        .send({})
        .expect(200)
        .expect(({ body }) => {
          expect(body.data.included[relation.key]).toEqual([]);
        });
      await db.boardItem.update({ where: { id: related.id }, data: { ownerUserId: reader.id } });
      await auth('post', route + '/items/search')
        .send({})
        .expect(200)
        .expect(({ body }) => {
          expect(body.data.included[relation.key]).toEqual([
            { id: related.id, label: related.title },
          ]);
          expect(body.data.items[0].values[lookupSecondary.key]).toBeNull();
        });
      await boards.updateBoard(target.id, { visibility: 'private' });
      const csv = await auth('post', route + '/export/csv')
        .send({ includeConfidential: true })
        .expect(200);
      expect(csv.text).toContain('Fila libre');
      expect(csv.text).not.toMatch(
        /Fila privada|Elefantástico|Etiqueta secreta|Columna confidencial|Lookup confidencial/,
      );
      const adminCsv = await auth('post', route + '/export/csv', true)
        .send({ recordIds: [visible.id] })
        .expect(200);
      expect(adminCsv.text).toContain('Destino visible como título');
      expect(adminCsv.text).not.toMatch(
        /Fila privada|Elefantástico|Etiqueta secreta|Lookup confidencial/,
      );
      const optIn = await auth('post', route + '/export/csv', true)
        .send({ includeConfidential: true, q: 'Elefantástico' })
        .expect(200);
      expect(optIn.text).toContain('Etiqueta secreta');
      expect(optIn.text).toContain('Elefantástico');
      expect(optIn.text).not.toContain('Fila privada');

      const views = await auth('get', route + '/views').expect(200);
      expect(views.body.data).toMatchObject([{ name: 'Vista general', isDefault: true }]);
      const created = await auth('post', route + '/views')
        .send({
          name: 'Guardada',
          filters: [{ column_id: name.id, operator: 'eq', value: 'Visible' }],
          visibleProperties: [name.id],
        })
        .expect(201);
      const view = created.body.data;
      const viewRoute = route + '/views/' + String(view.id);
      await auth('patch', viewRoute).send({ name: 'Sin revisión' }).expect(400);
      const updates = await Promise.all(
        ['Primer cambio', 'Segundo cambio'].map((name) =>
          auth('patch', viewRoute).send({ name, expectedRevision: view.revision }),
        ),
      );
      expect(updates.map((response) => response.status).sort()).toEqual([200, 409]);
      expect(updates.find((response) => response.status === 409)?.body).toMatchObject({
        error: 'La vista cambió en otra sesión',
      });
      await auth('delete', viewRoute).send({ expectedRevision: view.revision }).expect(409);
      await boards.deleteColumn(board.id, name.id);
      await auth('get', route + '/views')
        .expect(200)
        .expect(({ body }) => {
          expect(body.data.find((item: { id: string }) => item.id === view.id)).toMatchObject({
            filters: [],
            visibleProperties: [],
            revision: 3,
          });
        });
      await auth('delete', viewRoute).send({ expectedRevision: 3 }).expect(200);

      const tools = createCommerceToolRegistry(boards, commerce, reader.id);
      expect(
        await tools.list_board_items.execute({ boardId: board.id, pageSize: 5 }),
      ).toMatchObject({
        total: 1,
        items: [{ values: { [secret.key]: null } }],
      });
      await expect(tools.get_board_schema.execute({ boardId: target.id })).rejects.toMatchObject({
        statusCode: 404,
      });
      await expect(
        createCommerceToolRegistry(boards, commerce, undefined).list_board_items.execute({
          boardId: board.id,
        }),
      ).rejects.toMatchObject({ statusCode: 403 });
    });
  });

  it('valida archivos y conserva celdas, revisiones y limpieza física en la misma transacción', () =>
    runWithTenant(tenant, async () => {
      const board = await boards.createBoard({ name: 'Archivos de fase 2' });
      const field = await boards.createColumn(board.id, {
        name: 'Adjuntos',
        type: 'files',
        config: { maxFiles: 1, maxSizeBytes: 25, accept: ['text/plain', '.txt'] },
      });
      const item = await boards.createItem(board.id, { title: 'Documentos' });
      const options = { name: 'nota.txt', expectedRevision: item.revision };
      const bytes = Buffer.from('Adjunto válido');
      await expect(
        boards.uploadFile(board.id, item.id, field.id, options, bytes, 'image/png'),
      ).rejects.toMatchObject({ statusCode: 415 });
      await expect(
        boards.uploadFile(board.id, item.id, field.id, options, Buffer.alloc(26), 'text/plain'),
      ).rejects.toMatchObject({ statusCode: 413 });
      const app = createTestApp((app) =>
        app.use('/commerce', createCommerceRouter(scoped as PrismaService)),
      );
      const fileRoute = `/commerce/boards/${board.id}/items/${item.id}/files/${field.id}`;
      const authorize = (verb: 'get' | 'post', path: string) => {
        const call = request(app)[verb](path);
        return call
          .set(
            'Authorization',
            'Bearer ' +
              signAccessToken({
                id: actor,
                email: 'boards@example.test',
                fullName: null,
                roles: ['COORDINADOR'],
              }),
          )
          .set('X-Tenant-Id', tenant);
      };
      const uploadResponse = await authorize('post', fileRoute)
        .query(options)
        .set('Content-Type', 'text/plain')
        .send(bytes)
        .expect(201);
      const uploaded = uploadResponse.body.data as Awaited<ReturnType<BoardsService['uploadFile']>>;
      await authorize('get', fileRoute + '/' + uploaded.file.id)
        .expect(200)
        .expect('Content-Disposition', 'attachment; filename="nota.txt"')
        .expect('Cache-Control', 'private, no-store');
      expect(uploaded).toMatchObject({
        file: { name: 'nota.txt', mime: 'text/plain', size: bytes.length },
        revision: 2,
      });
      expect(uploaded.file).not.toHaveProperty('bytes');
      expect(await boards.listFiles(board.id, item.id, field.id)).toEqual([uploaded.file]);
      const second = { ...options, expectedRevision: uploaded.revision };
      await expect(
        boards.uploadFile(board.id, item.id, field.id, second, bytes, 'text/plain'),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(
        (await boards.downloadFile(board.id, item.id, field.id, uploaded.file.id)).bytes,
      ).toEqual(bytes);
      const removed = await boards.removeFile(board.id, item.id, field.id, uploaded.file.id, {
        operation: 'unlink',
        expectedRevision: 2,
      });
      expect(removed.revision).toBe(3);
      expect(await boards.listFiles(board.id, item.id, field.id)).toEqual([]);
      await expect(
        boards.downloadFile(board.id, item.id, field.id, uploaded.file.id),
      ).rejects.toMatchObject({ statusCode: 404 });
      expect(
        await db.boardFile.count({ where: { id: uploaded.file.id, detachedAt: { not: null } } }),
      ).toBe(1);
      await boards.removeFile(board.id, item.id, field.id, uploaded.file.id, {
        operation: 'delete',
        expectedRevision: 3,
      });
      expect(await db.boardFile.count({ where: { id: uploaded.file.id } })).toBe(0);
      const next = await boards.uploadFile(
        board.id,
        item.id,
        field.id,
        { ...options, expectedRevision: 3 },
        bytes,
        'text/plain',
      );
      await boards.deleteColumn(board.id, field.id);
      expect(await db.boardFile.count({ where: { id: next.file.id } })).toBe(0);
      const finalField = await boards.createColumn(board.id, {
        name: 'Otros archivos',
        type: 'files',
      });
      const current = await boards.getRecord(board.id, item.id);
      const final = await boards.uploadFile(
        board.id,
        item.id,
        finalField.id,
        { ...options, expectedRevision: current.revision },
        bytes,
        'text/plain',
      );
      await boards.deleteItem(board.id, item.id);
      expect(await db.boardFile.count({ where: { id: final.file.id } })).toBe(0);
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
        expectedRevision: item.revision,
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
