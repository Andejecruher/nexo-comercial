import { PrismaClient } from '@prisma/client';
import { randomInt, randomUUID } from 'node:crypto';

import { runInTenant } from '../../saas/context';
import { conversationHistory } from '../../saas/conversation-history';
import { simulatedWhatsAppAttention } from '../../saas/whatsapp-events/attention';
import type { InboundEvent } from '../../saas/whatsapp-events/ingress';

function disposable(setting: string, role: string) {
  const url = new URL(process.env[setting] ?? 'invalid-disposable-url');
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/nexo_phase01_saas_test' ||
    url.username !== role
  ) {
    throw new Error('Expected disposable SaaS database and role');
  }
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

const migrator = disposable('SAAS_TEST_MIGRATOR_DATABASE_URL', 'nexo_migrator');
const runtime = disposable('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime');
const worker = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker');
type Message = Extract<InboundEvent, { kind: 'message' }>;
type Scope = { tenantId: string; lineId: string; conversationId: string };

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (!row) throw new Error('Missing fixture row');
  return row;
}

async function fixture() {
  const code = String(randomInt(100_000_000, 1_000_000_000));
  const metaAppId = code + '1';
  const metaWabaId = code + '2';
  const { id: tenantId } = first(
    await migrator.$queryRaw<{ id: string }[]>`
    WITH owner AS (
      INSERT INTO saas.users (email, password_hash)
      VALUES (${'batch-' + randomUUID() + '@example.test'}, 'no-login') RETURNING id
    )
    SELECT saas.provision_tenant((SELECT user_id FROM saas.platform_admins WHERE active LIMIT 1),
      ${'batch-' + code}, 'Simulation fixture', owner.id, 'pro', gen_random_uuid()) AS id FROM owner
  `,
  );
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('app', ${metaAppId}, ${tenantId}::uuid, NULL, NULL),
      ('waba', ${metaWabaId}, ${tenantId}::uuid, 'app', ${metaAppId})
  `;
  const { id: integrationId } = first(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
    VALUES (${tenantId}::uuid, ${metaAppId}, 'Batch fixture') RETURNING id
  `,
  );
  const { id: wabaId } = first(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, ${metaAppId}, ${metaWabaId}) RETURNING id
  `,
  );
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_simulation_gates (tenant_id, integration_id, receive, batches)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, true, true)
  `;
  const events: Message[] = [];
  for (const suffix of ['3', '4']) {
    const phoneNumberId = code + suffix;
    await migrator.$executeRaw`
      INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
      VALUES ('phone', ${phoneNumberId}, ${tenantId}::uuid, 'waba', ${metaWabaId})
    `;
    const { id: lineId } = first(
      await migrator.$queryRaw<{ id: string }[]>`
      INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
      VALUES (${tenantId}::uuid, ${wabaId}::uuid, ${metaWabaId}, ${phoneNumberId}, 'Batch fixture')
      RETURNING id
    `,
    );
    events.push({
      tenantId,
      lineId,
      integrationId,
      metaAppId,
      metaWabaId,
      wabaId,
      phoneNumberId,
      kind: 'message',
      externalId: 'wamid.initial',
      phone: '529621234567',
      occurredAt: '2026-11-15T15:00:00.000Z',
      messageType: 'text',
      body: 'initial',
    });
  }
  return events as [Message, Message];
}

async function actor(line: Message) {
  return first(
    await migrator.$queryRaw<{ userId: string; sessionId: string }[]>`
    WITH person AS (
      INSERT INTO saas.users (email, password_hash)
      VALUES (${'reader-' + randomUUID() + '@example.test'}, 'no-login') RETURNING id, authz_version
    ), member AS (
      INSERT INTO saas.tenant_memberships (tenant_id, user_id)
      SELECT ${line.tenantId}::uuid, id FROM person RETURNING id, tenant_id
    ), grant_role AS (
      INSERT INTO saas.tenant_member_roles (tenant_id, membership_id, role_id)
      SELECT member.tenant_id, member.id, r.id FROM member
      JOIN saas.roles r ON r.tenant_id = member.tenant_id AND r.slug = 'admin'
    ), grant_line AS (
      INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
      SELECT member.tenant_id, ${line.lineId}::uuid, member.id FROM member
    )
    INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
    SELECT id, saas.digest(gen_random_uuid()::text, 'sha256'), authz_version, now() + interval '1 day'
    FROM person RETURNING user_id AS "userId", id AS "sessionId"
  `,
  );
}

async function ingest(...events: Message[]) {
  return first(
    await worker.$queryRaw<{ inserted: number }[]>`
    SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify(events)}::jsonb) AS inserted
  `,
  ).inserted;
}

function schedule(line: Message) {
  return migrator.$queryRaw<
    { id: string; generation: bigint; closes_at: Date; available_at: Date; duration: number }[]
  >`
    SELECT id, generation, closes_at, available_at,
      (1000 * extract(epoch FROM closes_at - opened_at))::int AS duration
    FROM saas.whatsapp_batches
    WHERE (tenant_id, line_id, normalized_phone) = (${line.tenantId}::uuid, ${line.lineId}::uuid, ${line.phone})
    ORDER BY generation
  `;
}

function ready(batch: string) {
  return migrator.$executeRaw`
    UPDATE saas.whatsapp_batches SET available_at = clock_timestamp() WHERE id = ${batch}::uuid
  `;
}

function claim(batch: string) {
  return worker.$queryRaw<{ token: string }[]>`
    SELECT token FROM saas.claim_simulated_whatsapp_batch(${batch}::uuid, 30)
  `;
}

async function drain(batch: string) {
  await ready(batch);
  const { token } = first(await claim(batch));
  await expect(worker.$queryRaw`
    SELECT saas.process_simulated_whatsapp_batch(${batch}::uuid, ${token}::uuid) AS result
  `).resolves.toEqual([{ result: 'completed' }]);
}

async function configureWindow(line: Message, idleMs: number, maxWaitMs: number) {
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_simulation_gates SET batch_window_ms = ${idleMs}::int, batch_max_wait_ms = ${maxWaitMs}::int
    WHERE (tenant_id, integration_id) = (${line.tenantId}::uuid, ${line.integrationId}::uuid)
  `;
}

beforeAll(async () => {
  const rows = await migrator.$queryRaw<{ cluster: string; role: string }[]>`
    SELECT current_setting('cluster_name') AS cluster, current_user AS role
  `;
  expect(rows).toEqual([
    { cluster: expect.stringMatching(/^nexo-phase01-/), role: 'nexo_migrator' },
  ]);
});
afterAll(async () =>
  Promise.all([migrator.$disconnect(), runtime.$disconnect(), worker.$disconnect()]),
);

it('extends idle readiness only for the receiving tenant, line and normalized phone', async () => {
  const [line, otherLine] = await fixture();
  const [otherTenant] = await fixture();
  await configureWindow(line, 3_000, 30_000);
  const otherPhone = { ...line, phone: '529627654321', externalId: 'wamid.other-phone' };
  expect(await ingest(line, otherLine, otherTenant, otherPhone)).toBe(4);
  const [current, ...otherWindows] = await Promise.all(
    [line, otherLine, otherTenant, otherPhone].map(schedule),
  );
  const batch = first(current!);
  expect(batch.duration).toBe(3000);
  // Backdate the opening to simulate elapsed idle time without sleeping.
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_batches SET opened_at = opened_at - interval '1 second',
      closes_at = closes_at - interval '1 second', available_at = available_at - interval '1 second'
    WHERE id = ${batch.id}::uuid
  `;
  const oldDeadline = first(await schedule(line)).closes_at;
  expect(await ingest({ ...line, externalId: 'wamid.extend' })).toBe(1);
  const windows = await schedule(line);
  expect(windows).toHaveLength(1);
  expect(windows[0]).toMatchObject({ id: batch.id, generation: 1n });
  expect(windows[0]!.closes_at.getTime()).toBeGreaterThan(oldDeadline.getTime());
  expect(windows[0]!.available_at).toEqual(windows[0]!.closes_at);
  await expect(Promise.all([otherLine, otherTenant, otherPhone].map(schedule))).resolves.toEqual(
    otherWindows,
  );
});

it('seals at max wait, fences the next generation, and drains every accepted record', async () => {
  const [line] = await fixture();
  await configureWindow(line, 10_000, 15_000);
  await ingest(line);
  const original = first(await schedule(line));
  expect(original.duration).toBe(10_000);
  // A policy change must not expand or replace an already-open generation's timing.
  await configureWindow(line, 6_000, 35_000);
  // Put the first generation just before its fixed hard cap; its idle extension would pass it.
  await migrator.$executeRaw`
    WITH tick AS (SELECT clock_timestamp() AS stamp)
    UPDATE saas.whatsapp_batches SET opened_at = tick.stamp - interval '12 seconds',
      closes_at = tick.stamp + interval '1 second', available_at = tick.stamp + interval '1 second'
    FROM tick WHERE id = ${original.id}::uuid
  `;
  expect(await ingest({ ...line, externalId: 'wamid.at-cap' })).toBe(1);
  const capped = first(await schedule(line));
  expect(capped).toMatchObject({ id: original.id, duration: 15_000 });
  expect(capped.available_at).toEqual(capped.closes_at);
  // Move the generation past the hard cap without waiting on a wall clock.
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_batches SET opened_at = opened_at - interval '20 seconds',
      closes_at = closes_at - interval '20 seconds', available_at = available_at - interval '20 seconds'
    WHERE id = ${capped.id}::uuid
  `;
  expect(await ingest({ ...line, externalId: 'wamid.after-cap' })).toBe(1);
  const windows = await schedule(line);
  expect(windows.map(({ generation }) => generation)).toEqual([1n, 2n]);
  const successor = windows[1]!;
  expect(successor.duration).toBe(6_000);
  await ready(successor.id);
  await expect(claim(successor.id)).resolves.toEqual([]);
  await drain(capped.id);
  await drain(successor.id);
  await expect(migrator.$queryRaw`
    SELECT external_message_id FROM saas.messages WHERE line_id = ${line.lineId}::uuid ORDER BY external_message_id
  `).resolves.toEqual([
    { external_message_id: 'wamid.after-cap' },
    { external_message_id: 'wamid.at-cap' },
    { external_message_id: 'wamid.initial' },
  ]);
});

it('uses the shorter max wait at opening and defaults fresh integration gates to immediate work', async () => {
  const [line] = await fixture();
  const [defaultLine] = await fixture();
  await configureWindow(line, 10_000, 2_000);
  expect(await ingest(line)).toBe(1);
  expect(first(await schedule(line)).duration).toBe(2000);
  expect(await ingest(defaultLine, { ...defaultLine, externalId: 'wamid.immediate-second' })).toBe(
    2,
  );
  const immediate = await schedule(defaultLine);
  expect(immediate.map(({ generation, duration }) => ({ generation, duration }))).toEqual([
    { generation: 1n, duration: 0 },
    { generation: 2n, duration: 0 },
  ]);
  await expect(claim(immediate[0]!.id)).resolves.toEqual([{ token: expect.any(String) }]);
  await expect(claim(immediate[1]!.id)).resolves.toEqual([]);
});

it('recontacts resolved history and links the new inbound to one fresh active ticket', async () => {
  const [line] = await fixture();
  expect(await ingest(line)).toBe(1);
  await drain(first(await schedule(line)).id);
  const original = first(
    await migrator.$queryRaw<{ conversation_id: string; ticket_id: string }[]>`
    SELECT conversation_id, ticket_id FROM saas.ticket_messages WHERE line_id = ${line.lineId}::uuid
  `,
  );
  await migrator.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE saas.conversations SET status = 'resolved' WHERE id = ${original.conversation_id}::uuid`;
    await tx.$executeRaw`
      UPDATE saas.tickets SET status = 'RESOLVED', closed_at = clock_timestamp()
      WHERE id = ${original.ticket_id}::uuid
    `;
  });
  const recontact = { ...line, externalId: 'wamid.recontact', body: 'recontact' };
  expect(await ingest(recontact)).toBe(1);
  await drain((await schedule(line))[1]!.id);
  expect(await ingest(recontact)).toBe(0);
  await expect(migrator.$queryRaw`
    SELECT id, status, is_canonical, bot_enabled FROM saas.conversations WHERE line_id = ${line.lineId}::uuid
  `).resolves.toEqual([
    { id: original.conversation_id, status: 'open', is_canonical: true, bot_enabled: false },
  ]);
  await expect(migrator.$queryRaw`
    SELECT m.body, m.conversation_id, t.id AS ticket_id, t.status FROM saas.messages m
    JOIN saas.ticket_messages tm ON (tm.tenant_id, tm.line_id, tm.conversation_id, tm.message_id) =
      (m.tenant_id, m.line_id, m.conversation_id, m.id)
    JOIN saas.tickets t ON t.id = tm.ticket_id
    WHERE m.line_id = ${line.lineId}::uuid ORDER BY m.body
  `).resolves.toEqual([
    { ...original, body: 'initial', status: 'RESOLVED' },
    {
      conversation_id: original.conversation_id,
      ticket_id: expect.not.stringMatching(original.ticket_id),
      body: 'recontact',
      status: 'OPEN',
    },
  ]);
});

it('counts an older inbound committed after marking read without reordering history or marking another member read', async () => {
  const [line, sibling] = await fixture();
  const [reader, otherReader] = await Promise.all([actor(line), actor(line)]);
  expect(await ingest(line)).toBe(1);
  await drain(first(await schedule(line)).id);
  const { id: conversationId } = first(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT id FROM saas.conversations WHERE line_id = ${line.lineId}::uuid
  `,
  );
  const scope: Scope = { tenantId: line.tenantId, lineId: line.lineId, conversationId };
  const attention = (principal: typeof reader) =>
    runInTenant(runtime, principal, line.tenantId, randomUUID(), undefined, (tx) =>
      simulatedWhatsAppAttention.markRead(tx, scope),
    );
  const detail = (principal: typeof reader) =>
    runInTenant(runtime, principal, line.tenantId, randomUUID(), undefined, (tx, context) =>
      conversationHistory.detail(tx, { ...scope, ...context }),
    );
  const list = (lineId: string) =>
    runInTenant(runtime, reader, line.tenantId, randomUUID(), undefined, (tx, context) =>
      conversationHistory.list(tx, { lineId, ...context }, { limit: 5, scope: 'all' }),
    );
  const history = () =>
    runInTenant(runtime, reader, line.tenantId, randomUUID(), undefined, (tx, context) =>
      conversationHistory.messages(tx, { ...scope, ...context }, { limit: 5 }),
    );
  const displayed = first((await history()).items);
  // It has already reached the durable inbox, but isn't part of visible history at mark time.
  expect(
    await ingest({
      ...line,
      externalId: 'wamid.late',
      occurredAt: '2026-11-15T14:00:00.000Z',
      body: 'late',
    }),
  ).toBe(1);
  await attention(reader);
  await expect(detail(reader)).resolves.toMatchObject({
    lastReadMessageId: displayed.id,
    unreadCount: '0',
  });
  await drain((await schedule(line))[1]!.id);
  await expect(detail(reader)).resolves.toMatchObject({
    lastReadMessageId: displayed.id,
    unreadCount: '1',
  });
  await expect(list(line.lineId)).resolves.toMatchObject({
    items: [{ id: conversationId, unreadCount: '1' }],
  });
  await expect(list(sibling.lineId)).rejects.toMatchObject({ status: 404 });
  await expect(history()).resolves.toMatchObject({
    items: [{ id: displayed.id }, { body: 'late' }],
  });
  await attention(reader);
  await attention(reader);
  await expect(detail(reader)).resolves.toMatchObject({
    lastReadMessageId: displayed.id,
    unreadCount: '0',
  });
  await expect(detail(otherReader)).resolves.toMatchObject({
    lastReadMessageId: null,
    unreadCount: '2',
  });
});

it('does not expose private ordering columns or a read count without current line authority', async () => {
  const [line, sibling] = await fixture();
  const reader = await actor(line);
  await expect(runtime.$queryRaw`SELECT inbound_ordinal FROM saas.messages`).rejects.toMatchObject({
    meta: { code: '42501' },
  });
  await expect(
    runtime.$queryRaw`SELECT last_inbound_ordinal FROM saas.conversation_reads`,
  ).rejects.toMatchObject({
    meta: { code: '42501' },
  });
  await expect(
    runInTenant(
      runtime,
      reader,
      line.tenantId,
      randomUUID(),
      undefined,
      (tx) => tx.$queryRaw`
      SELECT saas.conversation_unread_count(${line.tenantId}::uuid, ${sibling.lineId}::uuid, gen_random_uuid()) AS count
    `,
    ),
  ).resolves.toEqual([{ count: null }]);
});
