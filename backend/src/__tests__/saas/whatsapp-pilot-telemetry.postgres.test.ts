import { PrismaClient } from '@prisma/client';

import { readPilotTelemetryState } from '../../saas/whatsapp-events/pilot-telemetry';

function disposable(setting: string, role: string) {
  const url = new URL(process.env[setting] ?? '');
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/nexo_phase01_saas_test' ||
    url.username !== role
  ) {
    throw new Error('Expected the disposable database and the scoped role');
  }
  return new PrismaClient({ datasources: { db: { url: url.toString() } } });
}

const runtime = disposable('SAAS_RUNTIME_DATABASE_URL', 'nexo_runtime');
const worker = disposable('SAAS_TEST_WORKER_DATABASE_URL', 'nexo_worker');
const unrelatedTenant = '30000000-0000-4000-8000-000000000001';
const unrelatedLine = '30000000-0000-4000-8000-000000000002';

beforeAll(async () => {
  await expect(worker.$queryRaw`
    SELECT current_database() AS db, current_user AS role, current_setting('cluster_name') AS cluster
  `).resolves.toEqual([
    {
      db: 'nexo_phase01_saas_test',
      role: 'nexo_worker',
      cluster: expect.stringMatching(/^nexo-phase01-/),
    },
  ]);
});

afterAll(async () => {
  await Promise.all([runtime.$disconnect(), worker.$disconnect()]);
});

it('fails closed for an unrelated scope and exposes no internal monitor to HTTP runtime', async () => {
  await expect(
    readPilotTelemetryState(worker, unrelatedTenant, unrelatedLine),
  ).resolves.toBeUndefined();
  await expect(
    readPilotTelemetryState(runtime, unrelatedTenant, unrelatedLine),
  ).rejects.toMatchObject({
    meta: { code: '42501' },
  });
  await expect(
    worker.$queryRaw`SELECT recipients FROM saas.whatsapp_pilot_controls`,
  ).rejects.toMatchObject({
    meta: { code: '42501' },
  });
});
