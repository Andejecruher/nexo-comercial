import { createHmac } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

import {
  mountSimulatedWhatsAppIngress,
  type InboundEvent,
} from '../../saas/whatsapp-events/ingress';
import { handleSaasError } from '../../saas/errors';

const owner = { tenantId: 'tenant-a', integrationId: 'integration-a', metaAppId: '1001' };
const waba = { ...owner, wabaId: 'waba-a', metaWabaId: '2001', status: 'active' };
const line = (suffix: number) => ({
  ...waba,
  lineId: 'line-' + suffix,
  phoneNumberId: '300' + suffix,
});
const secret = 'simulation-only-signing-key';
const path = '/api/saas/simulation/webhooks/whatsapp/callback-a';

function delivery(...lines: number[]) {
  return {
    object: 'whatsapp_business_account',
    tenant_id: 'untrusted-tenant',
    entry: [
      {
        id: waba.metaWabaId,
        changes: lines.map((suffix) => ({
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { phone_number_id: line(suffix).phoneNumberId },
            messages: [
              {
                id: 'wamid.same',
                from: '529622224466',
                timestamp: '1760000000',
                type: 'text',
                text: { body: 'hello' },
              },
            ],
          },
        })),
      },
    ],
  };
}

function app(
  persist: (events: readonly InboundEvent[]) => Promise<void>,
  wake?: () => Promise<void>,
  admissionTimeoutMs?: number,
) {
  const server = express();
  mountSimulatedWhatsAppIngress(server, {
    directory: {
      findAuthorities: (id) =>
        id === 'callback-a'
          ? [
              {
                ...owner,
                callbackId: id,
                tenantStatus: 'active',
                integrationStatus: 'active',
                appSecret: secret,
              },
            ]
          : [],
      findWabas: () => [waba],
      findLines: ({ phoneNumberId }) =>
        [line(1), line(2)].filter((item) => item.phoneNumberId === phoneNumberId),
    },
    persist,
    wake,
    admissionTimeoutMs,
  });
  server.use(handleSaasError);
  return server;
}

function send(server: express.Express, body: object, key = secret, url = path) {
  const raw = JSON.stringify(body);
  const signature = 'sha256=' + createHmac('sha256', key).update(raw).digest('hex');
  return request(server)
    .post(url)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signature)
    .send(raw);
}

describe('signed simulated WhatsApp ingress', () => {
  it('acknowledges only after durable persistence and preserves the signed line per change', async () => {
    const order: string[] = [];
    const persist = jest.fn(async (_events: readonly InboundEvent[]) => {
      await Promise.resolve();
      order.push('committed');
    });
    const wake = jest.fn(async () => {
      order.push('wake');
      throw new Error('emulator unavailable');
    });
    await send(app(persist, wake), delivery(1, 2)).expect(204);
    expect(order).toEqual(['committed', 'wake']);
    expect(persist).toHaveBeenCalledWith([
      expect.objectContaining({
        kind: 'message',
        tenantId: 'tenant-a',
        lineId: 'line-1',
        externalId: 'wamid.same',
        phone: '529622224466',
      }),
      expect.objectContaining({
        kind: 'message',
        tenantId: 'tenant-a',
        lineId: 'line-2',
        externalId: 'wamid.same',
        phone: '529622224466',
      }),
    ]);
  });

  it('rejects invalid signatures, unknown callbacks and a mixed unauthorized delivery without any writes', async () => {
    const persist = jest.fn(async () => undefined);
    const server = app(persist);
    await send(server, delivery(1), 'not-the-key').expect(401);
    await send(
      server,
      delivery(1),
      secret,
      '/api/saas/simulation/webhooks/whatsapp/unknown',
    ).expect(401);
    await send(server, delivery(1, 3)).expect(403);
    expect(persist).not.toHaveBeenCalled();
  });

  it('does not acknowledge a failed durable write or issue a wake-up', async () => {
    const persist = jest.fn(async () => {
      throw new Error('database unavailable');
    });
    const wake = jest.fn(async () => undefined);
    await send(app(persist, wake), delivery(1)).expect(503);
    expect(wake).not.toHaveBeenCalled();
  });

  it('rejects a body that does not finish inside the local admission budget', async () => {
    const persist = jest.fn(async () => undefined);
    const listener = app(persist, undefined, 100).listen(0, '127.0.0.1');
    try {
      await once(listener, 'listening');
      const address = listener.address();
      if (!address || typeof address === 'string') throw new Error('Missing test listener');
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const client = httpRequest(
          {
            host: '127.0.0.1',
            port: address.port,
            path,
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
          },
          (response) => {
            response.resume();
            response.once('end', () => resolve(response.statusCode));
            response.once('error', reject);
          },
        );
        client.once('error', reject);
        client.setTimeout(1_000, () => client.destroy(new Error('Admission did not reply')));
        client.write('{');
      });
      expect(status).toBe(408);
      expect(persist).not.toHaveBeenCalled();
    } finally {
      listener.closeAllConnections();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
  });

  it('does not turn a late durable completion into an HTTP success or early wake', async () => {
    let complete!: () => void;
    const persist = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    const wake = jest.fn(async () => undefined);
    await send(app(persist, wake, 100), delivery(1)).expect(503);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(wake).not.toHaveBeenCalled();
    complete();
    await Promise.resolve();
    await Promise.resolve();
    expect(wake).toHaveBeenCalledTimes(1);
  });
});
