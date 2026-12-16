import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { createServer, type Server } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ControlledHttpsTransport,
  ExternalTransportError,
} from '../../../services/external/controlled-https.transport';
import type { ExternalTransportRequest } from '../../../services/external/external-effect.contracts';

/**
 * Phase 2.8F.3 - controlled transport evidence against a local TLS server.
 *
 * No external network is contacted. The certificate names `effect.invalid`,
 * which does not resolve; the transport reaches the local server only through
 * the pinned address, proving the connection uses the pinned lookup instead of
 * re-resolving DNS. Redirects, compressed bodies, oversized bodies and slow
 * responses are refused locally.
 */
let dir: string;
let server: Server;
let port: number;
let ca: Buffer;
let transport: ControlledHttpsTransport;
const seenAuthorization: string[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'f3-tls-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(dir, 'key.pem'),
      '-out',
      join(dir, 'cert.pem'),
      '-days',
      '1',
      '-subj',
      '/CN=effect.invalid',
      '-addext',
      'subjectAltName=DNS:effect.invalid,IP:127.0.0.1',
    ],
    { stdio: 'pipe' },
  );
  const cert = readFileSync(join(dir, 'cert.pem'));
  const key = readFileSync(join(dir, 'key.pem'));
  ca = cert;

  server = createServer({ cert, key }, (req, res) => {
    seenAuthorization.push(req.headers.authorization ?? '');
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'https://effect.invalid/ok' });
      res.end();
      return;
    }
    if (req.url === '/gzip') {
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
      });
      res.end('{"accepted":true}');
      return;
    }
    if (req.url === '/html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html></html>');
      return;
    }
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ accepted: true, echo: 'x'.repeat(512) }));
      return;
    }
    if (req.url === '/slow') {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"accepted":true}');
      }, 300);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ accepted: true, echo: 'pinned-ok' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind');
  port = address.port;
  transport = new ControlledHttpsTransport({ ca });
}, 60_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

function request(path: string, overrides: Partial<ExternalTransportRequest> = {}) {
  return {
    method: 'POST' as const,
    url: `https://effect.invalid${path}`,
    hostname: 'effect.invalid',
    port,
    pinnedAddress: '127.0.0.1',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: 'Bearer SYNTHETIC_F3_TRANSPORT_SECRET',
    },
    body: '{"prompt":"hello"}',
    timeoutMs: 1000,
    maxResponseBytes: 256,
    ...overrides,
  };
}

async function expectTransportCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ExternalTransportError);
    expect((error as ExternalTransportError).code).toBe(code);
    return;
  }
  throw new Error(`Expected transport error ${code}`);
}

describe('ControlledHttpsTransport (local TLS server)', () => {
  it('connects through the pinned address without resolving the hostname', async () => {
    const response = await transport.send(request('/ok'));
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ accepted: true, echo: 'pinned-ok' });
    expect(response.bytes).toBeGreaterThan(0);
    expect(seenAuthorization.at(-1)).toBe('Bearer SYNTHETIC_F3_TRANSPORT_SECRET');
  });

  it('refuses to follow a redirect', async () => {
    await expectTransportCode(transport.send(request('/redirect')), 'redirect_refused');
  });

  it('refuses a compressed response instead of decompressing it', async () => {
    await expectTransportCode(transport.send(request('/gzip')), 'compressed_response_refused');
  });

  it('rejects a non-JSON content type', async () => {
    await expectTransportCode(transport.send(request('/html')), 'content_type_rejected');
  });

  it('aborts a response that exceeds the byte bound', async () => {
    await expectTransportCode(
      transport.send(request('/big', { maxResponseBytes: 64 })),
      'response_too_large',
    );
  });

  it('aborts on the timeout bound', async () => {
    await expectTransportCode(
      transport.send(request('/slow', { timeoutMs: 50 })),
      'timeout',
    );
  });

  it('rejects invalid pinned addresses before opening a socket', async () => {
    await expectTransportCode(
      transport.send(request('/ok', { pinnedAddress: 'not-an-ip' })),
      'invalid_request',
    );
  });

  it('fails closed on a certificate that does not cover the hostname', async () => {
    await expectTransportCode(
      transport.send(request('/ok', { hostname: 'other.invalid' })),
      'network_error',
    );
  });
});
