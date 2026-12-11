import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { InboundIngestionService } from '../../services/ingress/inbound-ingestion.service';
import { RealtimeNotifier } from '../../services/realtime/realtime-notifier.service';
import { TicketService } from '../../services/tickets/ticket.service';
import { historicalPlatformTicketScope } from '../../repositories/ticket-scope';
import type { PrismaService } from '../../services/prisma.service';
import { TenantCapabilityService } from '../../services/tenants/tenant-capability.service';
import type { ParsedWebhookMessage } from '../../utils/wa-message-parser';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

/**
 * Phase 2.4J.1 — inbound capability enforcement on real PostgreSQL.
 *
 * A parked event must exist durably with its owner and produce no commercial
 * effect. Resuming after enablement must stay idempotent and tenant-owned.
 */
const admin = new PrismaClient();
const database = `nexo_inbound_cap_${randomUUID().replace(/-/g, '')}`;
const suffix = randomUUID().slice(0, 8);

let db: PrismaClient;
let capabilities: TenantCapabilityService;
let ingestion: InboundIngestionService;
let tenantA: string;
let tenantB: string;
let lineA: { id: string; phoneNumberId: string };
let lineB: { id: string; phoneNumberId: string };
let actor: string;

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
    profileName: 'Inbound Capability',
    message: {
      id: wamid,
      type: 'text',
      from: phone,
      timestamp: String(Math.floor(Date.now() / 1000)),
      text: { body: 'hola' },
    },
  };
}

async function makeTenant(label: string, status: 'active' | 'suspended'): Promise<string> {
  const tenant = await db.tenant.create({
    data: {
      name: `Inbound ${label} ${suffix}`,
      slug: `inbound-${label}-${suffix}-${randomUUID().slice(0, 4)}`,
      contactEmail: `inbound-${label}-${suffix}@example.test`,
      timezone: 'UTC',
      currency: 'MXN',
      status,
    },
  });
  return tenant.id;
}

async function makeLine(tenantId: string): Promise<{ id: string; phoneNumberId: string }> {
  const phoneNumberId = `wa-in-${randomUUID()}`;
  const line = await db.communicationLine.create({
    data: {
      tenantId,
      displayName: 'Inbound line',
      externalIdentifier: phoneNumberId,
      whatsappPhoneNumberId: phoneNumberId,
    },
  });
  return { id: line.id, phoneNumberId };
}

async function commercialCounts(tenantId: string) {
  const [citizens, conversations, messages, tickets, outbox] = await Promise.all([
    db.citizen.count({ where: { tenantId } }),
    db.conversation.count({ where: { tenantId } }),
    db.message.count({ where: { tenantId } }),
    db.ticket.count({ where: { conversation: { tenantId } } }),
    db.outboxEvent.count({ where: { tenantId } }),
  ]);
  return { citizens, conversations, messages, tickets, outbox };
}

beforeAll(async () => {
  const url = await migrateIsolatedDatabase(admin, database);
  db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  capabilities = new TenantCapabilityService(db as unknown as PrismaService);
  ingestion = new InboundIngestionService(
    db as unknown as PrismaService,
    new RealtimeNotifier(undefined, true),
    new TicketService(db as never, historicalPlatformTicketScope('test.inbound-capability', 'write')),
    capabilities,
  );
  tenantA = await makeTenant('a', 'active');
  tenantB = await makeTenant('b', 'active');
  lineA = await makeLine(tenantA);
  lineB = await makeLine(tenantB);
  const user = await db.user.create({
    data: {
      email: `inbound-cap-${suffix}@example.test`,
      hashedPassword: 'test-only-hash',
      isActive: true,
    },
  });
  actor = user.id;
  await capabilities.setEnabled({
    tenantId: tenantA,
    capability: 'messaging_inbound',
    enabled: false,
    actorUserId: actor,
  });
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await dropIsolatedDatabase(admin, database);
  await admin.$disconnect();
});

describe('inbound capability', () => {
  it('parks the authenticated event without creating commercial effects', async () => {
    const parsed = inbound(lineA, `+5255${Date.now()}1`);
    const event = await ingestion.ingest(parsed, randomUUID());

    expect(event.tenantId).toBe(tenantA);
    expect(event.communicationLineId).toBe(lineA.id);
    expect(event.ingestedAt).toBeNull();
    expect(event.messageId).toBeNull();
    expect(await commercialCounts(tenantA)).toEqual({
      citizens: 0,
      conversations: 0,
      messages: 0,
      tickets: 0,
      outbox: 0,
    });
  });

  it('resumes idempotently after enablement, preserving owner', async () => {
    const parsed = inbound(lineA, `+5255${Date.now()}2`);
    const parked = await ingestion.ingest(parsed, randomUUID());
    expect(parked.ingestedAt).toBeNull();

    await capabilities.setEnabled({
      tenantId: tenantA,
      capability: 'messaging_inbound',
      enabled: true,
      actorUserId: actor,
    });

    const resumed = await ingestion.ingest(parsed, randomUUID());
    expect(resumed.id).toBe(parked.id);
    expect(resumed.tenantId).toBe(tenantA);
    expect(resumed.ingestedAt).not.toBeNull();

    const replay = await ingestion.ingest(parsed, randomUUID());
    expect(replay.messageId).toBe(resumed.messageId);
    const counts = await commercialCounts(tenantA);
    expect(counts.messages).toBe(1);
    expect(counts.conversations).toBe(1);
    expect(counts.citizens).toBe(1);

    const message = await db.message.findUniqueOrThrow({ where: { id: resumed.messageId! } });
    expect(message.tenantId).toBe(tenantA);
  });

  it('keeps tenants independent', async () => {
    await capabilities.setEnabled({
      tenantId: tenantB,
      capability: 'messaging_inbound',
      enabled: true,
      actorUserId: actor,
    });
    const parsed = inbound(lineB, `+5255${Date.now()}3`);
    const event = await ingestion.ingest(parsed, randomUUID());
    expect(event.tenantId).toBe(tenantB);
    expect(event.ingestedAt).not.toBeNull();
    const message = await db.message.findUniqueOrThrow({ where: { id: event.messageId! } });
    expect(message.tenantId).toBe(tenantB);
  });

  it('parks events of a suspended tenant', async () => {
    const suspended = await makeTenant('c', 'suspended');
    const line = await makeLine(suspended);
    const event = await ingestion.ingest(inbound(line, `+5255${Date.now()}4`), randomUUID());
    expect(event.ingestedAt).toBeNull();
    expect(await commercialCounts(suspended)).toEqual({
      citizens: 0,
      conversations: 0,
      messages: 0,
      tickets: 0,
      outbox: 0,
    });
  });
});
