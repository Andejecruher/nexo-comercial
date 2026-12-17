import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8F.3 - additive upgrade 103 -> 104 and fresh-deploy verification.
 *
 * A database at migration 103 with existing tenant/outbox rows upgrades to 104
 * without data loss, without granting the new permission to any role, without
 * enabling a tenant capability and with the catalogue seeded all-blocked.
 */
describe('External effects migration upgrade 103 -> 104', () => {
  const database = `nexo_effect_upgrade_${randomUUID().replace(/-/g, '')}`;
  const schemaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-effect-upgrade-'));
  const backendRoot = path.resolve(__dirname, '../../..');
  const tenantId = randomUUID();
  const outboxId = randomUUID();

  let admin: PrismaClient;
  let prisma: PrismaClient;

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    const migrationsSource = path.join(backendRoot, 'prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      const prefix = Number(entry.split('_')[0]);
      if (!Number.isFinite(prefix) || prefix > 103) continue;
      fs.cpSync(path.join(migrationsSource, entry), path.join(tempMigrations, entry), {
        recursive: true,
      });
    }
    fs.copyFileSync(
      path.join(backendRoot, 'prisma/schema.prisma'),
      path.join(schemaDir, 'schema.prisma'),
    );
    const deploy = (schemaPath: string) =>
      execFileSync(
        process.execPath,
        [require.resolve('prisma/build/index.js'), 'migrate', 'deploy', '--schema', schemaPath],
        { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
      );
    deploy(path.join(schemaDir, 'schema.prisma'));
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    // Raw INSERT: this fixture runs against the pre-104 snapshot, where
    // columns added by later migrations (e.g. Phase 4) do not exist yet.
    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, updated_at)
      VALUES (${tenantId}::uuid, 'Legacy tenant', ${`legacy-${randomUUID()}`},
        'legacy@example.test', 'UTC', 'MXN', 'active', now())`;
    const line = await prisma.communicationLine.create({
      data: {
        tenantId,
        displayName: 'Legacy line',
        externalIdentifier: `legacy-line-${randomUUID()}`,
      },
    });
    const citizen = await prisma.citizen.create({
      data: { tenantId, phone: '+529000000001' },
    });
    const conversation = await prisma.conversation.create({
      data: {
        tenantId,
        citizenId: citizen.id,
        communicationLineId: line.id,
        isCanonical: true,
        meta: { create: { tenantId, communicationLineId: line.id } },
      },
    });
    const message = await prisma.message.create({
      data: {
        tenantId,
        conversationId: conversation.id,
        direction: 'inbound',
        body: 'legacy message',
        meta: { eventTimestamp: '0' },
      },
    });
    await prisma.outboxEvent.create({
      data: {
        id: outboxId,
        tenantId,
        conversationId: conversation.id,
        messageId: message.id,
        communicationLineId: line.id,
        phone: '+529999999999',
        payload: { legacy: true },
        idempotencyKey: `legacy-${randomUUID()}`,
      },
    });

    deploy(path.join(backendRoot, 'prisma/schema.prisma'));
  }, 300_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await admin.$executeRawUnsafe(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
             WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
          );
          await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
          break;
        } catch (error) {
          if (attempt === 2) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        }
      }
    }
    await admin.$disconnect();
    fs.rmSync(schemaDir, { recursive: true, force: true });
  });

  it('preserves existing rows and seeds the blocked catalogue without grants', async () => {
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    expect(tenant.name).toBe('Legacy tenant');
    const outbox = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
    expect(outbox.tenantId).toBe(tenantId);

    const catalog = await prisma.providerOperationCatalog.findMany();
    expect(catalog).toHaveLength(12);
    expect(catalog.every((row) => row.availability === 'blocked')).toBe(true);

    const permission = await prisma.permission.findUniqueOrThrow({
      where: { slug: 'tenant.tools.external.execute' },
    });
    expect(
      await prisma.rolePermission.count({ where: { permissionId: permission.id } }),
    ).toBe(0);
    expect(
      await prisma.tenantRolePermission.count({ where: { permissionId: permission.id } }),
    ).toBe(0);
    expect(
      await prisma.tenantCapability.count({
        where: { tenantId, capability: 'external_tools' },
      }),
    ).toBe(0);

    const enumRows = await prisma.$queryRawUnsafe<Array<{ enumlabel: string }>>(
      `SELECT e.enumlabel FROM pg_enum e
       JOIN pg_type t ON t.oid = e.enumtypid
       WHERE t.typname = 'tenant_capability_key'
       ORDER BY e.enumsortorder`,
    );
    expect(enumRows.map((row) => row.enumlabel)).toContain('external_tools');
  });
});
