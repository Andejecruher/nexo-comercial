import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8E.1 - 97 -> 98 upgrade verification.
 *
 * Migration 98 changes ONE catalogue data row. A database with real event
 * evidence upgrades without losing it and without granting a permission or
 * enabling a tenant capability.
 */
describe('Inbound event catalogue upgrade 97 → 98', () => {
  const database = `inbound_event_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `inbound-event-upgrade-${randomUUID()}`);
  const short = randomUUID().slice(0, 8);
  const tenant = randomUUID();
  const event = randomUUID();
  const citizen = randomUUID();
  const conversation = randomUUID();
  const payload = { text: 'preserved evidence' };
  const payloadHash = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');

  let admin: PrismaClient;
  let prisma: PrismaClient;

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    const migrationsSource = path.resolve(__dirname, '../../../prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      const prefix = Number(entry.split('_')[0]);
      if (!Number.isFinite(prefix) || prefix > 97) continue;
      fs.cpSync(path.join(migrationsSource, entry), path.join(tempMigrations, entry), {
        recursive: true,
      });
    }
    fs.copyFileSync(
      path.resolve(__dirname, '../../../prisma/schema.prisma'),
      path.join(schemaDir, 'schema.prisma'),
    );
    const deploy = (schemaPath = path.join(schemaDir, 'schema.prisma')) =>
      execFileSync(
        process.execPath,
        [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', schemaPath],
        { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
      );
    deploy();
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, updated_at)
      VALUES (${tenant}::uuid, ${`Tenant ${short}`}, ${`tenant-${short}`},
        ${`tenant-${short}@example.test`}, 'UTC', 'MXN', 'active', now())`;
    await prisma.$executeRaw`
      INSERT INTO citizens (id, citizen_tenant_id, name, updated_at)
      VALUES (${citizen}::uuid, ${tenant}::uuid, 'Citizen', now())`;
    await prisma.$executeRaw`
      INSERT INTO conversations (id, conversation_tenant_id, citizen_id, updated_at)
      VALUES (${conversation}::uuid, ${tenant}::uuid, ${citizen}::uuid, now())`;
    await prisma.$executeRaw`
      INSERT INTO workflow_event_inbox
        (id, tenant_id, event_type, resource_kind, resource_id, producer, occurred_at,
         payload, payload_hash, status)
      VALUES
        (${event}::uuid, ${tenant}::uuid, 'customer.information_provided',
         'conversation', ${conversation}::uuid, 'manual_resume', now(),
         ${JSON.stringify(payload)}::jsonb, ${payloadHash}, 'pending')`;

    const before = await prisma.$queryRaw<{ status: string }[]>`
      SELECT status FROM workflow_event_catalog
      WHERE event_type = 'conversation.message_received'`;
    expect(before[0]?.status).toBe('blocked');

    deploy(path.resolve(__dirname, '../../../prisma/schema.prisma'));
  }, 300_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
      );
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    }
    await admin.$disconnect();
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves event evidence and flips only the catalogue row', async () => {
    const preserved = await prisma.workflowEventInbox.findUniqueOrThrow({
      where: { id: event },
    });
    expect(preserved.tenantId).toBe(tenant);
    expect(preserved.status).toBe('pending');
    expect(preserved.payloadHash).toBe(payloadHash);

    const catalog = await prisma.workflowEventCatalog.findUniqueOrThrow({
      where: { eventType: 'conversation.message_received' },
    });
    expect(catalog.status).toBe('enabled');
    expect(catalog.manualResume).toBe(false);
    expect(catalog.producer).toBe('inbound_provider');
  });

  it('grants no permission and enables no tenant capability', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { slug: 'tenant.workflows.execution.resume' },
    });
    expect(
      await prisma.tenantRolePermission.count({ where: { permissionId: permission.id } }),
    ).toBe(0);
    expect(
      await prisma.tenantCapability.count({
        where: { capability: 'workflows_execution', enabled: true },
      }),
    ).toBe(0);
  });
});
