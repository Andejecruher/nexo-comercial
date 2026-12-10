import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import {
  getCommunicationLineCached,
} from '../../services/communication-line-cache.service';
import { createMetaSignatureMiddleware } from '../../middlewares/metaSignature.middleware';

jest.mock('../../services/communication-line-cache.service', () => ({
  getCommunicationLineCached: jest.fn(),
}));

const mockedLine = getCommunicationLineCached as jest.MockedFunction<
  typeof getCommunicationLineCached
>;

const IDENTIFIER_A = '111111111111';
const IDENTIFIER_B = '222222222222';

interface LineFixture {
  externalIdentifier: string;
  whatsappAppSecret: string | null;
  isActive?: boolean;
}

let lines: Record<string, LineFixture>;

function sign(body: string, secret: string): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
}

function app() {
  const server = express();
  server.use(
    express.json({
      verify: (req, _res, buffer) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
      },
    }),
  );
  server.post(
    '/webhook',
    createMetaSignatureMiddleware({} as never),
    (_req, res) => {
      res.json({ accepted: true });
    },
  );
  return server;
}

function payload(identifier: string): string {
  return JSON.stringify({
    entry: [{ changes: [{ value: { metadata: { phone_number_id: identifier } } }] }],
  });
}

beforeEach(() => {
  lines = {
    [IDENTIFIER_A]: {
      externalIdentifier: IDENTIFIER_A,
      whatsappAppSecret: 'secret-a',
      isActive: true,
    },
    [IDENTIFIER_B]: {
      externalIdentifier: IDENTIFIER_B,
      whatsappAppSecret: 'secret-b',
      isActive: true,
    },
  };
  mockedLine.mockReset();
  mockedLine.mockImplementation(async (_prisma, params) => {
    const identifier = params.externalIdentifier;
    const line = identifier === undefined ? undefined : lines[identifier];
    return (line ?? null) as never;
  });
});

describe('HMAC secret rotation and line isolation', () => {
  it('accepts the current secret and rejects the previous one after rotation', async () => {
    const body = payload(IDENTIFIER_A);
    const previous = sign(body, 'secret-old');

    // Before rotation the line still has the old secret: the old signature is valid.
    lines[IDENTIFIER_A].whatsappAppSecret = 'secret-old';
    expect(
      (await request(app()).post('/webhook').set('X-Hub-Signature-256', previous).type('json').send(body))
        .status,
    ).toBe(200);

    // Rotation: the line now carries the new secret.
    lines[IDENTIFIER_A].whatsappAppSecret = 'secret-new';
    const rejected = await request(app())
      .post('/webhook')
      .set('X-Hub-Signature-256', previous)
      .type('json').send(body);
    expect(rejected.status).toBe(401);

    const accepted = await request(app())
      .post('/webhook')
      .set('X-Hub-Signature-256', sign(body, 'secret-new'))
      .type('json').send(body);
    expect(accepted.status).toBe(200);
  });

  it('rejects a disabled line even with a valid signature', async () => {
    lines[IDENTIFIER_A].isActive = false;
    const body = payload(IDENTIFIER_A);
    const response = await request(app())
      .post('/webhook')
      .set('X-Hub-Signature-256', sign(body, 'secret-a'))
      .type('json').send(body);
    expect(response.status).toBe(401);
  });

  it('never falls back to another line secret', async () => {
    const body = payload(IDENTIFIER_A);
    // Signed with line B's secret while the payload names line A.
    const response = await request(app())
      .post('/webhook')
      .set('X-Hub-Signature-256', sign(body, 'secret-b'))
      .type('json').send(body);
    expect(response.status).toBe(401);
    expect(mockedLine).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ externalIdentifier: IDENTIFIER_A, bypassCache: true }),
    );
  });

  it('rejects a batched payload when any referenced line fails', async () => {
    const body = JSON.stringify({
      entry: [
        {
          changes: [
            { value: { metadata: { phone_number_id: IDENTIFIER_A } } },
            { value: { metadata: { phone_number_id: IDENTIFIER_B } } },
          ],
        },
      ],
    });
    const response = await request(app())
      .post('/webhook')
      .set('X-Hub-Signature-256', sign(body, 'secret-a'))
      .type('json').send(body);
    expect(response.status).toBe(401);
  });

  it('rejects a missing signature and a missing raw body', async () => {
    const body = payload(IDENTIFIER_A);
    expect((await request(app()).post('/webhook').type('json').send(body)).status).toBe(401);

    const server = express();
    server.post('/webhook', createMetaSignatureMiddleware({} as never), (_req, res) =>
      res.json({ accepted: true }),
    );
    const noRawBody = await request(server)
      .post('/webhook')
      .set('X-Hub-Signature-256', sign(body, 'secret-a'))
      .type('json').send(body);
    expect(noRawBody.status).toBe(400);
  });
});
