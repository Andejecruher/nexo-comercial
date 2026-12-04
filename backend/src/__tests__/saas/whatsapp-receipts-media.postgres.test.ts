import { PrismaClient } from '@prisma/client';
import { createHash, randomInt, randomUUID } from 'node:crypto';

import { runInTenant } from '../../saas/context';
import { createSimulatedWhatsAppBatchRunner } from '../../saas/whatsapp-events/batches';
import type { InboundEvent } from '../../saas/whatsapp-events/ingress';
import {
  createSimulatedWhatsAppMediaRunner,
  createSimulatedWhatsAppMediaSource,
  readSimulatedWhatsAppAttachment,
  simulationMediaReadPermission,
} from '../../saas/whatsapp-events/media';
import { createSimulatedWhatsAppReceiptRunner } from '../../saas/whatsapp-events/receipts';
import {
  createSimulatedWhatsAppSendRunner,
  queueSimulatedWhatsAppText,
} from '../../saas/whatsapp-events/send';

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
const phone = '529622224466';
const good = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const sha256 = createHash('sha256').update(good).digest('base64');
type Message = Extract<InboundEvent, { kind: 'message' }>;
type Receipt = Extract<InboundEvent, { kind: 'receipt' }>;
type MediaJob = {
  id: string;
  conversation_id: string;
  message_id: string;
  attachment_id: string | null;
  state: string;
};

function only<T>(rows: T[]) {
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function fixture(media = false) {
  const code = String(randomInt(100_000_000, 999_999_999));
  const { id: userId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.users (email, password_hash) VALUES (${'wa-test-' + randomUUID() + '@example.test'}, 'fixture-only')
    RETURNING id
  `,
  );
  const { id: tenantId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT saas.provision_tenant((SELECT user_id FROM saas.platform_admins WHERE active LIMIT 1),
      ${'wa-media-' + code}, 'Simulation fixture', ${userId}::uuid, 'pro', gen_random_uuid()) AS id
  `,
  );
  const metaAppId = code + '1';
  const metaWabaId = code + '2';
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
    VALUES ('app', ${metaAppId}, ${tenantId}::uuid, NULL, NULL),
      ('waba', ${metaWabaId}, ${tenantId}::uuid, 'app', ${metaAppId})
  `;
  const { id: integrationId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_integrations (tenant_id, meta_app_id, name)
    VALUES (${tenantId}::uuid, ${metaAppId}, 'Simulation fixture') RETURNING id
  `,
  );
  const { id: wabaId } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    INSERT INTO saas.whatsapp_business_accounts (tenant_id, integration_id, meta_app_id, waba_id)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, ${metaAppId}, ${metaWabaId}) RETURNING id
  `,
  );
  const actor = only(
    await migrator.$queryRaw<{ userId: string; membershipId: string; sessionId: string }[]>`
    WITH session AS (
      INSERT INTO saas.refresh_sessions (user_id, token_hash, authz_version, expires_at)
      SELECT id, saas.digest(gen_random_uuid()::text, 'sha256'), authz_version, now() + interval '1 day'
      FROM saas.users WHERE id = ${userId}::uuid RETURNING id, user_id
    )
    SELECT session.user_id AS "userId", m.id AS "membershipId", session.id AS "sessionId"
    FROM session JOIN saas.tenant_memberships m ON (m.tenant_id, m.user_id) = (${tenantId}::uuid, session.user_id)
  `,
  );
  const lines: Message[] = [];
  for (const suffix of ['31', '32']) {
    const phoneNumberId = code + suffix;
    await migrator.$executeRaw`
      INSERT INTO saas.whatsapp_asset_claims (kind, external_id, tenant_id, parent_kind, parent_external_id)
      VALUES ('phone', ${phoneNumberId}, ${tenantId}::uuid, 'waba', ${metaWabaId})
    `;
    const { id: lineId } = only(
      await migrator.$queryRaw<{ id: string }[]>`
      INSERT INTO saas.whatsapp_lines (tenant_id, account_id, waba_id, phone_number_id, name)
      VALUES (${tenantId}::uuid, ${wabaId}::uuid, ${metaWabaId}, ${phoneNumberId}, 'Fixture line') RETURNING id
    `,
    );
    await migrator.$executeRaw`
      INSERT INTO saas.communication_line_memberships (tenant_id, line_id, membership_id)
      VALUES (${tenantId}::uuid, ${lineId}::uuid, ${actor.membershipId}::uuid)
    `;
    lines.push({
      kind: 'message',
      tenantId,
      integrationId,
      metaAppId,
      wabaId,
      metaWabaId,
      lineId,
      phoneNumberId,
      phone,
      externalId: 'fixture-inbound',
      occurredAt: new Date().toISOString(),
      messageType: 'text',
      body: 'fixture',
    });
  }
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_simulation_gates
      (tenant_id, integration_id, receive, batches, send, media, batch_window_ms)
    VALUES (${tenantId}::uuid, ${integrationId}::uuid, true, true, true, ${media}, 3000)
  `;
  return { actor, a: lines[0]!, b: lines[1]! };
}

async function allow(line: Message, actor: { membershipId: string }, permission: string) {
  await migrator.$executeRaw`
    INSERT INTO saas.role_permissions (tenant_id, role_id, permission_slug)
    SELECT tenant_id, role_id, ${permission} FROM saas.tenant_member_roles
    WHERE (tenant_id, membership_id) = (${line.tenantId}::uuid, ${actor.membershipId}::uuid)
    ON CONFLICT DO NOTHING
  `;
}

async function ingest(...events: InboundEvent[]) {
  return only(
    await worker.$queryRaw<{ count: number }[]>`
    SELECT saas.accept_simulated_whatsapp_delivery(${JSON.stringify(events)}::jsonb) AS count
  `,
  ).count;
}

async function applyInbound(line: Message) {
  const { id } = only(
    await migrator.$queryRaw<{ id: string }[]>`
    UPDATE saas.whatsapp_batches SET available_at = clock_timestamp()
    WHERE line_id = ${line.lineId}::uuid AND state = 'pending' RETURNING id
  `,
  );
  expect(await createSimulatedWhatsAppBatchRunner(worker).tick(id)).toBe('completed');
  return only(
    await migrator.$queryRaw<{ id: string }[]>`
    SELECT id FROM saas.conversations WHERE line_id = ${line.lineId}::uuid
  `,
  ).id;
}

beforeAll(async () => {
  expect(
    await migrator.$queryRaw`
    SELECT current_setting('cluster_name') AS cluster, current_user AS role
  `,
  ).toEqual([{ cluster: expect.stringMatching(/^nexo-phase01-/), role: 'nexo_migrator' }]);
});
afterAll(async () =>
  Promise.all([migrator.$disconnect(), runtime.$disconnect(), worker.$disconnect()]),
);

it('reconciles receipts only to the accepted scoped send, recovers early and unknown events, and never regresses', async () => {
  const { a, b, actor } = await fixture();
  const extra = (await fixture()).a;
  const id = 'sim-shared-fixture-id';
  const processor = createSimulatedWhatsAppReceiptRunner(worker);
  await allow(a, actor, 'communications.simulation.send');
  await ingest(a, b);
  const use = async (line: Message) => {
    const conversation = await applyInbound(line);
    return (
      await runInTenant(runtime, actor, line.tenantId, randomUUID(), undefined, (tx, scope) =>
        queueSimulatedWhatsAppText(tx, scope, line.lineId, conversation, 'fixture-key', {
          body: 'fixture reply',
        }),
      )
    ).id;
  };
  const first = await use(a);
  const second = await use(b);
  const dispatcher = createSimulatedWhatsAppSendRunner(worker, {
    mode: 'simulation',
    send: async () => ({ kind: 'accepted', externalId: id }),
  });

  const receipt = (
    line: Message,
    status: Receipt['status'],
    occurredAt: string,
    externalId = id,
  ): Receipt => ({
    ...line,
    kind: 'receipt',
    status,
    occurredAt,
    externalId,
  });
  async function accept(event: Receipt) {
    await ingest(event);
    return only(
      await migrator.$queryRaw<{ id: string }[]>`
      SELECT id FROM saas.whatsapp_inbox WHERE kind = 'receipt' AND line_id = ${event.lineId}::uuid
        AND external_id = ${event.externalId} AND normalized_phone = ${event.phone}
        AND occurred_at = ${new Date(event.occurredAt)} AND payload->>'status' = ${event.status}
    `,
    ).id;
  }
  const recent = '2025-01-01T00:00:03Z';
  const early = { ...receipt(a, 'delivered', recent), providerEventId: 'fixture-delivered-id' };
  const earlyId = await accept(early);
  expect(await ingest(early)).toBe(0);
  expect(await ingest({ ...early, status: 'sent', occurredAt: '2025-01-01T00:00:09Z' })).toBe(0);
  expect(await processor.tick(earlyId)).toBe('pending');
  expect(await dispatcher.tick(first)).toBe('accepted');
  expect(await dispatcher.tick(second)).toBe('accepted');

  // An edit to CRM history cannot change the original dispatch recipient.
  await migrator.$executeRaw`
    UPDATE saas.citizens SET phone = '529622224467' WHERE tenant_id = ${a.tenantId}::uuid AND phone = ${phone}
  `;

  const rejected = await accept(receipt(a, 'failed', '2025-01-01T00:00:02Z'));
  expect(await processor.tick(rejected)).toBe('applied');
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_inbox SET receipt_available_at = clock_timestamp() WHERE id = ${earlyId}::uuid
  `;
  expect(await processor.tick(earlyId)).toBe('applied');
  expect(await processor.tick(await accept(receipt(a, 'read', '2025-01-01T00:00:01Z')))).toBe(
    'applied',
  );
  expect(await processor.tick(await accept(receipt(a, 'sent', '2025-01-01T00:00:04Z')))).toBe(
    'duplicate_or_stale',
  );
  expect(await processor.tick(await accept(receipt(a, 'failed', '2025-01-01T00:00:05Z')))).toBe(
    'duplicate_or_stale',
  );
  expect(await processor.tick(await accept(receipt(a, 'read', '2025-01-01T00:00:06Z')))).toBe(
    'duplicate_or_stale',
  );

  const wrongPhone = await accept({ ...early, phone: '529622224467' });
  expect(await processor.tick(wrongPhone)).toBe('pending');
  expect(await processor.tick(await accept(receipt(extra, 'read', recent)))).toBe('pending');
  expect(await processor.tick(await accept(receipt(a, 'read', recent, a.externalId)))).toBe(
    'pending',
  );
  await expect(ingest({ ...early, integrationId: extra.integrationId })).rejects.toMatchObject({
    meta: { code: '42501' },
  });
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_inbox SET receipt_attempts = 15, receipt_available_at = clock_timestamp()
    WHERE id = ${wrongPhone}::uuid
  `;
  expect(await processor.tick(wrongPhone)).toBe('unmatched');
  expect(await processor.tick(wrongPhone)).toBe('idle');

  const states = async (line: Message) =>
    (
      await migrator.$queryRaw<{ status: string }[]>`
    SELECT status FROM saas.message_statuses WHERE line_id = ${line.lineId}::uuid ORDER BY created_at, id
  `
    ).map(({ status }) => status);
  expect(await states(a)).toEqual(['sent', 'failed', 'delivered', 'read']);
  expect(await states(b)).toEqual(['sent']);
  expect(await states(extra)).toEqual([]);
  await expect(
    runtime.$queryRaw`SELECT saas.process_simulated_whatsapp_receipt(NULL)`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });
});

it('atomically validates and stores media, rejects stale leases, and rechecks line/session access at download', async () => {
  const { a, b, actor } = await fixture(true);
  const message = (key: string, digest = sha256): Message => ({
    ...a,
    externalId: key,
    messageType: 'image',
    media: {
      id: key,
      mime_type: 'image/png',
      sha256: digest,
      filename: '../unsafe.png',
    },
  });
  const original = message('sim-media-main');
  const retry = message('sim-media-retry');
  const badDigest = message('sim-media-bad-digest', 'invalid');
  const badMime = message('sim-media-bad-mime');
  const tooLarge = message('sim-media-too-large');
  const laterBlocked = message('sim-media-gate-disabled');
  expect(await ingest(original, original, retry, badDigest, badMime, tooLarge, laterBlocked)).toBe(
    6,
  );
  await applyInbound(a);
  async function job(providerId: string) {
    return only(
      await migrator.$queryRaw<MediaJob[]>`
      SELECT j.id, j.conversation_id, j.message_id, j.attachment_id, j.state FROM saas.whatsapp_media_jobs j
      JOIN saas.whatsapp_inbox i ON i.id = j.inbox_id
      WHERE j.line_id = ${a.lineId}::uuid AND i.external_id = ${providerId}
    `,
    );
  }
  const scope = {
    tenantId: a.tenantId,
    lineId: a.lineId,
    integrationId: a.integrationId,
    accountId: a.wabaId,
    phoneNumberId: a.phoneNumberId,
    mediaId: original.externalId,
  };
  const available = createSimulatedWhatsAppMediaRunner(
    worker,
    createSimulatedWhatsAppMediaSource([
      { ...scope, bytes: good, mimeType: 'image/png' },
      { ...scope, bytes: good, mimeType: 'image/png', mediaId: retry.externalId },
      { ...scope, bytes: good, mimeType: 'image/png', mediaId: badDigest.externalId },
      {
        ...scope,
        bytes: Buffer.from('not a png'),
        mimeType: 'image/png',
        mediaId: badMime.externalId,
      },
      {
        ...scope,
        bytes: Buffer.alloc(1_048_577),
        mimeType: 'image/png',
        mediaId: tooLarge.externalId,
      },
    ]),
  );
  const candidate = await job(original.externalId);
  const lease = only(
    await worker.$queryRaw<{ token: string }[]>`
    SELECT token FROM saas.claim_simulated_whatsapp_media(${candidate.id}::uuid)
  `,
  );
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_media_jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = ${candidate.id}::uuid
  `;
  expect(await available.tick(candidate.id)).toBe('available');
  expect(await available.tick(candidate.id)).toBe('idle');
  await expect(worker.$queryRaw`
    SELECT saas.finish_simulated_whatsapp_media(${candidate.id}::uuid, ${lease.token}::uuid, 'image/png', ${good}::bytea) AS status
  `).resolves.toEqual([{ status: 'stale' }]);

  const retryJob = await job(retry.externalId);
  const empty = createSimulatedWhatsAppMediaRunner(worker, createSimulatedWhatsAppMediaSource());
  expect(await empty.tick(retryJob.id)).toBe('pending');
  expect(await available.tick(retryJob.id)).toBe('idle');
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_media_jobs SET available_at = clock_timestamp() WHERE id = ${retryJob.id}::uuid
  `;
  expect(await available.tick(retryJob.id)).toBe('available');
  for (const invalid of [badDigest, badMime, tooLarge]) {
    const rejected = await job(invalid.externalId);
    expect(await available.tick(rejected.id)).toBe('failed');
    expect(await job(invalid.externalId)).toMatchObject({ attachment_id: null, state: 'failed' });
  }

  const stored = await job(original.externalId);
  const download = (line = a.lineId, messageId = stored.message_id, tenant = a.tenantId) =>
    runInTenant(runtime, actor, tenant, randomUUID(), undefined, (tx, context) =>
      readSimulatedWhatsAppAttachment(
        tx,
        context,
        line,
        stored.conversation_id,
        messageId,
        stored.attachment_id!,
      ),
    );
  await expect(download()).rejects.toMatchObject({ status: 404 });
  await allow(a, actor, simulationMediaReadPermission);
  await expect(download()).rejects.toMatchObject({ status: 404 });
  await migrator.$executeRaw`
    INSERT INTO saas.whatsapp_media_download_grants (tenant_id, line_id, membership_id)
    VALUES (${a.tenantId}::uuid, ${a.lineId}::uuid, ${actor.membershipId}::uuid)
  `;
  await expect(download()).resolves.toEqual({
    bytes: good,
    mimeType: 'image/png',
    fileName: 'attachment.png',
  });
  await expect(download(b.lineId)).rejects.toMatchObject({ status: 404 });
  await expect(download(a.lineId, randomUUID())).rejects.toMatchObject({ status: 404 });
  await expect(download(a.lineId, stored.message_id, randomUUID())).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    worker.$queryRaw`SELECT content FROM saas.whatsapp_media_jobs`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });
  await expect(
    runtime.$queryRaw`SELECT content FROM saas.whatsapp_media_jobs`,
  ).rejects.toMatchObject({ meta: { code: '42501' } });
  const blockedJob = await job(laterBlocked.externalId);
  const blockedLease = only(
    await worker.$queryRaw<{ token: string }[]>`
    SELECT token FROM saas.claim_simulated_whatsapp_media(${blockedJob.id}::uuid)
  `,
  );
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_simulation_gates SET media = false
    WHERE (tenant_id, integration_id) = (${a.tenantId}::uuid, ${a.integrationId}::uuid)
  `;
  await expect(download()).rejects.toMatchObject({ status: 404 });
  await expect(worker.$queryRaw`
    SELECT saas.finish_simulated_whatsapp_media(
      ${blockedJob.id}::uuid, ${blockedLease.token}::uuid, 'image/png', ${good}::bytea) AS state
  `).resolves.toEqual([{ state: 'blocked' }]);
  expect(await job(laterBlocked.externalId)).toMatchObject({
    attachment_id: null,
    state: 'blocked',
  });
  await migrator.$executeRaw`
    UPDATE saas.whatsapp_simulation_gates SET media = true
    WHERE (tenant_id, integration_id) = (${a.tenantId}::uuid, ${a.integrationId}::uuid)
  `;
  await migrator.$executeRaw`
    UPDATE saas.refresh_sessions SET revoked_at = clock_timestamp() WHERE id = ${actor.sessionId}::uuid
  `;
  await expect(download()).rejects.toMatchObject({ status: 403 });
});
