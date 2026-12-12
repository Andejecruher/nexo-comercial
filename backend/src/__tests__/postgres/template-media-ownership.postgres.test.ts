import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { TemplateRepository } from '../../repositories/template.repository';
import {
  historicalPlatformTemplateScope,
  verifiedTenantTemplateScope,
} from '../../repositories/template-scope';
import { PrivateTenantMediaStore } from '../../services/media/private-tenant-media.store';
import { TemplateManagementService } from '../../services/templates/template-management.service';
import { WhatsAppLineConfigResolver } from '../../services/whatsapp/whatsapp-line-config.resolver';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

jest.setTimeout(120_000);

/**
 * Phase 2.6D template, WABA and media ownership against real PostgreSQL.
 *
 * Every rejection below is produced by PostgreSQL (trigger/unique) or by the
 * scoped repository, never by a mock of the thing under test.
 */
describe('Template and media ownership — real PostgreSQL', () => {
  const database = `template_media_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let prisma: PrismaClient;

  const suffix = randomUUID().slice(0, 8);
  let tenantA: string;
  let tenantB: string;
  let lineA1: string;
  let lineA2: string;
  let lineB: string;
  let lineHist: string;
  const wabaA = `9${suffix.replace(/\D/g, '').slice(0, 8)}1`;
  const wabaB = `9${suffix.replace(/\D/g, '').slice(0, 8)}2`;
  const wabaHist = `9${suffix.replace(/\D/g, '').slice(0, 8)}3`;

  const tenantScope = (tenantId: string) =>
    verifiedTenantTemplateScope(tenantId, 'template-media.test', 'write');
  const historicalScope = () => historicalPlatformTemplateScope('template-media.test', 'write');

  const makeTenant = (label: string) =>
    prisma.tenant.create({
      data: {
        name: `Template ${label} ${suffix}`,
        slug: `template-${label}-${suffix}`,
        contactEmail: `template-${label}-${suffix}@example.test`,
        timezone: 'UTC',
        currency: 'MXN',
        status: 'active',
      },
    });
  const makeLine = (label: string, tenantId: string | null, waba: string, phone: string) =>
    prisma.communicationLine.create({
      data: {
        tenantId,
        externalIdentifier: `ext-${label}-${suffix}`,
        displayName: `Line ${label}`,
        whatsappBusinessAccountId: waba,
        whatsappPhoneNumberId: phone,
        whatsappAccessToken: `token-${label}`,
        whatsappAppSecret: `secret-${label}`,
      },
    });

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    tenantA = (await makeTenant('a')).id;
    tenantB = (await makeTenant('b')).id;
    lineA1 = (await makeLine('a1', tenantA, wabaA, `20${suffix.replace(/\D/g, '').slice(0, 8)}1`)).id;
    // A second line of the same tenant legitimately shares the WABA.
    lineA2 = (await makeLine('a2', tenantA, wabaA, `20${suffix.replace(/\D/g, '').slice(0, 8)}2`)).id;
    lineB = (await makeLine('b', tenantB, wabaB, `20${suffix.replace(/\D/g, '').slice(0, 8)}3`)).id;
    lineHist = (await makeLine('h', null, wabaHist, `20${suffix.replace(/\D/g, '').slice(0, 8)}4`)).id;
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await dropIsolatedDatabase(admin, database);
    await admin?.$disconnect();
  });

  it('owns a WABA once and lets several lines of the same tenant share it', async () => {
    const ownership = await prisma.wabaOwnership.findUniqueOrThrow({ where: { wabaId: wabaA } });
    expect(ownership.tenantId).toBe(tenantA);
    expect(
      await prisma.communicationLine.count({
        where: { whatsappBusinessAccountId: wabaA, tenantId: tenantA },
      }),
    ).toBe(2);
    await expect(
      makeLine('b-steal', tenantB, wabaA, `20${suffix.replace(/\D/g, '').slice(0, 8)}9`),
    ).rejects.toThrow(/another tenant|already owned/i);
  });

  it('rejects a historical line on a privately owned WABA and vice versa', async () => {
    await expect(
      makeLine('h-steal', null, wabaA, `21${suffix.replace(/\D/g, '').slice(0, 8)}1`),
    ).rejects.toThrow(/historical|another tenant/i);
    await expect(
      makeLine('a-hist', tenantA, wabaHist, `21${suffix.replace(/\D/g, '').slice(0, 8)}2`),
    ).rejects.toThrow(/historical/i);
  });

  it('keeps ownership after a line is deactivated or its WABA changes', async () => {
    await prisma.communicationLine.update({ where: { id: lineA2 }, data: { isActive: false } });
    expect(
      (await prisma.wabaOwnership.findUniqueOrThrow({ where: { wabaId: wabaA } })).tenantId,
    ).toBe(tenantA);
    await prisma.communicationLine.update({
      where: { id: lineA1 },
      data: { whatsappBusinessAccountId: `${wabaA}0` },
    });
    expect(
      (await prisma.wabaOwnership.findUniqueOrThrow({ where: { wabaId: wabaA } })).tenantId,
    ).toBe(tenantA);
    expect(
      (await prisma.wabaOwnership.findUniqueOrThrow({ where: { wabaId: `${wabaA}0` } }))
        .tenantId,
    ).toBe(tenantA);
  });

  it('serializes two concurrent claims of the same WABA for different tenants', async () => {
    const waba = `8${suffix.replace(/\D/g, '').slice(0, 8)}1`;
    const phoneA = `22${suffix.replace(/\D/g, '').slice(0, 8)}1`;
    const phoneB = `22${suffix.replace(/\D/g, '').slice(0, 8)}2`;
    const results = await Promise.allSettled([
      prisma.$transaction((tx) =>
        tx.communicationLine.create({
          data: {
            tenantId: tenantA,
            externalIdentifier: `race-a-${suffix}`,
            displayName: 'Race A',
            whatsappBusinessAccountId: waba,
            whatsappPhoneNumberId: phoneA,
          },
        }),
      ),
      prisma.$transaction((tx) =>
        tx.communicationLine.create({
          data: {
            tenantId: tenantB,
            externalIdentifier: `race-b-${suffix}`,
            displayName: 'Race B',
            whatsappBusinessAccountId: waba,
            whatsappPhoneNumberId: phoneB,
          },
        }),
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const ownership = await prisma.wabaOwnership.findUniqueOrThrow({ where: { wabaId: waba } });
    const lines = await prisma.communicationLine.findMany({
      where: { whatsappBusinessAccountId: waba },
      select: { tenantId: true },
    });
    expect(lines).toHaveLength(1);
    expect(ownership.tenantId).toBe(lines[0].tenantId);
  });

  it('isolates managed templates by tenant and never mixes equal names on different WABAs', async () => {
    const templateA = `9001${suffix.replace(/\D/g, '').slice(0, 6)}`;
    const templateB = `9002${suffix.replace(/\D/g, '').slice(0, 6)}`;
    await prisma.managedTemplate.create({
      data: { templateId: templateA, tenantId: tenantA, wabaId: wabaA },
    });
    await prisma.managedTemplate.create({
      data: { templateId: templateB, tenantId: tenantB, wabaId: wabaB },
    });
    expect(await new TemplateRepository(prisma as never, tenantScope(tenantA)).findOwned(templateA)).not.toBeNull();
    expect(await new TemplateRepository(prisma as never, tenantScope(tenantA)).findOwned(templateB)).toBeNull();
    expect(await new TemplateRepository(prisma as never, tenantScope(tenantB)).findOwned(templateA)).toBeNull();
    const listedA = await new TemplateRepository(prisma as never, tenantScope(tenantA)).listByWaba(wabaA);
    expect(listedA.map((row) => row.templateId)).toContain(templateA);
    expect(listedA.map((row) => row.templateId)).not.toContain(templateB);
  });

  it('rejects a foreign line and never falls back to another tenant', async () => {
    const service = new TemplateManagementService(prisma as never, tenantScope(tenantA));
    await expect(service.config(lineB)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.config(lineA1)).resolves.toMatchObject({ tenantId: tenantA });
    const legacy = new TemplateManagementService(prisma as never, historicalScope());
    await expect(legacy.config(lineA1)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('uses rotated credentials and never a cached deactivated line for sensitive reads', async () => {
    const resolver = new WhatsAppLineConfigResolver(prisma as never);
    const first = await resolver.resolve({ lineId: lineB, allowDefault: false });
    expect(first.accessToken).toBe('token-b');
    await prisma.communicationLine.update({
      where: { id: lineB },
      data: { whatsappAccessToken: 'token-b-rotated' },
    });
    const rotated = await resolver.resolve({ lineId: lineB, allowDefault: false, bypassCache: true });
    expect(rotated.accessToken).toBe('token-b-rotated');
    await prisma.communicationLine.update({ where: { id: lineB }, data: { isActive: false } });
    await expect(
      resolver.resolve({ lineId: lineB, allowDefault: false, bypassCache: true }),
    ).rejects.toThrow(/inactive/i);
    await prisma.communicationLine.update({ where: { id: lineB }, data: { isActive: true } });
  });

  it('scopes attachments by explicit owner, never by uploader or UUID alone', async () => {
    const dualUser = await prisma.user.create({
      data: {
        email: `dual-${suffix}@example.test`,
        hashedPassword: 'not-a-real-hash',
      },
    });
    for (const tenantId of [tenantA, tenantB])
      await prisma.tenantMembership.create({
        data: { tenantId, userId: dualUser.id, status: 'active' },
      });
    const own = await prisma.attachment.create({
      data: {
        storageKey: `tenants/${tenantA}/templates/${randomUUID()}/a.png`,
        mimeType: 'image/png',
        fileSizeBytes: 10n,
        uploadedBy: dualUser.id,
        tenantId: tenantA,
        communicationLineId: lineA1,
        processingState: 'stored',
      },
    });
    const foreign = await prisma.attachment.create({
      data: {
        storageKey: `tenants/${tenantB}/templates/${randomUUID()}/b.png`,
        mimeType: 'image/png',
        fileSizeBytes: 10n,
        uploadedBy: dualUser.id,
        tenantId: tenantB,
        communicationLineId: lineB,
        processingState: 'stored',
      },
    });
    const historical = await prisma.attachment.create({
      data: {
        storageKey: '123456789',
        mimeType: 'image/png',
        fileSizeBytes: 10n,
        uploadedBy: dualUser.id,
        tenantId: null,
        processingState: 'legacy',
      },
    });

    const findForTenant = (tenantId: string | null, id: string) =>
      prisma.attachment.findFirst({ where: { id, messageId: null, tenantId } });
    expect((await findForTenant(tenantA, own.id))?.id).toBe(own.id);
    expect(await findForTenant(tenantA, foreign.id)).toBeNull();
    expect(await findForTenant(tenantA, historical.id)).toBeNull();
    expect(await findForTenant(null, own.id)).toBeNull();
    expect((await findForTenant(null, historical.id))?.id).toBe(historical.id);
  });

  it('fails closed when private storage is not configured and emits no storage call', async () => {
    const previous = process.env.GCS_PRIVATE_MEDIA_BUCKET;
    delete process.env.GCS_PRIVATE_MEDIA_BUCKET;
    const storage = { put: jest.fn(), getSignedUrl: jest.fn(), delete: jest.fn() };
    try {
      const store = new PrivateTenantMediaStore(() => storage as never, undefined);
      await expect(
        store.put({
          tenantId: tenantA,
          category: 'templates',
          filename: 'a.png',
          mimeType: 'image/png',
          buffer: Buffer.from('png'),
        }),
      ).rejects.toMatchObject({ code: 'PRIVATE_MEDIA_NOT_CONFIGURED' });
      expect(storage.put).not.toHaveBeenCalled();
    } finally {
      if (previous !== undefined) process.env.GCS_PRIVATE_MEDIA_BUCKET = previous;
    }
  });

  // ── Phase 2.6E validation gate: WABA pre-existing lines ───────────────────
  it('protects a pre-existing line WABA even without an ownership row', async () => {
    const waba = `7${suffix.replace(/\D/g, '').slice(0, 8)}7`;
    const base = Number(suffix.replace(/\D/g, '').slice(0, 6)) + 100;
    await makeLine('pre-a', tenantA, waba, `30${String(base).slice(0, 6)}1`);
    // Simulate a line that predates migration 80 (no backfill was authorized).
    await prisma.wabaOwnership.delete({ where: { wabaId: waba } });
    expect(await prisma.wabaOwnership.findUnique({ where: { wabaId: waba } })).toBeNull();

    await expect(
      makeLine('pre-b', tenantB, waba, `30${String(base).slice(0, 6)}2`),
    ).rejects.toThrow(/another tenant|shared/i);
    // The failed claim rolled back its ownership insert: no ownership invented.
    expect(await prisma.wabaOwnership.findUnique({ where: { wabaId: waba } })).toBeNull();

    // A line of the same tenant is still allowed and re-establishes the row.
    await expect(
      makeLine('pre-a2', tenantA, waba, `30${String(base).slice(0, 6)}3`),
    ).resolves.toBeTruthy();
    expect((await prisma.wabaOwnership.findUniqueOrThrow({ where: { wabaId: waba } })).tenantId)
      .toBe(tenantA);
  });

  it('rejects a claim when pre-existing lines of two tenants are inconsistent', async () => {
    const waba = `7${suffix.replace(/\D/g, '').slice(0, 8)}8`;
    const base = Number(suffix.replace(/\D/g, '').slice(0, 6)) + 200;
    // Simulate inconsistent historical references that predate the trigger.
    await prisma.$executeRawUnsafe(
      'ALTER TABLE communication_lines DISABLE TRIGGER communication_lines_waba_owner',
    );
    try {
      await prisma.communicationLine.create({
        data: {
          tenantId: tenantA,
          externalIdentifier: `amb-a-${suffix}`,
          displayName: 'Ambiguous A',
          whatsappBusinessAccountId: waba,
          whatsappPhoneNumberId: `31${String(base).slice(0, 6)}1`,
        },
      });
      await prisma.communicationLine.create({
        data: {
          tenantId: tenantB,
          externalIdentifier: `amb-b-${suffix}`,
          displayName: 'Ambiguous B',
          whatsappBusinessAccountId: waba,
          whatsappPhoneNumberId: `31${String(base).slice(0, 6)}2`,
        },
      });
    } finally {
      await prisma.$executeRawUnsafe(
        'ALTER TABLE communication_lines ENABLE TRIGGER communication_lines_waba_owner',
      );
    }
    expect(await prisma.wabaOwnership.findUnique({ where: { wabaId: waba } })).toBeNull();
    const tenantC = await makeTenant('c');
    await expect(
      makeLine('amb-c', tenantC.id, waba, `31${String(base).slice(0, 6)}3`),
    ).rejects.toThrow(/another tenant|shared/i);
    expect(await prisma.wabaOwnership.findUnique({ where: { wabaId: waba } })).toBeNull();
  });

  it('rejects concurrent claims of a WABA protected by a pre-existing line', async () => {
    const waba = `7${suffix.replace(/\D/g, '').slice(0, 8)}9`;
    const base = Number(suffix.replace(/\D/g, '').slice(0, 6)) + 300;
    await makeLine('race-pre', tenantA, waba, `32${String(base).slice(0, 6)}1`);
    await prisma.wabaOwnership.delete({ where: { wabaId: waba } });
    const results = await Promise.allSettled([
      makeLine('race-b', tenantB, waba, `32${String(base).slice(0, 6)}2`),
      makeLine('race-c', await makeTenant('race-c').then((t) => t.id), waba, `32${String(base).slice(0, 6)}3`),
    ]);
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    expect(await prisma.wabaOwnership.findUnique({ where: { wabaId: waba } })).toBeNull();
  });

  // ── Phase 2.6E validation gate: remote template without local registry ────
  function mockProvider(waba: string, rows: Array<{ id: string; name: string }>) {
    return jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url);
      if (!url.pathname.endsWith('/message_templates')) {
        throw new Error(`unexpected provider call: ${url.pathname}`);
      }
      const requestedWaba = url.pathname.split('/')[2];
      const data =
        requestedWaba === waba
          ? rows.map((row) => ({
              id: row.id,
              name: row.name,
              language: 'es',
              category: 'MARKETING',
              status: 'APPROVED',
              components: [{ type: 'BODY', text: 'Hola' }],
            }))
          : [];
      return new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  }

  const freshPhone = () => `40${randomUUID().replace(/\D/g, '').slice(0, 8)}`;

  it('verifies a remote template through the authorized WABA and a read scope persists nothing', async () => {
    const line = (await makeLine('gate-read', tenantA, wabaA, freshPhone())).id;
    const remoteId = `91${suffix.replace(/\D/g, '').slice(0, 8)}`;
    const provider = mockProvider(wabaA, [{ id: remoteId, name: 'remote_a' }]);
    try {
      const service = new TemplateManagementService(
        prisma as never,
        verifiedTenantTemplateScope(tenantA, 'gate.read', 'read'),
      );
      const found = await service.assertOwnership(line, remoteId);
      expect(found.id).toBe(remoteId);
      expect(await prisma.managedTemplate.count({ where: { templateId: remoteId } })).toBe(0);
    } finally {
      provider.mockRestore();
    }
  });

  it('rejects a provider-returned identity registered to another tenant even on read', async () => {
    const line = (await makeLine('gate-foreign', tenantA, wabaA, freshPhone())).id;
    const foreignId = `92${suffix.replace(/\D/g, '').slice(0, 8)}`;
    await prisma.managedTemplate.create({
      data: { templateId: foreignId, tenantId: tenantB, wabaId: wabaB },
    });
    // An inconsistent provider claims the id under tenant A's WABA.
    const provider = mockProvider(wabaA, [{ id: foreignId, name: 'remote_b' }]);
    try {
      const service = new TemplateManagementService(
        prisma as never,
        verifiedTenantTemplateScope(tenantA, 'gate.read', 'read'),
      );
      await expect(service.assertOwnership(line, foreignId)).rejects.toMatchObject({
        statusCode: 404,
      });
      const owner = await prisma.managedTemplate.findUniqueOrThrow({
        where: { templateId: foreignId },
      });
      expect(owner.tenantId).toBe(tenantB);
    } finally {
      provider.mockRestore();
    }
  });

  it('rejects an external identity already registered for another tenant', async () => {
    const line = (await makeLine('gate-identity', tenantA, wabaA, freshPhone())).id;
    const identity = `93${suffix.replace(/\D/g, '').slice(0, 8)}`;
    await prisma.managedTemplate.create({
      data: { templateId: identity, tenantId: tenantB, wabaId: wabaB },
    });
    const provider = mockProvider(wabaA, [{ id: identity, name: 'registered_b' }]);
    try {
      const service = new TemplateManagementService(
        prisma as never,
        verifiedTenantTemplateScope(tenantA, 'gate.write', 'write'),
      );
      await expect(service.assertOwnership(line, identity)).rejects.toMatchObject({
        statusCode: 404,
      });
      const owner = await prisma.managedTemplate.findUniqueOrThrow({
        where: { templateId: identity },
      });
      expect(owner.tenantId).toBe(tenantB);
    } finally {
      provider.mockRestore();
    }
  });

  it('serializes concurrent ownership synchronization without duplicating the identity', async () => {
    const line = (await makeLine('gate-sync', tenantA, wabaA, freshPhone())).id;
    const remoteId = `94${suffix.replace(/\D/g, '').slice(0, 8)}`;
    const provider = mockProvider(wabaA, [{ id: remoteId, name: 'sync_a' }]);
    try {
      const first = new TemplateManagementService(
        prisma as never,
        verifiedTenantTemplateScope(tenantA, 'gate.sync', 'write'),
      );
      const second = new TemplateManagementService(
        prisma as never,
        verifiedTenantTemplateScope(tenantA, 'gate.sync', 'write'),
      );
      const results = await Promise.allSettled([
        first.assertOwnership(line, remoteId),
        second.assertOwnership(line, remoteId),
      ]);
      expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
      const rows = await prisma.managedTemplate.findMany({ where: { templateId: remoteId } });
      expect(rows).toHaveLength(1);
      expect(rows[0].tenantId).toBe(tenantA);
      expect(rows[0].wabaId).toBe(wabaA);
    } finally {
      provider.mockRestore();
    }
  });
});
