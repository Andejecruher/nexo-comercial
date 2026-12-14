import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { InboundIngestionService } from '../../services/ingress/inbound-ingestion.service';
import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
import { TicketService } from '../../services/tickets/ticket.service';
import { historicalPlatformTicketScope } from '../../repositories/ticket-scope';
import type { PrismaService } from '../../services/prisma.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import { InboxProcessorService } from '../../services/events/inbox-processor.service';
import type { ParsedWebhookMessage } from '../../utils/wa-message-parser';
import { env } from '../../config/env.config';
import { AppError } from '../../utils/app-error';
import { withEnvConfig } from '../helpers/with-env';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.7B.1 / SI-02 parity suite.
 *
 * The same persisted event must reach the same execute/park decision through
 * Cloud Tasks, internal polling, batching and lease recovery. The transport is
 * never an input and the webhook payload never changes the owner.
 */
const admin = new PrismaClient();
const database = `nexo_inbox_parity_${randomUUID().replace(/-/g, '')}`;
const suffix = randomUUID().slice(0, 8);

let db: PrismaClient;
let capabilities: TenantCapabilityService;
let ingestion: InboundIngestionService;
let actor: string;
let restoreEnv: () => void;

type TenantFixture = { id: string; line: { id: string; phoneNumberId: string } };

function inbound(
  line: { phoneNumberId: string },
  phone: string,
  wamid = `wamid-${randomUUID()}`,
): ParsedWebhookMessage {
  return {
    wamid,
    phone,
    timestamp: String(Math.floor(Date.now() / 1000)),
    phoneNumberId: line.phoneNumberId,
    profileName: 'Inbox Parity',
    message: {
      id: wamid,
      type: 'text',
      from: phone,
      timestamp: String(Math.floor(Date.now() / 1000)),
      text: { body: 'hola' },
    },
  };
}

async function makeTenant(
  label: string,
  status: 'active' | 'suspended' = 'active',
): Promise<TenantFixture> {
  const tenant = await db.tenant.create({
    data: {
      name: `Parity ${label} ${suffix}`,
      slug: `parity-${label}-${suffix}-${randomUUID().slice(0, 4)}`,
      contactEmail: `parity-${label}-${suffix}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status,
    },
  });
  const phoneNumberId = `wa-parity-${randomUUID()}`;
  const line = await db.communicationLine.create({
    data: {
      tenantId: tenant.id,
      displayName: `Parity line ${label}`,
      externalIdentifier: phoneNumberId,
      whatsappPhoneNumberId: phoneNumberId,
    },
  });
  return { id: tenant.id, line: { id: line.id, phoneNumberId } };
}

async function setInbound(tenantId: string, enabled: boolean): Promise<void> {
  await capabilities.setEnabled({
    tenantId,
    capability: 'messaging_inbound',
    enabled,
    actorUserId: actor,
  });
}

function processor(options: { resumeIngestion?: boolean } = {}) {
  return new InboxProcessorService(
    db as unknown as PrismaService,
    {} as never,
    {} as never,
    new RealtimeNotifier(undefined, true),
    undefined,
    undefined,
    undefined,
    {
      pollIntervalMs: 5,
      tenantCapabilities: capabilities,
      ...(options.resumeIngestion
        ? { resumeIngestion: (message: ParsedWebhookMessage, correlationId: string) => ingestion.ingest(message, correlationId) }
        : {}),
    },
  );
}

function stubOrchestrator(service: InboxProcessorService) {
  const handleInboundMessage = jest.fn(async () => undefined);
  const handleInboundBatch = jest.fn(async () => undefined);
  (service as unknown as { buildOrchestrator: () => Promise<unknown> }).buildOrchestrator =
    async () => ({ handleInboundMessage, handleInboundBatch });
  return { handleInboundMessage, handleInboundBatch };
}

async function poll(service: InboxProcessorService): Promise<void> {
  await (service as unknown as { processNextBatch: () => Promise<void> }).processNextBatch();
}

async function event(id: string) {
  return db.inboxEvent.findUniqueOrThrow({ where: { id } });
}

beforeAll(async () => {
  // Force the single-turn path so Cloud Tasks and polling are compared directly.
  // The batching path is exercised explicitly through processBatch.
  restoreEnv = withEnvConfig(env, { BATCHING_WINDOW_MS: 0 });
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  capabilities = new TenantCapabilityService(db as unknown as PrismaService);
  ingestion = new InboundIngestionService(
    db as unknown as PrismaService,
    new RealtimeNotifier(undefined, true),
    new TicketService(db as never, historicalPlatformTicketScope('test.inbox-parity', 'write')),
    capabilities,
  );
  const user = await db.user.create({
    data: {
      email: `inbox-parity-${suffix}@example.test`,
      hashedPassword: 'test-only-hash',
      isActive: true,
    },
  });
  actor = user.id;
}, 60_000);

afterAll(async () => {
  restoreEnv?.();
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('SI-02 inbox execution parity', () => {
  it('Cloud Tasks processes an authorized event', async () => {
    const tenant = await makeTenant('ct-ok');
    await setInbound(tenant.id, true);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}01`), randomUUID());
    const service = processor();
    const calls = stubOrchestrator(service);

    await expect(service.processEventById(created.id)).resolves.toBe('processed');
    expect(calls.handleInboundMessage).toHaveBeenCalledTimes(1);
    expect((await event(created.id)).status).toBe('processed');
  });

  it('polling processes an authorized event', async () => {
    const tenant = await makeTenant('poll-ok');
    await setInbound(tenant.id, true);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}02`), randomUUID());
    const service = processor();
    const calls = stubOrchestrator(service);

    await poll(service);
    expect(calls.handleInboundMessage).toHaveBeenCalledTimes(1);
    expect((await event(created.id)).status).toBe('processed');
  });

  it('Cloud Tasks parks when inbound is disabled', async () => {
    const tenant = await makeTenant('ct-park');
    await setInbound(tenant.id, false);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}03`), randomUUID());
    const service = processor();
    const calls = stubOrchestrator(service);

    await expect(service.processEventById(created.id)).resolves.toBe('noop');
    expect(calls.handleInboundMessage).not.toHaveBeenCalled();
    const parked = await event(created.id);
    expect(parked.status).toBe('pending');
    expect(parked.tenantId).toBe(tenant.id);
    expect(parked.lastError).toBe('INBOUND_PARK_INBOUND_CAPABILITY_DISABLED');
    expect(await db.message.count({ where: { tenantId: tenant.id } })).toBe(0);
  });

  it('polling parks under the same condition (SI-02 regression)', async () => {
    const tenant = await makeTenant('poll-park');
    await setInbound(tenant.id, false);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}04`), randomUUID());
    const service = processor();
    const calls = stubOrchestrator(service);

    await poll(service);
    expect(calls.handleInboundMessage).not.toHaveBeenCalled();
    const parked = await event(created.id);
    expect(parked.status).toBe('pending');
    expect(parked.tenantId).toBe(tenant.id);
    expect(parked.lastError).toBe('INBOUND_PARK_INBOUND_CAPABILITY_DISABLED');
    expect(await db.message.count({ where: { tenantId: tenant.id } })).toBe(0);
  });

  it('a suspended tenant produces no effect from either path', async () => {
    const tenant = await makeTenant('suspended', 'suspended');
    const first = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}05`), randomUUID());
    const second = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}06`), randomUUID());
    const service = processor();
    const calls = stubOrchestrator(service);

    await expect(service.processEventById(first.id)).resolves.toBe('noop');
    await poll(service);
    expect(calls.handleInboundMessage).not.toHaveBeenCalled();
    expect((await event(first.id)).lastError).toBe('INBOUND_PARK_TENANT_NOT_ACTIVE');
    expect((await event(second.id)).lastError).toBe('INBOUND_PARK_TENANT_NOT_ACTIVE');
  });

  it('a disabled line produces no effect', async () => {
    const tenant = await makeTenant('line-off');
    await setInbound(tenant.id, true);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}07`), randomUUID());
    await db.communicationLine.update({ where: { id: tenant.line.id }, data: { isActive: false } });
    const service = processor();
    const calls = stubOrchestrator(service);

    await poll(service);
    expect(calls.handleInboundMessage).not.toHaveBeenCalled();
    expect((await event(created.id)).lastError).toBe('INBOUND_PARK_LINE_INACTIVE');
  });

  it('a legitimate historical event keeps its behaviour', async () => {
    const phoneNumberId = `wa-legacy-${randomUUID()}`;
    await db.communicationLine.create({
      data: { displayName: 'Legacy line', externalIdentifier: phoneNumberId },
    });
    const created = await ingestion.ingest(
      inbound({ phoneNumberId }, `+5255${Date.now()}08`),
      randomUUID(),
    );
    expect(created.tenantId).toBeNull();
    const service = processor();
    const calls = stubOrchestrator(service);

    await poll(service);
    expect(calls.handleInboundMessage).toHaveBeenCalledTimes(1);
    expect((await event(created.id)).status).toBe('processed');
  });

  it('a private event never falls back to historical', async () => {
    const tenantA = await makeTenant('priv-a');
    const tenantB = await makeTenant('priv-b');
    await setInbound(tenantA.id, true);
    const created = await ingestion.ingest(inbound(tenantA.line, `+5255${Date.now()}09`), randomUUID());

    // The database itself rejects a cross-tenant line reference...
    await expect(
      db.$executeRawUnsafe(
        'UPDATE inbox_events SET communication_line_id = $1::uuid WHERE id = $2::uuid',
        tenantB.line.id,
        created.id,
      ),
    ).rejects.toThrow(/cross-tenant inbox line reference/);

    // ...and an event that lost its line cannot be treated as historical.
    await db.$executeRawUnsafe(
      'UPDATE inbox_events SET communication_line_id = NULL WHERE id = $1::uuid',
      created.id,
    );
    const service = processor();
    const calls = stubOrchestrator(service);

    await poll(service);
    expect(calls.handleInboundMessage).not.toHaveBeenCalled();
    expect((await event(created.id)).lastError).toBe('INBOUND_PARK_EVENT_OWNER_MISSING');
  });

  it('batch processing preserves the same guarantees', async () => {
    const tenant = await makeTenant('batch-park');
    await setInbound(tenant.id, true);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}10`), randomUUID());
    const message = await db.message.findUniqueOrThrow({ where: { id: created.messageId! } });
    const key = `v1:${tenant.id}:${tenant.line.id}:${message.conversationId}`;
    await db.batchWindow.create({
      data: { key, batchGeneration: 1, batchReadyAt: new Date(Date.now() - 1_000) },
    });
    await db.inboxEvent.update({
      where: { id: created.id },
      data: { batchKey: key, batchGeneration: 1 },
    });
    await setInbound(tenant.id, false);
    const service = processor();
    const calls = stubOrchestrator(service);

    await expect(service.processBatch(key, 1)).resolves.toBe('noop');
    expect(calls.handleInboundBatch).not.toHaveBeenCalled();
    expect((await event(created.id)).status).toBe('pending');
    expect((await event(created.id)).lastError).toBe('INBOUND_PARK_INBOUND_CAPABILITY_DISABLED');
  });

  it('parks unavailable private AI turns without consuming the inbox retry budget', async () => {
    const tenant = await makeTenant('ai-runtime-park');
    await setInbound(tenant.id, true);
    const created = await ingestion.ingest(inbound(tenant.line, '+525512345679'), randomUUID());
    const service = processor();
    const calls = stubOrchestrator(service);
    calls.handleInboundMessage.mockRejectedValueOnce(
      new AppError('Private AI runtime is disabled', 409, 'TENANT_AWARE_INBOUND_BLOCKED'),
    );
    await expect(service.processEventById(created.id)).resolves.toBe('processed');
    expect(await event(created.id)).toMatchObject({
      status: 'pending', retryCount: 0, lastError: 'INBOUND_PARK_AI_RUNTIME_BLOCKED',
      tenantId: tenant.id, communicationLineId: tenant.line.id,
    });
  });

  it('scopes same-phone batches by persisted tenant, line and conversation even with altered task input', async () => {
    const [a, b] = await Promise.all([makeTenant('batch-A'), makeTenant('batch-B')]);
    await Promise.all([setInbound(a.id, true), setInbound(b.id, true)]);
    const lineId = `extra-${randomUUID()}`;
    const extra = await db.communicationLine.create({ data: {
      tenantId: a.id, displayName: 'Second line', externalIdentifier: lineId, whatsappPhoneNumberId: lineId,
    } });
    const service = processor();
    const calls = stubOrchestrator(service);
    const phone = '+525512345678';
    const inputs = [inbound(a.line, phone), inbound(b.line, phone), inbound({ phoneNumberId: lineId }, phone), inbound(a.line, phone)];
    const restore = withEnvConfig(env, { BATCHING_WINDOW_MS: 5_000 });
    try {
      const events = [];
      for (const message of inputs) {
        const stored = await ingestion.ingest(message, randomUUID());
        await service.enqueue({ ...message, phone: 'forged', phoneNumberId: b.line.phoneNumberId }, stored.id);
        events.push(await event(stored.id));
      }
      const [first, second, third, fourth] = events;
      expect(new Set(events.map((row) => row.batchKey)).size).toBe(3);
      expect(first.batchKey).toBe(fourth.batchKey);
      expect(third.batchKey?.startsWith(`v1:${a.id}:${extra.id}:`)).toBe(true);
      await expect(db.$executeRaw`UPDATE inbox_events SET batch_key = ${first.batchKey} WHERE id = ${second.id}::uuid`)
        .rejects.toMatchObject({ meta: { code: '23514' } });
      await db.batchWindow.updateMany({
        where: { key: { in: [first.batchKey!, second.batchKey!, third.batchKey!] } },
        data: { batchReadyAt: new Date(0) },
      });
      for (const row of [first, second, third]) {
        await expect(service.processBatch(row.batchKey!, row.batchGeneration!)).resolves.toBe('processed');
      }
      const groups = (calls.handleInboundBatch.mock.calls as unknown as [string, ParsedWebhookMessage[]][])
        .map(([, fragments]) => fragments.map((fragment) => fragment.wamid));
      expect(groups).toEqual([[inputs[0].wamid, inputs[3].wamid], [inputs[1].wamid], [inputs[2].wamid]]);
      expect(await db.batchWindowClaim.count({
        where: { key: { in: [first.batchKey!, second.batchKey!, third.batchKey!] }, completedAt: { not: null } },
      })).toBe(3);
    } finally {
      restore();
    }
  });

  it('lease recovery reapplies authorization', async () => {
    const tenant = await makeTenant('lease');
    await setInbound(tenant.id, false);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}11`), randomUUID());
    await db.inboxEvent.update({
      where: { id: created.id },
      data: {
        status: 'processing',
        lockedAt: new Date(Date.now() - 10 * 60_000),
        lockedBy: 'dead-worker',
      },
    });
    const service = processor();
    const calls = stubOrchestrator(service);

    await poll(service);
    expect(calls.handleInboundMessage).not.toHaveBeenCalled();
    const parked = await event(created.id);
    expect(parked.status).toBe('pending');
    expect(parked.lockedBy).toBeNull();
  });

  it('a parked event is recoverable and does not duplicate the message', async () => {
    const tenant = await makeTenant('recover');
    await setInbound(tenant.id, false);
    const message = inbound(tenant.line, `+5255${Date.now()}12`);
    const created = await ingestion.ingest(message, randomUUID());
    expect((await event(created.id)).ingestedAt).toBeNull();

    await setInbound(tenant.id, true);
    const service = processor({ resumeIngestion: true });
    const calls = stubOrchestrator(service);

    await poll(service);
    expect(calls.handleInboundMessage).toHaveBeenCalledTimes(1);
    expect((await event(created.id)).status).toBe('processed');
    expect((await event(created.id)).ingestedAt).not.toBeNull();
    expect(await db.message.count({ where: { tenantId: tenant.id } })).toBe(1);

    // A second replay of the same wamid must stay idempotent.
    await ingestion.ingest(message, randomUUID());
    expect(await db.message.count({ where: { tenantId: tenant.id } })).toBe(1);
  });

  it('two workers never process the same event twice', async () => {
    const tenant = await makeTenant('workers');
    await setInbound(tenant.id, true);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}13`), randomUUID());
    const first = processor();
    const second = processor();
    const callsA = stubOrchestrator(first);
    const callsB = stubOrchestrator(second);

    await Promise.all([poll(first), poll(second)]);
    expect(callsA.handleInboundMessage.mock.calls.length + callsB.handleInboundMessage.mock.calls.length).toBe(1);
    expect((await event(created.id)).status).toBe('processed');
  });

  it('the payload cannot change the persisted owner', async () => {
    const tenantA = await makeTenant('payload-a');
    const tenantB = await makeTenant('payload-b');
    await setInbound(tenantA.id, true);
    await setInbound(tenantB.id, true);
    const parsed = inbound(tenantA.line, `+5255${Date.now()}14`);
    const created = await ingestion.ingest(parsed, randomUUID());
    // Tampered payload claims tenant B / line B. Persisted ownership wins.
    await db.inboxEvent.update({
      where: { id: created.id },
      data: {
        payload: {
          ...parsed,
          phoneNumberId: tenantB.line.phoneNumberId,
          tenantId: tenantB.id,
        } as never,
      },
    });
    const service = processor();
    const calls = stubOrchestrator(service);

    await poll(service);
    expect(calls.handleInboundMessage).toHaveBeenCalledTimes(1);
    expect((await event(created.id)).tenantId).toBe(tenantA.id);
  });

  it('a parked event backs off without consuming retry budget and without busy-looping', async () => {
    const tenant = await makeTenant('parked-backoff');
    await setInbound(tenant.id, false);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}15`), randomUUID());
    const service = processor();
    stubOrchestrator(service);

    await expect(service.processEventById(created.id)).resolves.toBe('noop');
    const first = await event(created.id);
    expect(first.status).toBe('pending');
    expect(first.retryCount).toBe(0);
    expect(first.parkCount).toBe(1);
    expect(first.parkedUntil!.getTime()).toBeGreaterThan(Date.now());

    // A redelivery before the backoff expires is a no-op: no new attempt, no
    // retry consumption, no cursor move.
    await expect(service.processEventById(created.id)).resolves.toBe('noop');
    const second = await event(created.id);
    expect(second.retryCount).toBe(0);
    expect(second.parkCount).toBe(1);
    expect(second.parkedUntil!.getTime()).toBe(first.parkedUntil!.getTime());

    // Polling does not select it before the backoff either.
    await poll(service);
    expect((await event(created.id)).parkCount).toBe(1);

    // Bounded recovery: once the backoff elapses and authorization returns,
    // the same event is processed exactly once.
    await db.inboxEvent.update({
      where: { id: created.id },
      data: { parkedUntil: new Date(Date.now() - 1_000) },
    });
    await setInbound(tenant.id, true);
    const recovery = processor();
    const calls = stubOrchestrator(recovery);
    await poll(recovery);
    expect(calls.handleInboundMessage).toHaveBeenCalledTimes(1);
    expect((await event(created.id)).status).toBe('processed');
  });

  it('repeated parking grows the bounded backoff and never increments retryCount', async () => {
    const tenant = await makeTenant('parked-growth');
    await setInbound(tenant.id, false);
    const created = await ingestion.ingest(inbound(tenant.line, `+5255${Date.now()}16`), randomUUID());
    const service = processor();
    stubOrchestrator(service);

    await service.processEventById(created.id);
    const first = await event(created.id);
    await db.inboxEvent.update({
      where: { id: created.id },
      data: { parkedUntil: new Date(Date.now() - 1_000) },
    });
    await service.processEventById(created.id);
    const second = await event(created.id);

    expect(second.parkCount).toBe(2);
    expect(second.retryCount).toBe(0);
    expect(second.parkedUntil!.getTime()).toBeGreaterThan(first.parkedUntil!.getTime());
    // Ceiling is enforced: the second delay is at most the configured max + jitter.
    expect(second.parkedUntil!.getTime() - Date.now()).toBeLessThanOrEqual(
      env.INBOX_PARKED_BACKOFF_MAX_SECONDS * 1000 + env.INBOX_PARKED_BACKOFF_SECONDS * 200,
    );
  });
});
