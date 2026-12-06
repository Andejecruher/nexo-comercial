import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';

import { handleSaasError } from '../../saas/errors';
import {
  mountReceiveOnlyWhatsAppIngress,
  type ReceiveOnlyWebhookSnapshot,
} from '../../saas/whatsapp-events/receive-only-ingress';
import type { InboundEvent } from '../../saas/whatsapp-events/ingress';

jest.mock('../../saas/app', () => ({ createSaasApp: jest.fn(() => () => undefined) }));
jest.mock('../../saas/identity', () => ({ createIdentity: jest.fn(() => ({})) }));
jest.mock('../../saas/whatsapp-events/receive-only-directory', () => ({
  createReceiveOnlyWhatsAppDirectory: jest.fn(async () => ({ load: async () => undefined })),
}));
jest.mock('../../saas/whatsapp-events/inbox', () => ({
  createReceiveOnlyWhatsAppInbox: jest.fn(async () => async () => undefined),
}));
jest.mock('../../saas/whatsapp-events/batches', () => ({
  createSimulatedWhatsAppBatchRunner: jest.fn(() => ({ tick: async () => 'idle' })),
}));
jest.mock('../../saas/whatsapp-events/realtime', () => ({
  attachWhatsappRealtime: jest.fn(() => ({ close: () => undefined })),
}));

import { createSaasApp } from '../../saas/app';
import { createIdentity } from '../../saas/identity';
import { createReceiveOnlyWhatsAppProfile } from '../../saas/whatsapp-events/receive-only';

const owner = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  integrationId: '20000000-0000-4000-8000-000000000002',
  metaAppId: '1001',
};
const waba = { ...owner, wabaId: '30000000-0000-4000-8000-000000000003', metaWabaId: '2001', status: 'active' };
const line = {
  ...waba,
  lineId: '40000000-0000-4000-8000-000000000004',
  phoneNumberId: '3001',
  status: 'active',
};
const appSecret = 'fixture-only-receive-app-secret';
const verifyToken = 'fixture-only-verify-token';
const sender = '529622224466';
const callbackId = owner.integrationId;
const path = `/api/saas/webhooks/whatsapp/${callbackId}`;

function snapshot(overrides: Partial<ReceiveOnlyWebhookSnapshot> = {}): ReceiveOnlyWebhookSnapshot {
  return {
    directory: {
      findAuthorities: (id) =>
        id === callbackId
          ? [{ ...owner, callbackId, tenantStatus: 'active', integrationStatus: 'active', appSecret }]
          : [],
      findWabas: ({ metaWabaId }) => (metaWabaId === waba.metaWabaId ? [waba] : []),
      findLines: ({ phoneNumberId }) => (phoneNumberId === line.phoneNumberId ? [line] : []),
    },
    verifyToken,
    verificationEnabled: true,
    receptionConfigured: true,
    inboundSenders: [sender],
    ingressSuspended: false,
    ...overrides,
  };
}

function delivery(from = sender, id = 'wamid.receive-only') {
  return {
    object: 'whatsapp_business_account',
    tenantId: 'untrusted-body-tenant',
    entry: [
      {
        id: waba.metaWabaId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: line.phoneNumberId },
              messages: [{ id, from, timestamp: '1760000000', type: 'text', text: { body: 'hello' } }],
            },
          },
        ],
      },
    ],
  };
}

function templateStatusUpdate() {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: waba.metaWabaId,
        changes: [
          {
            field: 'message_template_status_update',
            value: {
              message_template_id: '123456',
              message_template_name: 'fixture_template',
              event: 'approved',
            },
          },
        ],
      },
    ],
  };
}

function fixture(current: ReceiveOnlyWebhookSnapshot | undefined = snapshot()) {
  const load = jest.fn(async (id: string) => (id === callbackId ? current : undefined));
  const persist = jest.fn(async (_events: readonly InboundEvent[]) => undefined);
  const wake = jest.fn(async () => undefined);
  const app = express();
  mountReceiveOnlyWhatsAppIngress(app, { load, persist, wake });
  app.use(handleSaasError);
  return { app, load, persist, wake };
}

function signed(body: object, key = appSecret) {
  const raw = JSON.stringify(body);
  return {
    raw,
    signature: 'sha256=' + createHmac('sha256', key).update(raw).digest('hex'),
  };
}

function post(app: express.Express, body: object, key = appSecret, url = path) {
  const { raw, signature } = signed(body, key);
  return request(app)
    .post(url)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signature)
    .send(raw);
}

describe('receive-only WhatsApp webhook challenge', () => {
  it('returns only the expected challenge for a valid authorized verification', async () => {
    const { app, persist, wake } = fixture();
    const response = await request(app)
      .get(path)
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '1158201444' })
      .expect(200);
    expect(response.text).toBe('1158201444');
    expect(response.body).toEqual({});
    expect(persist).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
  });

  it.each([
    [{ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '123' }, 401],
    [{ 'hub.mode': 'unsubscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '123' }, 400],
    [{ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken }, 400],
    [{ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': 'not-an-integer' }, 400],
  ])('rejects an invalid challenge without persistence: %j', async (query, status) => {
    const { app, persist } = fixture();
    await request(app).get(path).query(query).expect(status);
    expect(persist).not.toHaveBeenCalled();
  });

  it('rejects repeated challenge parameters', async () => {
    const { app, persist } = fixture();
    await request(app)
      .get(`${path}?hub.mode=subscribe&hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=123`)
      .expect(400);
    expect(persist).not.toHaveBeenCalled();
  });

  it('reports incomplete configuration without exposing credential material', async () => {
    const { app } = fixture(snapshot({ verifyToken: undefined }));
    const response = await request(app)
      .get(path)
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '123' })
      .expect(503);
    expect(JSON.stringify(response.body)).not.toContain(verifyToken);
    expect(JSON.stringify(response.body)).not.toContain(appSecret);
  });

  it('does not mount the external receiver by default', async () => {
    const app = express();
    app.use(handleSaasError);
    await request(app)
      .get(path)
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '123' })
      .expect(404);
    await post(app, delivery()).expect(404);
  });

  it('does not log the verify token on a rejected challenge', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { app } = fixture();
      await request(app)
        .get(path)
        .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong-secret', 'hub.challenge': '123' })
        .expect(401);
      expect(error.mock.calls.flat().join(' ')).not.toContain(verifyToken);
      expect(error.mock.calls.flat().join(' ')).not.toContain('wrong-secret');
    } finally {
      error.mockRestore();
    }
  });

  it('keeps challenge verification available while new ingress is suspended', async () => {
    const { app } = fixture(snapshot({ ingressSuspended: true }));
    await request(app)
      .get(path)
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '123' })
      .expect(200)
      .expect('123');
    await post(app, delivery()).expect(503);
  });
});

describe('receive-only WhatsApp authenticated ingress', () => {
  it('persists an authorized signed text delivery before ACK and emits no dispatch', async () => {
    const order: string[] = [];
    const { app, persist, wake } = fixture();
    persist.mockImplementation(async (events) => {
      order.push('committed');
      expect(events).toEqual([
        expect.objectContaining({ kind: 'message', phone: sender, body: 'hello', tenantId: owner.tenantId }),
      ]);
    });
    wake.mockImplementation(async () => {
      order.push('wake');
    });
    await post(app, delivery()).expect(204);
    expect(order).toEqual(['committed', 'wake']);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid signatures and altered bodies before any business effect', async () => {
    const { app, persist, wake } = fixture();
    await post(app, delivery(), 'wrong-signing-key').expect(401);
    const raw = JSON.stringify(delivery());
    const signature = 'sha256=' + createHmac('sha256', appSecret).update(raw).digest('hex');
    await request(app)
      .post(path)
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signature)
      .send(raw.replace('hello', 'altered'))
      .expect(401);
    expect(persist).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
  });

  it('rejects unknown callbacks and unresolved provider scopes without trying another secret', async () => {
    const { app, load, persist } = fixture();
    await post(app, delivery(), appSecret, '/api/saas/webhooks/whatsapp/unknown').expect(403);
    expect(load).toHaveBeenCalledWith('unknown');
    expect(load).toHaveBeenCalledTimes(1);
    expect(persist).not.toHaveBeenCalled();
  });

  it('rejects an unauthorized sender and rejects a mixed multi-event delivery atomically', async () => {
    const { app, persist } = fixture();
    await post(app, delivery('529622224477')).expect(403);
    const mixed = delivery();
    mixed.entry[0].changes.push({
      field: 'messages',
      value: {
        messaging_product: 'whatsapp',
        metadata: { phone_number_id: line.phoneNumberId },
        messages: [
          { id: 'wamid.third-party', from: '529622224488', timestamp: '1760000000', type: 'text', text: { body: 'third party' } },
        ],
      },
    });
    await post(app, mixed).expect(403);
    expect(persist).not.toHaveBeenCalled();
  });

  it('fails closed while suspended and never wakes a worker', async () => {
    const { app, persist, wake } = fixture(snapshot({ ingressSuspended: true }));
    await post(app, delivery()).expect(503);
    expect(persist).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
  });

  it('does not ACK a failed durable commit', async () => {
    const { app, persist, wake } = fixture();
    persist.mockRejectedValue(new Error('synthetic commit unavailable'));
    await post(app, delivery()).expect(503);
    expect(wake).not.toHaveBeenCalled();
  });

  it.each([false, true])('rejects prior send receipts without persisting, including mixed deliveries (%s)', async (mixed) => {
    const { app, persist, wake } = fixture();
    const value = delivery().entry[0]!.changes[0]!.value;
    const receipt = { id: 'wamid.prior-send', recipient_id: sender, timestamp: '1760000000', status: 'delivered' };
    const body = { object: 'whatsapp_business_account', entry: [{ id: waba.metaWabaId, changes: [{
      field: 'messages', value: { ...value, messages: mixed ? value.messages : undefined, statuses: [receipt] },
    }] }] };
    await post(app, body).expect(403, { error: 'receipts_not_supported' });
    expect(persist).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
  });

  it('rejects a signed template-status delivery that decodes to zero persistable events', async () => {
    const { app, persist, wake } = fixture();
    await post(app, templateStatusUpdate()).expect(400);
    expect(persist).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
  });
});

describe('receive-only WhatsApp profile cookie parity', () => {
  const mockedApp = createSaasApp as jest.Mock;
  const mockedIdentity = createIdentity as jest.Mock;

  it.each([false, true])('passes secureCookies=%s unchanged to app and identity', async (secureCookies) => {
    mockedApp.mockClear();
    mockedIdentity.mockClear();
    const profile = await createReceiveOnlyWhatsAppProfile({
      runtime: {} as never,
      worker: {} as never,
      platform: undefined,
      credentialKey: Buffer.alloc(32, 7),
      webOrigin: 'http://127.0.0.1:4000',
      jwtSecret: 'x'.repeat(32),
      secureCookies,
    });
    expect(profile).toBeDefined();
    expect(mockedApp).toHaveBeenCalledWith(expect.objectContaining({ secureCookies }));
    expect(mockedIdentity).toHaveBeenCalledWith(expect.anything(), expect.anything(), secureCookies);
  });
});
