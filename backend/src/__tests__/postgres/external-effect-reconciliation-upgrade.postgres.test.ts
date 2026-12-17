import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { PrismaClient, TenantStatus } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 2.8F.4 - additive upgrade 104 -> 105 and fresh-deploy verification.
 *
 * A database at 104 that already holds an `uncertain` external effect upgrades
 * to 105 without rewriting that binding, without granting the four new
 * permissions to any role or Owner, without enabling a tenant capability and
 * without creating any reconciliation or approval row.
 */
describe('External effect reconciliation migration upgrade 104 -> 105', () => {
  const database = `nexo_recon_upgrade_${randomUUID().replace(/-/g, '')}`;
  const schemaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-recon-upgrade-'));
  const backendRoot = path.resolve(__dirname, '../../..');
  const tenantId = randomUUID();
  const outboxId = randomUUID();
  const credentialId = randomUUID();
  const bindingId = randomUUID();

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
      if (!Number.isFinite(prefix) || prefix > 104) continue;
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

    // Raw INSERT for the pre-105 snapshot (see external-effect upgrade test).
    await prisma.$executeRaw`
      INSERT INTO tenants (id, name, slug, contact_email, timezone, currency, status, updated_at)
      VALUES (${tenantId}::uuid, 'Legacy effect tenant', ${`legacy-effect-${randomUUID()}`},
        'legacy-effect@example.test', 'UTC', 'MXN', 'active', now())`;
    const line = await prisma.communicationLine.create({
      data: {
        tenantId,
        displayName: 'Legacy line',
        externalIdentifier: `legacy-line-${randomUUID()}`,
      },
    });
    const citizen = await prisma.citizen.create({
      data: { tenantId, phone: '+529000000002' },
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
        phone: '+529999999998',
        payload: { legacy: true },
        idempotencyKey: `legacy-${randomUUID()}`,
      },
    });

    await prisma.$executeRawUnsafe(
      `INSERT INTO provider_credentials
         (id, owner_scope, tenant_id, provider_id, purpose, credential_kind,
          created_by_principal_kind, created_by, updated_at)
       VALUES ($1::uuid, 'tenant', $2::uuid, 'openai', 'llm', 'api_key', 'user', 'legacy-user', CURRENT_TIMESTAMP)`,
      credentialId,
      tenantId,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO external_effect_bindings
         (id, tenant_id, effect_kind, effect_id, provider_id, operation,
          credential_reference_id, credential_version, attempt_token, attempt_ordinal,
          idempotency_mode, idempotency_key, request_hash, intent_snapshot,
          principal_kind, principal_id, correlation_id, status, error_code,
          finished_at, updated_at)
       VALUES ($1::uuid, $2::uuid, 'outbox_event', $3::uuid, 'openai', 'llm.generate', $4::uuid, 1,
               gen_random_uuid(), 1, 'provider_key', $5, $6, '{"legacy":true}',
               'service', 'legacy-service', 'legacy-corr', 'uncertain',
               'timeout', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      bindingId,
      tenantId,
      outboxId,
      credentialId,
      `legacy-idem-${randomUUID()}`,
      'a'.repeat(64),
    );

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

  it('preserves the uncertain binding and adds the F.4 surfaces without grants', async () => {
    const binding = await prisma.externalEffectBinding.findUniqueOrThrow({ where: { id: bindingId } });
    expect(binding.status).toBe('uncertain');
    expect(binding.errorCode).toBe('timeout');
    expect(binding.approvalRequestHash).toBeNull();
    expect(binding.approvalInputDigest).toBeNull();

    expect(await prisma.externalEffectReconciliation.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.externalOperationApproval.count({ where: { tenantId } })).toBe(0);

    for (const slug of [
      'tenant.tools.external.read',
      'tenant.tools.external.request',
      'tenant.tools.external.approve',
      'tenant.tools.external.reconcile',
    ]) {
      const permission = await prisma.permission.findUniqueOrThrow({ where: { slug } });
      expect(permission.module).toBe('tenant');
      expect(permission.isSystem).toBe(true);
      expect(await prisma.rolePermission.count({ where: { permissionId: permission.id } })).toBe(0);
      expect(
        await prisma.tenantRolePermission.count({ where: { permissionId: permission.id } }),
      ).toBe(0);
    }

    for (const capability of ['provider_reconciliation', 'human_approval'] as const) {
      expect(await prisma.tenantCapability.count({ where: { tenantId, capability } })).toBe(0);
    }

    const enumRows = await prisma.$queryRawUnsafe<Array<{ enumlabel: string }>>(
      `SELECT e.enumlabel FROM pg_enum e
       JOIN pg_type t ON t.oid = e.enumtypid
       WHERE t.typname = 'tenant_capability_key'
       ORDER BY e.enumsortorder`,
    );
    const labels = enumRows.map((row) => row.enumlabel);
    expect(labels).toContain('provider_reconciliation');
    expect(labels).toContain('human_approval');

    const tables = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('external_effect_reconciliations',
                            'external_effect_reconciliation_evidence',
                            'external_effect_reconciliation_settlements',
                            'external_operation_approvals')
       ORDER BY table_name`,
    );
    expect(tables.map((row) => row.table_name)).toEqual([
      'external_effect_reconciliation_evidence',
      'external_effect_reconciliation_settlements',
      'external_effect_reconciliations',
      'external_operation_approvals',
    ]);
  });
});
