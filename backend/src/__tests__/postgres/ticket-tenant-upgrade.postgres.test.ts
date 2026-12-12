import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { historicalNotificationWhere } from '../../controllers/notifications.controller';

/**
 * Phase 2.5B upgrade verification: a database migrated to 73 (the previous
 * chain) with legacy fixtures must upgrade to 74 without changing data.
 *
 * Only raw SQL is used before 74 because the generated Prisma Client already
 * expects the new columns.
 */
describe('Ticket tenant ownership migration upgrade', () => {
  const database = `ticket_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `ticket-upgrade-${randomUUID()}`);
  let admin: PrismaClient;
  let prisma: PrismaClient;

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const short = randomUUID().slice(0, 6);
  const userA = randomUUID();
  const citizenA = randomUUID();
  const citizenB = randomUUID();
  const citizenHist = randomUUID();
  const conversationA = randomUUID();
  const conversationHist = randomUUID();
  const ticketA = randomUUID();
  const ticketHist = randomUUID();
  const messageA = randomUUID();
  const notificationA = randomUUID();
  const notificationHist = randomUUID();

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    // Build a migration chain that stops at 73, regardless of how many
    // migrations were added later (74, 75, 76, 77, ...). Skipping a fixed list
    // silently breaks when a new migration depends on an earlier skipped one.
    const migrationsSource = path.resolve(__dirname, '../../../prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      if (Number(entry.split('_')[0]) > 73) continue;
      fs.cpSync(path.join(migrationsSource, entry), path.join(tempMigrations, entry), {
        recursive: true,
      });
    }
    fs.copyFileSync(
      path.resolve(__dirname, '../../../prisma/schema.prisma'),
      path.join(schemaDir, 'schema.prisma'),
    );

    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        path.join(schemaDir, 'schema.prisma'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );

    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    // Legacy fixtures written against the 73 physical schema.
    await prisma.$executeRawUnsafe(`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, created_at, updated_at)
      VALUES
        ('${tenantA}', 'Upgrade A', 'upgrade-a-${database}', 'a@example.test', 'UTC', 'MXN', 'active', now(), now()),
        ('${tenantB}', 'Upgrade B', 'upgrade-b-${database}', 'b@example.test', 'UTC', 'MXN', 'active', now(), now())
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO users (id, email, hashed_password, is_active, is_superuser, created_at, updated_at)
      VALUES ('${userA}', 'upgrade-${database}@example.test', 'x', true, false, now(), now())
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO tenant_memberships (id, tenant_id, user_id, status, created_at, updated_at)
      VALUES (gen_random_uuid(), '${tenantA}', '${userA}', 'active', now(), now())
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO citizens (id, citizen_tenant_id, phone, source_channel, lead_status, consent_given, interests, created_at, updated_at)
      VALUES
        ('${citizenA}', '${tenantA}', '+525500001', 'whatsapp', 'new', false, '{}', now(), now()),
        ('${citizenB}', '${tenantB}', '+525500002', 'whatsapp', 'new', false, '{}', now(), now()),
        ('${citizenHist}', NULL, '+525500003', 'whatsapp', 'new', false, '{}', now(), now())
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO conversations (id, conversation_tenant_id, citizen_id, status, channel, is_canonical, attendance_mode, bot_enabled, realtime_version, created_at, updated_at)
      VALUES
        ('${conversationA}', '${tenantA}', '${citizenA}', 'open', 'whatsapp', true, 'bot', true, 0, now(), now()),
        ('${conversationHist}', NULL, '${citizenHist}', 'open', 'whatsapp', true, 'bot', true, 0, now(), now())
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO tickets (id, conversation_id, citizen_id, folio, status, priority, source, created_at, updated_at)
      VALUES
        ('${ticketA}', '${conversationA}', '${citizenA}', 'UP-A-${short}', 'OPEN', 'MEDIUM', 'WHATSAPP', now(), now()),
        ('${ticketHist}', '${conversationHist}', '${citizenHist}', 'UP-H-${short}', 'OPEN', 'MEDIUM', 'WHATSAPP', now(), now())
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO messages (id, tenant_id, conversation_id, ticket_id, body, direction, message_type, meta, created_at)
      VALUES ('${messageA}', '${tenantA}', '${conversationA}', '${ticketA}', 'legacy', 'inbound', 'text', '{}', now())
    `);
    await prisma.$executeRawUnsafe(`
      INSERT INTO notifications (id, event_id, type, ticket_id, conversation_id, occurred_at, created_at)
      VALUES
        ('${notificationA}', '${randomUUID()}', 'ticket.created', '${ticketA}', '${conversationA}', now(), now()),
        ('${notificationHist}', '${randomUUID()}', 'ticket.created', '${ticketHist}', '${conversationHist}', now(), now())
    `);

    // Real upgrade to 74.
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        path.resolve(__dirname, '../../../prisma/schema.prisma'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );
  }, 180000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}"`);
      await admin.$disconnect();
    }
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves every legacy fixture and leaves ownership unassigned', async () => {
    const tickets = await prisma.$queryRawUnsafe<Array<{ id: string; tenant_id: string | null }>>(
      'SELECT id, tenant_id FROM tickets ORDER BY id',
    );
    expect(tickets).toHaveLength(2);
    expect(tickets.every((row) => row.tenant_id === null)).toBe(true);

    expect(await prisma.message.count({ where: { id: messageA } })).toBe(1);
    expect(await prisma.notification.count({ where: { id: notificationA } })).toBe(1);
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: notificationA } })).tenantId)
      .toBeNull();
  });

  it('installs the ownership constraints, indexes and triggers', async () => {
    const constraints = await prisma.$queryRawUnsafe<Array<{ conname: string }>>(
      `SELECT conname FROM pg_constraint WHERE conname IN (
        'tickets_tenant_id_fkey','tickets_tenant_conversation_fkey',
        'tickets_tenant_citizen_fkey','tickets_tenant_department_fkey',
        'messages_tenant_ticket_fkey','notifications_tenant_ticket_fkey',
        'notifications_ticket_id_fkey'
      ) ORDER BY conname`,
    );
    expect(constraints.map((row) => row.conname)).toEqual([
      'messages_tenant_ticket_fkey',
      'notifications_tenant_ticket_fkey',
      'notifications_ticket_id_fkey',
      'tickets_tenant_citizen_fkey',
      'tickets_tenant_conversation_fkey',
      'tickets_tenant_department_fkey',
      'tickets_tenant_id_fkey',
    ]);

    const indexes = await prisma.$queryRawUnsafe<Array<{ indexname: string }>>(
      `SELECT indexname FROM pg_indexes WHERE tablename IN ('tickets','notifications')
       AND indexname IN ('uq_tickets_tenant_folio','uq_tickets_historical_folio','uq_tickets_tenant_id_id')
       ORDER BY indexname`,
    );
    expect(indexes.map((row) => row.indexname)).toEqual([
      'uq_tickets_historical_folio',
      'uq_tickets_tenant_folio',
      'uq_tickets_tenant_id_id',
    ]);

    const triggers = await prisma.$queryRawUnsafe<Array<{ tgname: string }>>(
      `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN (
        'tickets_tenant_owner_immutable','tickets_owner_consistent',
        'tickets_assignee_membership_consistent','ticket_messages_owner_consistent',
        'messages_ticket_owner_consistent','conversations_active_ticket_consistent',
        'notifications_tenant_owner_immutable','notifications_ticket_owner_consistent'
      ) ORDER BY tgname`,
    );
    expect(triggers).toHaveLength(8);
  });

  it('rejects new cross-tenant writes while historical rows stay valid', async () => {
    // Backfilling the legacy ticket is allowed only because its parents agree.
    await prisma.$executeRawUnsafe(
      `UPDATE tickets SET tenant_id = '${tenantA}' WHERE id = '${ticketA}'`,
    );
    // Reassigning or clearing afterwards is rejected.
    await expect(
      prisma.$executeRawUnsafe(`UPDATE tickets SET tenant_id = '${tenantB}' WHERE id = '${ticketA}'`),
    ).rejects.toThrow();
    await expect(
      prisma.$executeRawUnsafe(`UPDATE tickets SET tenant_id = NULL WHERE id = '${ticketA}'`),
    ).rejects.toThrow();

    // A new ticket cannot bridge tenant A conversation and tenant B citizen.
    await expect(
      prisma.$executeRawUnsafe(`
        INSERT INTO tickets (id, tenant_id, conversation_id, citizen_id, folio, status, priority, source, created_at, updated_at)
        VALUES (gen_random_uuid(), '${tenantA}', '${conversationA}', '${citizenB}', 'UP-X-${short}', 'CLOSED', 'MEDIUM', 'WHATSAPP', now(), now())
      `),
    ).rejects.toThrow();

    // A pre-existing notification without owner whose ticket became private is
    // excluded from the historical feed; a genuinely historical one remains.
    const feed = await prisma.notification.findMany({ where: historicalNotificationWhere() });
    expect(feed.some((row) => row.id === notificationA)).toBe(false);
    expect(feed.some((row) => row.id === notificationHist)).toBe(true);

    // The historical ticket remains readable and updatable.
    const updated = await prisma.$executeRawUnsafe(
      `UPDATE tickets SET status = 'CLOSED' WHERE id = '${ticketHist}'`,
    );
    expect(updated).toBe(1);
  });
});
