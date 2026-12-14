import {
  clearCommunicationLineCache,
  getCommunicationLineCached,
  invalidateCommunicationLineCacheByExternalIdentifier,
  invalidateCommunicationLineCacheById,
} from '../../services/communication-line-cache.service';
import { WhatsAppLineConfigResolver } from '../../services/whatsapp/whatsapp-line-config.resolver';

/**
 * Credential rotation acceptance (fake credentials only).
 *
 * Security-sensitive callers use `bypassCache` so a rotated token or a
 * deactivated line is observed immediately; alias invalidation must drop every
 * cached name of the same line.
 */
const lineId = '550e8400-e29b-41d4-a716-4466554400aa';
const externalIdentifier = 'wa-phone-1';

function line(accessToken: string, isActive = true) {
  return {
    id: lineId,
    channel: 'whatsapp',
    externalIdentifier,
    whatsappPhoneNumberId: 'phone-number-id-1',
    whatsappAccessToken: accessToken,
    whatsappAppSecret: 'fake-secret',
    isActive,
  };
}

function fakePrisma(rows: Array<ReturnType<typeof line> | null>) {
  const findFirst = jest.fn(async () => rows.shift() ?? null);
  return { prisma: { communicationLine: { findFirst } } as never, findFirst };
}

beforeEach(() => clearCommunicationLineCache());

it('serves the cache but bypasses it for a rotated access token', async () => {
  const { prisma, findFirst } = fakePrisma([line('token-v1'), line('token-v2')]);

  const first = await getCommunicationLineCached(prisma, { lineId });
  expect(first?.whatsappAccessToken).toBe('token-v1');
  expect(findFirst).toHaveBeenCalledTimes(1);

  const cached = await getCommunicationLineCached(prisma, { lineId });
  expect(cached?.whatsappAccessToken).toBe('token-v1');
  expect(findFirst).toHaveBeenCalledTimes(1);

  const rotated = await getCommunicationLineCached(prisma, { lineId, bypassCache: true });
  expect(rotated?.whatsappAccessToken).toBe('token-v2');
  expect(findFirst).toHaveBeenCalledTimes(2);

  // The authoritative value refreshes every alias.
  const viaAlias = await getCommunicationLineCached(prisma, { externalIdentifier });
  expect(viaAlias?.whatsappAccessToken).toBe('token-v2');
  expect(findFirst).toHaveBeenCalledTimes(2);
});

it('invalidates every alias of a line, not only the line id key', async () => {
  const { prisma, findFirst } = fakePrisma([line('token-v1'), line('token-v2')]);
  await getCommunicationLineCached(prisma, { lineId });
  await getCommunicationLineCached(prisma, { externalIdentifier });
  expect(findFirst).toHaveBeenCalledTimes(1);

  invalidateCommunicationLineCacheById(lineId);
  const refreshed = await getCommunicationLineCached(prisma, { externalIdentifier });
  expect(refreshed?.whatsappAccessToken).toBe('token-v2');
  expect(findFirst).toHaveBeenCalledTimes(2);
});

it('invalidates by external identifier without leaving the line alias stale', async () => {
  const { prisma, findFirst } = fakePrisma([line('token-v1'), line('token-v2')]);
  await getCommunicationLineCached(prisma, { externalIdentifier });

  invalidateCommunicationLineCacheByExternalIdentifier(externalIdentifier);
  const refreshed = await getCommunicationLineCached(prisma, { lineId });
  expect(refreshed?.whatsappAccessToken).toBe('token-v2');
  expect(findFirst).toHaveBeenCalledTimes(2);
});

it('never falls back to another line: a missing line resolves to null', async () => {
  const { prisma } = fakePrisma([null]);
  await expect(
    getCommunicationLineCached(prisma, { lineId, bypassCache: true }),
  ).resolves.toBeNull();
});

it('rejects a deactivated line even when it is still cached', async () => {
  const { prisma } = fakePrisma([line('token-v1', false)]);
  const resolver = new WhatsAppLineConfigResolver(prisma);
  await expect(
    resolver.resolve({ lineId, allowDefault: false, bypassCache: true }),
  ).rejects.toThrow(/inactive/);
});

it('never serves a tenant line to the historical owner (or the reverse)', async () => {
  const tenantId = '550e8400-e29b-41d4-a716-4466554400bb';
  const { prisma, findFirst } = fakePrisma([line('tenant-token'), line('historical-token')]);

  const tenantLookup = await getCommunicationLineCached(prisma, {
    externalIdentifier,
    tenantId,
  });
  expect(tenantLookup?.whatsappAccessToken).toBe('tenant-token');
  expect(findFirst).toHaveBeenCalledWith(
    expect.objectContaining({ where: expect.objectContaining({ tenantId }) }),
  );

  const historicalLookup = await getCommunicationLineCached(prisma, {
    externalIdentifier,
    tenantId: null,
  });
  expect(historicalLookup?.whatsappAccessToken).toBe('historical-token');
  expect(findFirst).toHaveBeenCalledTimes(2);
});
