import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createSaasApp } from '../../saas/app';

const database = '/nexo_phase01_saas_test';
function disposable(setting: string, role: string) {
  const url = new URL(process.env[setting] ?? 'invalid-disposable-url');
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== database ||
    url.username !== role
  ) {
    throw new Error('Expected the disposable SaaS database and role');
  }
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

const runtime = disposable('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime');
const migrator = disposable('SAAS_TEST_MIGRATOR_DATABASE_URL', 'nexo_migrator');
const app = createSaasApp({
  prisma: runtime,
  webOrigin: 'http://127.0.0.1:3000',
  jwtSecret: 'conversation-isolation-local-fixture',
  secureCookies: false,
});
const api = '/api/saas';
const lines = api + '/communications/lines';

beforeAll(async () => {
  const [cluster] = await migrator.$queryRaw<{ name: string; role: string }[]>`
    SELECT current_setting('cluster_name') AS name, current_user AS role
  `;
  expect(cluster).toEqual({ name: expect.stringMatching(/^nexo-phase01-/), role: 'nexo_migrator' });
});

afterAll(async () => Promise.all([migrator.$disconnect(), runtime.$disconnect()]));

test('conversation persistence forces RLS and keeps runtime and worker writes disabled', async () => {
  const secured = await migrator.$queryRaw<
    { name: string; forced: boolean; runtimeWrites: boolean; workerReads: boolean }[]
  >`
    SELECT c.relname AS name, (c.relrowsecurity AND c.relforcerowsecurity) AS forced,
      has_table_privilege('nexo_runtime', c.oid, 'INSERT,UPDATE,DELETE') AS "runtimeWrites",
      has_table_privilege('nexo_worker', c.oid, 'SELECT') AS "workerReads"
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'saas' AND c.relname IN ('communication_line_memberships',
      'conversations', 'conversation_meta', 'messages', 'message_statuses', 'tickets',
      'ticket_messages', 'conversation_assignments', 'conversation_reads', 'conversation_attachments')
    ORDER BY c.relname
  `;
  expect(secured.map((row) => row.name)).toEqual([
    'communication_line_memberships',
    'conversation_assignments',
    'conversation_attachments',
    'conversation_meta',
    'conversation_reads',
    'conversations',
    'message_statuses',
    'messages',
    'ticket_messages',
    'tickets',
  ]);
  expect(secured.every((row) => row.forced && !row.runtimeWrites && !row.workerReads)).toBe(true);
});

test('consultation exposes an authenticated GET only, not operational endpoints', async () => {
  await request(app).get(lines).expect(401);
  await request(app).post(lines).send({}).expect(404);
  await request(app)
    .get(api + '/conversations')
    .expect(404);
  await request(app)
    .post(api + '/webhooks/whatsapp')
    .send({})
    .expect(404);
});

type Id = { id: string };
type ScenarioLine = {
  id: string;
  conversation: string;
  ticket: string;
  message: string;
  attachment: string;
};
type ScenarioTenant = {
  id: string;
  owner: string;
  contact: string;
  lines: [ScenarioLine, ScenarioLine];
};

const key = Math.trunc(Date.now() / 100);
const phone = '529622224466';
const fixturePassword = 'nexo-conversation-fixture-only';
const fixtureEmail = (name: string) => `conversation-${name.toLowerCase()}-${key}@example.test`;
const rowId = (rows: Id[]) => {
  if (!rows[0]) throw new Error('Expected a fixture identifier');
  return rows[0].id;
};

function canonical(tenant: string, line: string, contact: string, reason = 'citizen_recontact') {
  return migrator.$queryRaw<Id[]>`
    SELECT saas.ensure_canonical_conversation(${tenant}::uuid, ${line}::uuid, ${contact}::uuid, ${reason}) AS id
  `.then(rowId);
}

function activeTicket(tenant: string, line: string, conversation: string) {
  return migrator.$queryRaw<Id[]>`
    SELECT saas.ensure_active_conversation_ticket(${tenant}::uuid, ${line}::uuid, ${conversation}::uuid) AS id
  `.then(rowId);
}

async function auth(name: string) {
  const { body } = await request(app)
    .post(api + '/auth/login')
    .send({
      email: fixtureEmail(name),
      password: fixturePassword,
    })
    .expect(200);
  return 'Bearer ' + String(body.accessToken);
}

const headers = (tenant: string, bearer: string) => ({
  'X-Tenant-Id': tenant,
  Authorization: bearer,
});
const linePath = (id: string) => lines + '/' + id + '/conversations';
const detailPath = (line: ScenarioLine) => linePath(line.id) + '/' + line.conversation;

describe('two tenants and four independently owned lines', () => {
  let a: ScenarioTenant;
  let b: ScenarioTenant;
  let sharedA: string;
  let sharedB: string;
  let restrictedA: string;
  let shared: string;
  let restricted: string;
  let ownerB: string;

  async function user(name: string) {
    return rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.users (email, password_hash)
      VALUES (${fixtureEmail(name)}, saas.crypt(${fixturePassword}, saas.gen_salt('bf', 12))) RETURNING id
    `,
    );
  }

  async function tenant(name: string, code: number) {
    const ownerUser = await user('owner-' + name);
    const id = rowId(
      await migrator.$queryRaw<Id[]>`
      SELECT saas.provision_tenant((SELECT user_id FROM saas.platform_admins WHERE active LIMIT 1),
        ${'conversation-' + name.toLowerCase() + '-' + key}, ${'Conversation fixture ' + name},
        ${ownerUser}::uuid, 'pro', gen_random_uuid()) AS id
    `,
    );
    const owner = rowId(
      await migrator.$queryRaw<Id[]>`
      SELECT id FROM saas.tenant_memberships WHERE tenant_id = ${id}::uuid AND user_id = ${ownerUser}::uuid
    `,
    );
    const contact = rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.citizens (tenant_id, name, phone) VALUES (${id}::uuid, ${name + ' Rowan'}, ${phone}) RETURNING id
    `,
    );
    const appId = String(key) + String(code);
    const waba = appId + '1';
    await migrator.$executeRaw`
      INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id) VALUES ('app', ${appId}, ${id}::uuid)
    `;
    await migrator.$executeRaw`
      INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
      VALUES ('waba', ${waba}, ${id}::uuid, 'app', ${appId})
    `;
    const integration = rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.whatsapp_integrations (tenant_id, name, meta_app_id)
      VALUES (${id}::uuid, 'Fixture only', ${appId}) RETURNING id
    `,
    );
    const account = rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
      VALUES (${id}::uuid, ${integration}::uuid, ${appId}, ${waba}) RETURNING id
    `,
    );

    async function line(n: number): Promise<ScenarioLine> {
      const external = waba + String(n);
      await migrator.$executeRaw`
        INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
        VALUES ('phone', ${external}, ${id}::uuid, 'waba', ${waba})
      `;
      const lineId = rowId(
        await migrator.$queryRaw<Id[]>`
        INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
        VALUES (${id}::uuid, ${account}::uuid, ${waba}, ${external}, ${name + ' line ' + n}) RETURNING id
      `,
      );
      const conversation = await canonical(id, lineId, contact);
      const ticket = await activeTicket(id, lineId, conversation);
      const message = rowId(
        await migrator.$queryRaw<Id[]>`
        INSERT INTO saas.messages (tenant_id, line_id, conversation_id, body, direction, external_message_id, idempotency_key)
        VALUES (${id}::uuid, ${lineId}::uuid, ${conversation}::uuid, ${'message-' + name + n},
          'inbound', 'wamid.shared-fixture', 'idem-shared-fixture') RETURNING id
      `,
      );
      await migrator.$executeRaw`
        INSERT INTO saas.ticket_messages (tenant_id, line_id, conversation_id, ticket_id, message_id)
        VALUES (${id}::uuid, ${lineId}::uuid, ${conversation}::uuid, ${ticket}::uuid, ${message}::uuid)
      `;
      const attachment = rowId(
        await migrator.$queryRaw<Id[]>`
        INSERT INTO saas.conversation_attachments
          (tenant_id, line_id, conversation_id, message_id, file_name, mime_type, size_bytes)
        VALUES (${id}::uuid, ${lineId}::uuid, ${conversation}::uuid, ${message}::uuid,
          ${'document-' + name + n + '.pdf'}, 'application/pdf', 12) RETURNING id
      `,
      );
      return { id: lineId, conversation, ticket, message, attachment };
    }
    return { id, owner, contact, lines: [await line(1), await line(2)] } satisfies ScenarioTenant;
  }

  async function membership(tenantId: string, userId: string, role: string) {
    const id = rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.tenant_memberships (tenant_id, user_id)
      VALUES (${tenantId}::uuid, ${userId}::uuid) RETURNING id
    `,
    );
    await migrator.$executeRaw`
      INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
      SELECT tenant_id, ${id}::uuid, id FROM saas.roles WHERE tenant_id = ${tenantId}::uuid AND slug = ${role}
    `;
    return id;
  }

  function grantLine(tenantId: string, lineId: string, memberId: string) {
    return migrator.$executeRaw`
      INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
      VALUES (${tenantId}::uuid, ${lineId}::uuid, ${memberId}::uuid)
    `;
  }

  beforeAll(async () => {
    [a, b] = await Promise.all([tenant('A', 4), tenant('B', 5)]);
    const [userShared, userRestricted] = await Promise.all([user('shared'), user('restricted')]);
    [sharedA, sharedB, restrictedA] = await Promise.all([
      membership(a.id, userShared, 'admin'),
      membership(b.id, userShared, 'admin'),
      membership(a.id, userRestricted, 'member'),
    ]);
    await migrator.$executeRaw`
      INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
      SELECT tenant_id, id, 'communications.history.read' FROM saas.roles
      WHERE tenant_id = ${a.id}::uuid AND slug = 'member'
    `;
    await Promise.all([
      ...a.lines.map((line) => grantLine(a.id, line.id, sharedA)),
      ...b.lines.map((line) => grantLine(b.id, line.id, sharedB)),
      grantLine(a.id, a.lines[0].id, restrictedA),
      grantLine(b.id, b.lines[0].id, b.owner),
    ]);
    [shared, restricted, ownerB] = await Promise.all([
      auth('shared'),
      auth('restricted'),
      auth('owner-B'),
    ]);
  });

  test('requires both tenant permission and a current line grant for list, detail, counts and IDs', async () => {
    const [a1, a2] = a.lines;
    const [b1, b2] = b.lines;
    for (const [scope, bearer, expected] of [
      [a.id, shared, [a1.id, a2.id]],
      [b.id, shared, [b1.id, b2.id]],
      [a.id, restricted, [a1.id]],
      [b.id, ownerB, [b1.id]],
    ] as const) {
      const res = await request(app).get(lines).set(headers(scope, bearer)).expect(200);
      expect(res.body).toEqual({
        items: expected.map((id, i) => ({
          id,
          name: `${scope === a.id ? 'A' : 'B'} line ${i + 1}`,
        })),
        operational: false,
      });
    }
    await request(app).get(lines).set(headers(b.id, restricted)).expect(403);
    await request(app).get(lines).set(headers(a.id, ownerB)).expect(403);
    await request(app).get(lines).set('Authorization', shared).expect(400);
    for (const [scope, line, label] of [
      [a.id, a1, 'A1'],
      [a.id, a2, 'A2'],
      [b.id, b1, 'B1'],
      [b.id, b2, 'B2'],
    ] as const) {
      const { body } = await request(app)
        .get(linePath(line.id))
        .set(headers(scope, shared))
        .query({ q: 'message-' + label })
        .expect(200);
      expect(body).toMatchObject({
        total: '1',
        items: [{ id: line.conversation, contact: { phone } }],
      });
      const history = await request(app)
        .get(detailPath(line) + '/messages')
        .set(headers(scope, shared))
        .expect(200);
      expect(history.body).toMatchObject({
        total: '1',
        items: [{ id: line.message, ticketId: line.ticket, body: 'message-' + label }],
      });
    }
    const missing = await request(app)
      .get(linePath(a1.id) + '/' + b1.conversation)
      .set(headers(a.id, shared))
      .expect(404);
    expect(missing.body).toEqual({ error: 'not_found' });
    await request(app).get(detailPath(b1)).set(headers(a.id, shared)).expect(404);
    await request(app)
      .get(linePath(a1.id) + '/' + a2.conversation)
      .set(headers(a.id, shared))
      .expect(404);
    await request(app).get(detailPath(a2)).set(headers(a.id, restricted)).expect(404);
    await request(app)
      .get(detailPath(a2) + '/messages')
      .set(headers(a.id, restricted))
      .expect(404);
    await request(app)
      .get(linePath(a1.id))
      .query({ lineId: b1.id })
      .set(headers(a.id, shared))
      .expect(400);
    await request(app)
      .get(linePath(a1.id))
      .query({ q: 'message-B1' })
      .set(headers(a.id, shared))
      .expect(200, { items: [], total: '0' });
  });

  test('constraints reject crossed ownership, wrong line metadata, tickets, statuses and attachments', async () => {
    const [x, y] = a.lines;
    const [z] = b.lines;
    const historical = rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.conversations (tenant_id, line_id, citizen_id, status, is_canonical)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${a.contact}::uuid, 'closed', false) RETURNING id
    `,
    );
    const oldTicket = rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.tickets (tenant_id, line_id, conversation_id, status, closed_at)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${historical}::uuid, 'CLOSED', now()) RETURNING id
    `,
    );
    const rejected = (query: PromiseLike<unknown>, code = '23503') =>
      expect(query).rejects.toMatchObject({ meta: { code } });
    await rejected(migrator.$executeRaw`
      INSERT INTO saas.conversations (tenant_id, line_id, citizen_id) VALUES (${a.id}::uuid, ${x.id}::uuid, ${b.contact}::uuid)
    `);
    await rejected(migrator.$executeRaw`
      INSERT INTO saas.conversations (tenant_id, line_id, citizen_id) VALUES (${a.id}::uuid, ${z.id}::uuid, ${a.contact}::uuid)
    `);
    await rejected(migrator.$executeRaw`
      INSERT INTO saas.messages (tenant_id, line_id, conversation_id, direction, body, idempotency_key)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${y.conversation}::uuid, 'inbound', 'not inserted', 'wrong-conversation')
    `);
    await rejected(
      migrator.$executeRaw`
      INSERT INTO saas.messages (tenant_id, line_id, conversation_id, direction, body, idempotency_key)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${x.conversation}::uuid, 'inbound', 'duplicate', 'idem-shared-fixture')
    `,
      '23505',
    );
    await rejected(
      migrator.$executeRaw`
      INSERT INTO saas.messages (tenant_id, line_id, conversation_id, direction, body, idempotency_key, external_message_id)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${x.conversation}::uuid, 'inbound',
        'duplicate provider ID', 'different-key', 'wamid.shared-fixture')
    `,
      '23505',
    );
    const unlinked = rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.messages (tenant_id, line_id, conversation_id, direction, body, idempotency_key, created_at)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${x.conversation}::uuid,
        'outbound', 'second-message', 'unique-key', now() + interval '1 second') RETURNING id
    `,
    );
    await rejected(migrator.$executeRaw`
      INSERT INTO saas.ticket_messages (tenant_id, line_id, conversation_id, ticket_id, message_id)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${x.conversation}::uuid, ${oldTicket}::uuid, ${unlinked}::uuid)
    `);
    await rejected(migrator.$executeRaw`
      INSERT INTO saas.conversation_meta (tenant_id, line_id, conversation_id)
      VALUES (${a.id}::uuid, ${y.id}::uuid, ${x.conversation}::uuid)
    `);
    await rejected(migrator.$executeRaw`
      DELETE FROM saas.conversation_meta WHERE conversation_id = ${x.conversation}::uuid
    `);
    await rejected(
      migrator.$executeRaw`
      UPDATE saas.conversations SET line_id = ${y.id}::uuid WHERE id = ${x.conversation}::uuid
    `,
      '23514',
    );
    await rejected(migrator.$executeRaw`
      INSERT INTO saas.conversation_attachments
        (tenant_id, line_id, conversation_id, message_id, file_name, mime_type, size_bytes)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${x.conversation}::uuid, ${z.message}::uuid, 'bad', 'text/plain', 1)
    `);
    await rejected(migrator.$executeRaw`
      INSERT INTO saas.message_statuses (tenant_id, line_id, conversation_id, message_id, status, event_key, occurred_at)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${x.conversation}::uuid, ${y.message}::uuid, 'read', 'test', now())
    `);
    await migrator.$executeRaw`
      INSERT INTO saas.message_statuses (tenant_id, line_id, conversation_id, message_id, status, event_key, occurred_at)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${x.conversation}::uuid, ${unlinked}::uuid, 'sent', 'event', now())
    `;
    const first = await request(app)
      .get(linePath(x.id))
      .set(headers(a.id, shared))
      .query({ limit: 1 })
      .expect(200);
    expect(first.body).toMatchObject({
      total: '2',
      items: [{ id: expect.any(String) }],
      nextCursor: expect.any(String),
    });
    const second = await request(app)
      .get(linePath(x.id))
      .set(headers(a.id, shared))
      .query({ cursor: first.body.nextCursor, limit: 1 })
      .expect(200);
    expect(second.body.items).toHaveLength(1);
    expect(new Set([first.body.items[0].id, second.body.items[0].id])).toEqual(
      new Set([x.conversation, historical]),
    );
    await request(app)
      .get(linePath(x.id))
      .set(headers(a.id, shared))
      .query({ scope: 'historical', status: 'closed' })
      .expect(200)
      .expect((res) => expect(res.body).toMatchObject({ items: [{ id: historical }], total: '1' }));
    await request(app)
      .get(linePath(x.id))
      .set(headers(a.id, shared))
      .query({ cursor: y.conversation })
      .expect(400, { error: 'invalid_cursor' });
    await request(app)
      .get(detailPath(x) + '/messages')
      .set(headers(a.id, shared))
      .query({ limit: 1 })
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({
          items: [{ id: unlinked, statuses: [{ status: 'sent' }] }],
          nextCursor: unlinked,
          total: '2',
        }),
      );
    await request(app)
      .get(detailPath(x) + '/messages')
      .set(headers(a.id, shared))
      .query({ cursor: unlinked, limit: 1 })
      .expect(200)
      .expect((res) => expect(res.body).toMatchObject({ items: [{ id: x.message }], total: '2' }));
  });

  test('serializes canonical creation and active tickets, reopens in place and preserves history', async () => {
    const line = a.lines[1];
    const contact = rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.citizens (tenant_id, phone, name) VALUES (${a.id}::uuid, '529622229999', 'Concurrent') RETURNING id
    `,
    );
    const ids = await Promise.all(
      Array.from({ length: 6 }, () => canonical(a.id, line.id, contact)),
    );
    const [conversation] = ids;
    expect(new Set(ids).size).toBe(1);
    const tickets = await Promise.all(
      Array.from({ length: 6 }, () => activeTicket(a.id, line.id, conversation)),
    );
    const [ticket] = tickets;
    expect(new Set(tickets).size).toBe(1);
    const historical = rowId(
      await migrator.$queryRaw<Id[]>`
      INSERT INTO saas.conversations (tenant_id, line_id, citizen_id, status, is_canonical)
      VALUES (${a.id}::uuid, ${line.id}::uuid, ${contact}::uuid, 'closed', false) RETURNING id
    `,
    );
    await migrator.$transaction([
      migrator.$executeRaw`UPDATE saas.conversations SET status = 'closed' WHERE id = ${conversation}::uuid`,
      migrator.$executeRaw`
        UPDATE saas.conversation_meta SET flow_state = 'CLOSED', fsm_lock_token = 'fixture', fsm_locked_at = now()
        WHERE conversation_id = ${conversation}::uuid
      `,
    ]);
    const reopen = await Promise.all(
      Array.from({ length: 4 }, () => canonical(a.id, line.id, contact, 'agent')),
    );
    expect(reopen).toEqual(Array(4).fill(conversation));
    const cycles = await migrator.$queryRaw`
      SELECT c.id, c.status, c.bot_enabled, c.realtime_version, m.flow_state, m.version, m.fsm_lock_token
      FROM saas.conversations c JOIN saas.conversation_meta m
        ON (c.tenant_id, c.line_id, c.id) = (m.tenant_id, m.line_id, m.conversation_id)
      WHERE c.tenant_id = ${a.id}::uuid AND c.line_id = ${line.id}::uuid AND c.citizen_id = ${contact}::uuid
    `;
    expect(cycles).toEqual(
      expect.arrayContaining([
        {
          id: conversation,
          status: 'open',
          bot_enabled: false,
          realtime_version: 1,
          flow_state: 'HUMAN_FLOW',
          version: 1,
          fsm_lock_token: null,
        },
        {
          id: historical,
          status: 'closed',
          bot_enabled: false,
          realtime_version: 0,
          flow_state: 'CLOSED',
          version: 0,
          fsm_lock_token: null,
        },
      ]),
    );
    expect(
      await migrator.$queryRaw`SELECT status, close_reason FROM saas.tickets WHERE id = ${ticket}::uuid`,
    ).toEqual([{ status: 'CLOSED', close_reason: 'cycle_restart' }]);
    expect(await activeTicket(a.id, line.id, conversation)).not.toBe(ticket);
  });

  test('isolates assignment, per-membership read state and attachment metadata without exposing object keys', async () => {
    const [x, y] = a.lines;
    const addAssignment = (memberId: string, line: ScenarioLine) => migrator.$executeRaw`
      INSERT INTO saas.conversation_assignments (tenant_id, line_id, conversation_id, membership_id, ticket_id)
      VALUES (${a.id}::uuid, ${line.id}::uuid, ${line.conversation}::uuid, ${memberId}::uuid, ${line.ticket}::uuid)
    `;
    for (const [member, line] of [
      [sharedB, x],
      [restrictedA, y],
    ] as const) {
      await expect(addAssignment(member, line)).rejects.toMatchObject({ meta: { code: '23514' } });
    }
    expect(await addAssignment(restrictedA, x)).toBe(1);
    await migrator.$executeRaw`
      INSERT INTO saas.conversation_reads (tenant_id, line_id, conversation_id, membership_id, last_message_id)
      VALUES (${a.id}::uuid, ${x.id}::uuid, ${x.conversation}::uuid, ${restrictedA}::uuid, ${x.message}::uuid)
    `;
    await request(app)
      .get(detailPath(x))
      .set(headers(a.id, restricted))
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({
          lastReadMessageId: x.message,
          unreadCount: '0',
          assignments: [{ membershipId: restrictedA, ticketId: x.ticket }],
          tickets: [{ id: x.ticket }],
        }),
      );
    await request(app)
      .get(detailPath(x))
      .set(headers(a.id, shared))
      .expect(200)
      .expect((res) =>
        expect(res.body).toMatchObject({ lastReadMessageId: null, unreadCount: '1' }),
      );
    const attachment = detailPath(x) + '/attachments/';
    const file = await request(app)
      .get(attachment + x.attachment)
      .set(headers(a.id, restricted))
      .expect(200);
    expect(file.body).toEqual({
      id: x.attachment,
      messageId: x.message,
      fileName: 'document-A1.pdf',
      mimeType: 'application/pdf',
      sizeBytes: '12',
      createdAt: expect.any(String),
      downloadAvailable: false,
    });
    expect(file.headers['cache-control']).toBe('no-store');
    await request(app)
      .get(attachment + y.attachment)
      .set(headers(a.id, shared))
      .expect(404);
    await request(app)
      .get(attachment + b.lines[0].attachment)
      .set(headers(a.id, shared))
      .expect(404);
    await request(app)
      .get(attachment + x.attachment + '/download')
      .set(headers(a.id, shared))
      .expect(404);
    await expect(
      runtime.$queryRaw`SELECT storage_key FROM saas.conversation_attachments`,
    ).rejects.toMatchObject({ meta: { code: '42501' } });
    expect(
      await migrator.$queryRaw`SELECT storage_key FROM saas.conversation_attachments WHERE id = ${x.attachment}::uuid`,
    ).toEqual([
      {
        storage_key: expect.stringMatching(
          new RegExp(
            '^tenants/' +
              a.id +
              '/communications/' +
              x.id +
              '/' +
              x.conversation +
              '/attachments/[0-9a-f-]+$',
          ),
        ),
      },
    ]);
  });

  test('RLS holds with the runtime role even when SELECT has no tenant or line predicates', async () => {
    const [actor] = await migrator.$queryRaw<{ userId: string; sessionId: string }[]>`
      SELECT u.id AS "userId", s.id AS "sessionId" FROM saas.refresh_sessions s
      JOIN saas.users u ON u.id = s.user_id WHERE u.email = ${fixtureEmail('restricted')}
      ORDER BY s.created_at DESC LIMIT 1
    `;
    const observed = await runtime.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT set_config('nexo.tenant_id', ${a.id}, true), set_config('nexo.user_id', ${actor.userId}, true),
          set_config('nexo.session_id', ${actor.sessionId}, true), set_config('nexo.membership_id', ${restrictedA}, true)
      `;
      return Promise.all([
        tx.$queryRaw`SELECT DISTINCT tenant_id, line_id FROM saas.conversations`,
        tx.$queryRaw`SELECT DISTINCT tenant_id, line_id FROM saas.messages`,
        tx.$queryRaw`SELECT DISTINCT tenant_id, line_id FROM saas.tickets`,
        tx.$queryRaw`SELECT DISTINCT tenant_id, line_id FROM saas.conversation_attachments`,
        tx.$queryRaw`SELECT DISTINCT membership_id FROM saas.conversation_reads`,
      ]);
    });
    for (const rows of observed.slice(0, 4))
      expect(rows).toEqual([{ tenant_id: a.id, line_id: a.lines[0].id }]);
    expect(observed[4]).toEqual([{ membership_id: restrictedA }]);
  });

  test('disabled lines and revoked access hide retained history; runtime pool never retains actor context', async () => {
    const line = b.lines[1];
    await migrator.$executeRaw`UPDATE saas.whatsapp_lines SET enabled = false WHERE id = ${line.id}::uuid`;
    try {
      await request(app)
        .get(lines)
        .set(headers(b.id, shared))
        .expect(200, {
          operational: false,
          items: [{ id: b.lines[0].id, name: 'B line 1' }],
        });
      await request(app).get(detailPath(line)).set(headers(b.id, shared)).expect(404);
      expect(
        await migrator.$queryRaw`SELECT id FROM saas.conversations WHERE id = ${line.conversation}::uuid`,
      ).toEqual([{ id: line.conversation }]);
      expect(
        await migrator.$queryRaw`SELECT phone_number_id FROM saas.whatsapp_lines WHERE id = ${line.id}::uuid`,
      ).toEqual([{ phone_number_id: expect.any(String) }]);
    } finally {
      await migrator.$executeRaw`UPDATE saas.whatsapp_lines SET enabled = true WHERE id = ${line.id}::uuid`;
    }
    await migrator.$executeRaw`
      UPDATE saas.communication_line_memberships SET revoked_at = now()
      WHERE tenant_id = ${a.id}::uuid AND line_id = ${a.lines[0].id}::uuid AND membership_id = ${restrictedA}::uuid
    `;
    await request(app).get(detailPath(a.lines[0])).set(headers(a.id, restricted)).expect(404);
    await request(app).get(detailPath(a.lines[0])).set(headers(a.id, shared)).expect(200);
    await request(app).get(detailPath(line)).set(headers(b.id, shared)).expect(200);
    expect(
      await runtime.$queryRaw`
      SELECT current_user AS role, NULLIF(current_setting('nexo.tenant_id', true), '') AS tenant,
        saas.current_membership() AS membership,
        (SELECT count(id)::text FROM saas.conversations) AS visible,
        (SELECT count(id)::text FROM saas.messages) AS messages
    `,
    ).toEqual([
      { role: 'nexo_runtime', tenant: null, membership: null, visible: '0', messages: '0' },
    ]);
    for (const path of [
      detailPath(line),
      detailPath(line) + '/messages',
      api + '/whatsapp/send',
      api + '/whatsapp/webhook',
    ]) {
      await request(app).post(path).set(headers(b.id, shared)).send({}).expect(404);
    }
  });
});
