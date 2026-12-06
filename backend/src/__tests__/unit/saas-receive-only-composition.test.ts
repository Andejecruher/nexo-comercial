import { readFileSync } from 'node:fs';
import type { PrismaClient } from '@prisma/client';
import request from 'supertest';

import { createSaasApp } from '../../saas/app';
import type { ReceiveOnlyWhatsAppIngress } from '../../saas/whatsapp-events/receive-only-ingress';

const lineId = '10000000-0000-4000-8000-000000000001';
const conversationId = '20000000-0000-4000-8000-000000000002';
const sendPath = `/api/saas/communications/lines/${lineId}/conversations/${conversationId}/simulation/messages`;
const readPath = `/api/saas/communications/lines/${lineId}/conversations/${conversationId}/simulation/read`;
const assignmentPath = `/api/saas/communications/lines/${lineId}/conversations/${conversationId}/simulation/assignment`;
const webhookPath = '/api/saas/webhooks/whatsapp/30000000-0000-4000-8000-000000000003';

function options(receiveOnlyWhatsAppIngress?: ReceiveOnlyWhatsAppIngress) {
  return {
    prisma: {} as PrismaClient,
    jwtSecret: 'fixture-only-jwt-secret-with-32-characters',
    webOrigin: 'http://127.0.0.1:3000',
    secureCookies: false,
    receiveOnlyWhatsAppIngress,
  };
}

test('ordinary SaaS composition mounts neither the external receiver nor simulation dispatch', async () => {
  const app = createSaasApp(options());
  await request(app).get(webhookPath).expect(404);
  await request(app).post(webhookPath).expect(404);
  await request(app).post(sendPath).send({ body: 'must-not-send' }).expect(404);
});

test('receive-only composition keeps every simulation write route closed', async () => {
  const app = createSaasApp(
    options({
      load: () => Promise.resolve(undefined),
      persist: () => Promise.resolve(undefined),
    }),
  );
  await request(app).post(sendPath).send({ body: 'must-not-send' }).expect(404);
});

test('receive-only composition exposes the existing mark-read contract but keeps send and assignment closed', async () => {
  const app = createSaasApp(
    options({
      load: () => Promise.resolve(undefined),
      persist: () => Promise.resolve(undefined),
    }),
  );
  await request(app).post(readPath).send({}).expect(401);
  await request(app).post(sendPath).send({ body: 'must-not-send' }).expect(404);
  await request(app)
    .put(assignmentPath)
    .send({ membershipId: '40000000-0000-4000-8000-000000000004' })
    .expect(404);
});

test('ordinary SaaS composition keeps the mark-read contract closed', async () => {
  const app = createSaasApp(options());
  await request(app).post(readPath).send({}).expect(404);
});

test('simulation composition keeps mark-read and send available while the external receiver stays absent', async () => {
  const app = createSaasApp({ ...options(), simulatedWhatsAppActions: true });
  await request(app).post(readPath).send({}).expect(401);
  await request(app).post(sendPath).send({ body: 'simulated' }).expect(401);
  await request(app).get(webhookPath).expect(404);
  await request(app).post(webhookPath).expect(404);
});

test('receive-only composition has no dispatch, media, AI, campaign or legacy provider stage', () => {
  const profile = readFileSync('src/saas/whatsapp-events/receive-only.ts', 'utf8');
  const server = readFileSync('src/saas/server.ts', 'utf8');
  expect(profile).toContain('createReceiveOnlyWhatsAppBatchRunner');
  for (const forbidden of [
    'createSimulatedWhatsAppSendRunner',
    'createSimulatedWhatsAppReceiptRunner',
    'createSimulatedWhatsAppMediaRunner',
    'whatsapp.provider',
    'message-orchestrator',
    'campaign-worker',
    'ai-runtime',
    'createSimulatedWhatsAppBatchRunner',
  ]) {
    expect(profile).not.toContain(forbidden);
  }
  expect(server).toContain("SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED: z.enum(['true', 'false']).default('false')");
  expect(server).toContain('SAAS_RECEIVE_DATABASE_URL');
  expect(server).not.toContain('createSimulatedWhatsAppProfile');
});
