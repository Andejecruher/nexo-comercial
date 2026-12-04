import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import {
  createSimulatedWhatsAppMediaRunner,
  createSimulatedWhatsAppMediaSource,
} from '../../saas/whatsapp-events/media';

const bytes = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const claim = {
  job_id: 'job',
  token: 'lease',
  tenant_id: 'tenant',
  integration_id: 'integration',
  line_id: 'line',
  account_id: 'account',
  phone_number_id: 'provider-line',
  media_id: 'media',
};
const scope = {
  tenantId: claim.tenant_id,
  integrationId: claim.integration_id,
  lineId: claim.line_id,
  accountId: claim.account_id,
  phoneNumberId: claim.phone_number_id,
  mediaId: claim.media_id,
};

function runner(fixtures: Parameters<typeof createSimulatedWhatsAppMediaSource>[0]) {
  const queryRaw = jest
    .fn()
    .mockResolvedValueOnce([claim])
    .mockResolvedValueOnce([{ state: 'available' }]);
  const source = createSimulatedWhatsAppMediaSource(fixtures);
  return {
    run: createSimulatedWhatsAppMediaRunner(
      {
        $transaction: (work: (tx: unknown) => Promise<unknown>) =>
          work({
            $queryRaw: (sql: TemplateStringsArray, ...values: unknown[]) =>
              sql.join('').includes('statement_timeout')
                ? Promise.resolve([])
                : queryRaw(sql, ...values),
          }),
      } as unknown as PrismaClient,
      source,
    ),
    queryRaw,
  };
}

it('loads fixtures only within their complete provider scope, and sends bytes and MIME under the current lease', async () => {
  const { run, queryRaw } = runner([{ ...scope, bytes, mimeType: 'image/png' }]);
  await expect(run.tick()).resolves.toBe('available');
  expect(queryRaw.mock.calls[1]?.slice(1)).toEqual([
    'job',
    'lease',
    expect.objectContaining({ strings: ['', '::text, ', '::bytea'], values: ['image/png', bytes] }),
  ]);
});

it.each(['tenantId', 'integrationId', 'lineId', 'accountId', 'phoneNumberId', 'mediaId'] as const)(
  'never falls back to an object with the wrong %s',
  async (component) => {
    const { run, queryRaw } = runner([
      { ...scope, [component]: 'other', bytes, mimeType: 'image/png' },
    ]);
    await run.tick();
    expect(queryRaw.mock.calls[1]?.slice(1)).toEqual([
      'job',
      'lease',
      expect.objectContaining({ strings: ['NULL::text, NULL::bytea'], values: [] }),
    ]);
  },
);

it('rejects duplicate fixture keys and freezes a private copy of the bytes', async () => {
  const copy = Buffer.from(bytes);
  const fixture = { ...scope, bytes: copy, mimeType: 'image/png' };
  expect(() => createSimulatedWhatsAppMediaSource([fixture, fixture])).toThrow(
    'Duplicate simulation media fixture',
  );
  const source = createSimulatedWhatsAppMediaSource([fixture]);
  const digest = createHash('sha256').update(copy).digest('hex');
  copy.fill(0);
  const first = source.read(scope);
  expect(createHash('sha256').update(first!.bytes).digest('hex')).toBe(digest);
  first!.bytes.fill(0);
  expect(source.read(scope)?.bytes).toEqual(bytes);
});
