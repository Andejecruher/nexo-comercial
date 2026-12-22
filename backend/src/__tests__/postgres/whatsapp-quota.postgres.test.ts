import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { WhatsAppQuotaService } from '../../services/whatsapp/whatsapp-quota.service';

describe('WhatsAppQuota (PostgreSQL)', () => {
  const prisma = new PrismaClient();
  const svc = new WhatsAppQuotaService(prisma);
  const tenantA = '11111111-1111-1111-1111-111111111111';
  const tenantB = '22222222-2222-2222-2222-222222222222';
  const phone = '+5215550001111';

  beforeAll(async () => {
    // ensure tenants exist? reservations reference tenant_id but no FK? Check schema: tenant_id UUID NOT NULL (no FK in migration). OK.
  });

  beforeEach(async () => {
    await prisma.$executeRaw`DELETE FROM whatsapp_send_reservations`;
    await prisma.$executeRaw`DELETE FROM whatsapp_rate_buckets`;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('Q-reserve: allows up to capacity then denies', async () => {
    process.env.WHATSAPP_LINE_RATE_PER_SECOND = '2';
    process.env.WHATSAPP_TENANT_LINE_RATE_PER_SECOND = '2';
    process.env.WHATSAPP_RECIPIENT_RATE_PER_SECOND = '10';
    const svc2 = new WhatsAppQuotaService(prisma);
    const r1 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', attemptKey: '1', recipient: phone });
    const r2 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', attemptKey: '1', recipient: phone });
    const r3 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'cccccccc-cccc-cccc-cccc-cccccccccccc', attemptKey: '1', recipient: phone });
    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.nextEligibleAt).toBeDefined();
  });

  it('Q-denial-no-partial: denial does not consume other dimensions', async () => {
    process.env.WHATSAPP_LINE_RATE_PER_SECOND = '1';
    process.env.WHATSAPP_TENANT_LINE_RATE_PER_SECOND = '5';
    process.env.WHATSAPP_RECIPIENT_RATE_PER_SECOND = '5';
    const svc2 = new WhatsAppQuotaService(prisma);
    const r1 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', attemptKey: '1', recipient: phone });
    expect(r1.allowed).toBe(true);
    const r2 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', attemptKey: '1', recipient: phone });
    expect(r2.allowed).toBe(false);
    // tenant_line bucket should still have capacity (not consumed)
    const bucket = await prisma.whatsAppRateBucket.findUnique({ where: { scope_bucketKey: { scope: 'tenant_line', bucketKey: `${tenantA}:${phone}` } } });
    expect(Number(bucket?.tokens)).toBeGreaterThan(0);
  });

  it('Q-duplicate: same operation+attempt creates one reservation', async () => {
    process.env.WHATSAPP_LINE_RATE_PER_SECOND = '5';
    process.env.WHATSAPP_TENANT_LINE_RATE_PER_SECOND = '5';
    process.env.WHATSAPP_RECIPIENT_RATE_PER_SECOND = '5';
    const svc2 = new WhatsAppQuotaService(prisma);
    const op = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
    const r1 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: op, attemptKey: 'claim1', recipient: phone });
    expect(r1.allowed).toBe(true);
    await expect(svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: op, attemptKey: 'claim1', recipient: phone })).rejects.toThrow();
    const count = await prisma.whatsAppSendReservation.count({ where: { operationId: op } });
    expect(count).toBe(1);
  });

  it('Q-fairness: two tenants both progress on shared line', async () => {
    process.env.WHATSAPP_LINE_RATE_PER_SECOND = '4';
    process.env.WHATSAPP_TENANT_LINE_RATE_PER_SECOND = '2';
    process.env.WHATSAPP_RECIPIENT_RATE_PER_SECOND = '10';
    const svc2 = new WhatsAppQuotaService(prisma);
    let aAllowed = 0, bAllowed = 0;
    for (let i = 0; i < 4; i++) {
      const ra = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: randomUUID(), attemptKey: '1', recipient: `rA${i}` });
      if (ra.allowed) aAllowed++;
      const rb = await svc2.reserve({ tenantId: tenantB, phoneNumberId: phone, operationType: 'outbox', operationId: randomUUID(), attemptKey: '1', recipient: `rB${i}` });
      if (rb.allowed) bAllowed++;
    }
    expect(aAllowed).toBeGreaterThan(0);
    expect(bAllowed).toBeGreaterThan(0);
  });

  it('Q-release: releasePreEffect returns token', async () => {
    process.env.WHATSAPP_LINE_RATE_PER_SECOND = '1';
    process.env.WHATSAPP_TENANT_LINE_RATE_PER_SECOND = '1';
    process.env.WHATSAPP_RECIPIENT_RATE_PER_SECOND = '1';
    const svc2 = new WhatsAppQuotaService(prisma);
    const r1 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', attemptKey: '1', recipient: phone });
    expect(r1.allowed).toBe(true);
    const r2 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'ffffffff-ffff-ffff-ffff-ffffffffffff', attemptKey: '1', recipient: phone });
    expect(r2.allowed).toBe(false);
    if (r1.reservationId) await svc2.releasePreEffect(r1.reservationId);
    const r3 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: '11111111-2222-3333-4444-555555555555', attemptKey: '1', recipient: phone });
    expect(r3.allowed).toBe(true);
  });

  it('Q-independent-lines: different phone numbers independent', async () => {
    process.env.WHATSAPP_LINE_RATE_PER_SECOND = '1';
    process.env.WHATSAPP_TENANT_LINE_RATE_PER_SECOND = '1';
    process.env.WHATSAPP_RECIPIENT_RATE_PER_SECOND = '10';
    const svc2 = new WhatsAppQuotaService(prisma);
    const phone2 = '+5215550002222';
    const r1 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', attemptKey: '1', recipient: phone });
    expect(r1.allowed).toBe(true);
    const r2 = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone2, operationType: 'outbox', operationId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', attemptKey: '1', recipient: phone2 });
    expect(r2.allowed).toBe(true);
  });

  it('Q-uncertain: markUncertain keeps reservation', async () => {
    process.env.WHATSAPP_LINE_RATE_PER_SECOND = '5';
    process.env.WHATSAPP_TENANT_LINE_RATE_PER_SECOND = '5';
    process.env.WHATSAPP_RECIPIENT_RATE_PER_SECOND = '5';
    const svc2 = new WhatsAppQuotaService(prisma);
    const r = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', attemptKey: '1', recipient: phone });
    expect(r.allowed).toBe(true);
    if (r.reservationId) await svc2.markUncertain(r.reservationId);
    const row = await prisma.whatsAppSendReservation.findUnique({ where: { id: r.reservationId! } });
    expect(row?.status).toBe('uncertain');
  });

  it('Q-clock: uses DB clock (reservedAt not null)', async () => {
    process.env.WHATSAPP_LINE_RATE_PER_SECOND = '5';
    process.env.WHATSAPP_TENANT_LINE_RATE_PER_SECOND = '5';
    process.env.WHATSAPP_RECIPIENT_RATE_PER_SECOND = '5';
    const svc2 = new WhatsAppQuotaService(prisma);
    const r = await svc2.reserve({ tenantId: tenantA, phoneNumberId: phone, operationType: 'outbox', operationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', attemptKey: '1', recipient: phone });
    const row = await prisma.whatsAppSendReservation.findUnique({ where: { id: r.reservationId! } });
    expect(row?.reservedAt).toBeTruthy();
  });
});
