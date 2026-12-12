import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.6B upgrade verification: a database migrated to 77 with legacy
 * campaign fixtures upgrades to 78 without changing or assigning data.
 *
 * Only raw SQL is used before 78 because the generated Prisma Client already
 * expects the new ownership columns.
 */
describe('Campaign tenant ownership migration upgrade', () => {
  const database = `campaign_upgrade_${randomUUID().replaceAll('-', '')}`;
  const schemaDir = path.join(os.tmpdir(), `campaign-upgrade-${randomUUID()}`);
  let admin: PrismaClient;
  let prisma: PrismaClient;

  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const short = randomUUID().slice(0, 8);
  const userA = randomUUID();
  const userDual = randomUUID();
  const lineA = randomUUID();
  const lineB = randomUUID();
  const lineHist = randomUUID();
  const citizenA = randomUUID();
  const citizenHist = randomUUID();
  const campaignA = randomUUID();
  const campaignHist = randomUUID();
  const recipientA = randomUUID();
  const recipientHist = randomUUID();
  const attachmentA = randomUUID();
  const attachmentHist = randomUUID();
  const templateA = `900${short}`;
  const templateHist = `901${short}`;
  const phoneA = '3000000001';
  const phoneB = '3000000002';
  const phoneHist = '3000000003';

  beforeAll(async () => {
    admin = new PrismaClient();
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${database}`;
    url.searchParams.delete('schema');

    // Stop the chain at 77 regardless of how many migrations exist later.
    const migrationsSource = path.resolve(__dirname, '../../../prisma/migrations');
    const tempMigrations = path.join(schemaDir, 'migrations');
    fs.mkdirSync(tempMigrations, { recursive: true });
    for (const entry of fs.readdirSync(migrationsSource)) {
      if (Number(entry.split('_')[0]) > 77) continue;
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

    // Legacy fixtures written against the 77 physical schema.
    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, created_at, updated_at)
      VALUES (${tenantA}::uuid, 'Upgrade A', ${`upgrade-a-${database}`}, 'a@example.test', 'UTC', 'MXN', 'active', now(), now()),
             (${tenantB}::uuid, 'Upgrade B', ${`upgrade-b-${database}`}, 'b@example.test', 'UTC', 'MXN', 'active', now(), now())`;
    await prisma.$executeRaw`
      INSERT INTO users (id, email, hashed_password, created_at, updated_at)
      VALUES (${userA}::uuid, ${`ua-${database}@example.test`}, 'hash', now(), now()),
             (${userDual}::uuid, ${`ud-${database}@example.test`}, 'hash', now(), now())`;
    await prisma.$executeRaw`
      INSERT INTO communication_lines
        (id, communication_line_tenant_id, external_identifier, display_name, updated_at,
         whatsapp_business_account_id, whatsapp_phone_number_id, whatsapp_app_secret, whatsapp_access_token)
      VALUES (${lineA}::uuid, ${tenantA}::uuid, ${`ext-a-${short}`}, 'Line A', now(), '3100000001', ${phoneA}, 'secret', 'token'),
             (${lineB}::uuid, ${tenantB}::uuid, ${`ext-b-${short}`}, 'Line B', now(), '3100000002', ${phoneB}, 'secret', 'token'),
             (${lineHist}::uuid, NULL, ${`ext-h-${short}`}, 'Line H', now(), '3100000003', ${phoneHist}, 'secret', 'token')`;
    await prisma.$executeRaw`
      INSERT INTO citizens (id, citizen_tenant_id, phone, created_at, updated_at)
      VALUES (${citizenA}::uuid, ${tenantA}::uuid, ${`+5255${short}01`}, now(), now()),
             (${citizenHist}::uuid, NULL, ${`+5255${short}02`}, now(), now())`;
    await prisma.$executeRaw`
      INSERT INTO campaigns
        (id, name, purpose, line_id, phone_number_id, template_id, template_snapshot, mappings,
         source, status, total, created_by, idempotency_key, request_hash, consent_confirmed_at, created_at, updated_at)
      VALUES (${campaignA}::uuid, 'Legacy A', 'purpose', ${lineA}::uuid, ${phoneA}, ${templateA}, '{}'::jsonb, '{}'::jsonb,
              'csv', 'queued', 1, ${userA}::uuid, ${randomUUID()}::uuid, 'hash', now(), now(), now()),
             (${campaignHist}::uuid, 'Legacy H', 'purpose', ${lineHist}::uuid, ${phoneHist}, ${templateHist}, '{}'::jsonb, '{}'::jsonb,
              'csv', 'completed', 1, ${userA}::uuid, ${randomUUID()}::uuid, 'hash', now(), now(), now())`;
    await prisma.$executeRaw`
      INSERT INTO campaign_recipients
        (id, campaign_id, citizen_id, phone, variables, updated_at)
      VALUES (${recipientA}::uuid, ${campaignA}::uuid, ${citizenA}::uuid, '5215500000001', '{}'::jsonb, now()),
             (${recipientHist}::uuid, ${campaignHist}::uuid, ${citizenHist}::uuid, '5215500000002', '{}'::jsonb, now())`;
    await prisma.$executeRaw`
      INSERT INTO campaign_attachments
        (id, created_by, line_id, template_id, file_id, folder_id, filename, mime_type, media_type, url, view_url, campaign_id)
      VALUES (${attachmentA}::uuid, ${userDual}::uuid, ${lineA}::uuid, ${templateA}, ${randomUUID()}, 'folder-a', 'a.pdf', 'application/pdf', 'DOCUMENT', 'https://example.invalid/a.pdf', 'https://example.invalid/a.pdf', NULL),
             (${attachmentHist}::uuid, ${userA}::uuid, ${lineHist}::uuid, ${templateHist}, ${randomUUID()}, 'folder-h', 'h.pdf', 'application/pdf', 'DOCUMENT', 'https://example.invalid/h.pdf', 'https://example.invalid/h.pdf', ${campaignHist}::uuid)`;
    await prisma.$executeRaw`
      INSERT INTO managed_templates (template_id, waba_id, created_at, updated_at)
      VALUES (${templateA}, '3100000001', now(), now()), (${templateHist}, '3100000003', now(), now())`;
    await prisma.$executeRaw`
      INSERT INTO template_status_events (dedupe_key, waba_id, template_id, template_name, status, occurred_at)
      VALUES (${`up-a-${short}`}, '3100000001', ${templateA}, 'saludo', 'APPROVED', now()),
             (${`up-h-${short}`}, '3100000003', ${templateHist}, 'saludo', 'APPROVED', now())`;

    // Apply 78 (and any later migration) on the same database.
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

  it('preserves every legacy fixture and assigns no ownership', async () => {
    const campaigns = await prisma.$queryRaw<
      Array<{ id: string; name: string; total: number; tenant_id: string | null }>
    >`SELECT id, name, total, tenant_id FROM campaigns ORDER BY name`;
    expect(campaigns).toEqual([
      { id: campaignA, name: 'Legacy A', total: 1, tenant_id: null },
      { id: campaignHist, name: 'Legacy H', total: 1, tenant_id: null },
    ]);
    const [recipients, attachments, templates, events] = await Promise.all([
      prisma.$queryRaw<Array<{ id: string; phone: string }>>`
        SELECT id, phone FROM campaign_recipients ORDER BY phone`,
      prisma.$queryRaw<Array<{ id: string; tenant_id: string | null; campaign_id: string | null }>>`
        SELECT id, tenant_id, campaign_id FROM campaign_attachments ORDER BY filename`,
      prisma.$queryRaw<Array<{ template_id: string; tenant_id: string | null }>>`
        SELECT template_id, tenant_id FROM managed_templates ORDER BY template_id`,
      prisma.$queryRaw<Array<{ waba_id: string; tenant_id: string | null }>>`
        SELECT waba_id, tenant_id FROM template_status_events ORDER BY waba_id`,
    ]);
    expect(recipients.map((r) => r.phone)).toEqual(['5215500000001', '5215500000002']);
    expect(attachments).toEqual([
      { id: attachmentA, tenant_id: null, campaign_id: null },
      { id: attachmentHist, tenant_id: null, campaign_id: campaignHist },
    ]);
    expect(templates.every((t) => t.tenant_id === null)).toBe(true);
    expect(events.every((e) => e.tenant_id === null)).toBe(true);
  });

  it('installs the physical guarantees and leaves no capability enabled', async () => {
    const constraints = await prisma.$queryRaw<Array<{ conname: string }>>`
      SELECT conname FROM pg_constraint WHERE conname IN (
        'campaigns_tenant_id_fkey',
        'campaigns_tenant_line_fkey',
        'campaign_attachments_tenant_id_fkey',
        'campaign_attachments_tenant_line_fkey',
        'campaign_attachments_tenant_campaign_fkey',
        'campaign_attachments_created_by_fkey',
        'campaign_attachments_line_id_fkey',
        'managed_templates_tenant_id_fkey',
        'template_status_events_tenant_id_fkey'
      ) ORDER BY conname`;
    expect(constraints).toHaveLength(9);
    const triggers = await prisma.$queryRaw<Array<{ tgname: string }>>`
      SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN (
        'campaigns_tenant_owner_immutable', 'campaigns_owner_consistent',
        'campaign_recipients_owner_consistent', 'campaign_recipients_message_owner_consistent',
        'campaign_attachments_tenant_owner_immutable', 'campaign_attachments_owner_consistent',
        'managed_templates_tenant_owner_immutable', 'managed_templates_owner_consistent',
        'template_status_events_tenant_owner_immutable', 'template_status_events_owner_consistent',
        'communication_lines_campaign_identity'
      ) ORDER BY tgname`;
    expect(triggers).toHaveLength(11);
    const capabilities = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) FROM tenant_capabilities`;
    expect(Number(capabilities[0].count)).toBe(0);

    // Migration 81: the closed enum grows, the permission catalogue gains the
    // five rows and nobody receives a grant automatically.
    const enumValues = await prisma.$queryRaw<Array<{ enumlabel: string }>>`
      SELECT enumlabel FROM pg_enum
       WHERE enumtypid = 'tenant_capability_key'::regtype
       ORDER BY enumlabel`;
    expect(enumValues.map((row) => row.enumlabel)).toEqual(
      expect.arrayContaining(['campaigns', 'templates']),
    );
    const permissions = await prisma.$queryRaw<Array<{ slug: string }>>`
      SELECT slug FROM permissions
       WHERE slug IN (
         'tenant.campaigns.read', 'tenant.campaigns.manage',
         'tenant.campaigns.execute', 'tenant.templates.read',
         'tenant.templates.manage'
       ) ORDER BY slug`;
    expect(permissions.map((row) => row.slug)).toEqual([
      'tenant.campaigns.execute',
      'tenant.campaigns.manage',
      'tenant.campaigns.read',
      'tenant.templates.manage',
      'tenant.templates.read',
    ]);
    const grants = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*) FROM tenant_role_permissions trp
        JOIN permissions p ON p.id = trp.permission_id
       WHERE p.slug IN (
         'tenant.campaigns.read', 'tenant.campaigns.manage',
         'tenant.campaigns.execute', 'tenant.templates.read',
         'tenant.templates.manage'
       )`;
    expect(Number(grants[0].count)).toBe(0);
  });

  it('still rejects a new cross-tenant campaign after the upgrade', async () => {
    await expect(
      prisma.$executeRaw`
        INSERT INTO campaigns
          (id, tenant_id, name, purpose, line_id, phone_number_id, template_id, template_snapshot, mappings,
           source, status, total, created_by, idempotency_key, request_hash, consent_confirmed_at, created_at, updated_at)
        VALUES (${randomUUID()}::uuid, ${tenantA}::uuid, 'Cross', 'purpose', ${lineB}::uuid, ${phoneB}, ${templateA},
                '{}'::jsonb, '{}'::jsonb, 'csv', 'queued', 0, ${userA}::uuid, ${randomUUID()}::uuid, 'hash', now(), now(), now())`,
    ).rejects.toThrow();
  });
});
