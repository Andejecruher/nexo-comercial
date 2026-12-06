const assert = require('node:assert/strict');
const { execFileSync, fork } = require('node:child_process');
const { createHmac, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const fixture = require('./fixture.cjs');

const MAX_BODY = 256 * 1024;
const callback = '/api/saas/webhooks/whatsapp/' + fixture.callbackId;
const appErrorCallback = '/api/saas/webhooks/whatsapp/' + fixture.errorId;
const marker = (label) => `dry-${label}-${randomBytes(16).toString('hex')}+:/`;
const token = marker('verify');
const wrongToken = marker('invalid');
const missingTokenMarker = marker('missing');
const sentinels = [token, wrongToken, missingTokenMarker];
const challenge = '?hub.mode=subscribe&hub.challenge=1234567890';
const tokenParam = (value) => '&hub.verify_token=' + encodeURIComponent(value);
const forbidden = [...sentinels.flatMap((value) => [value, encodeURIComponent(value), value.slice(0, -3)]),
  'hub.verify_token=', 'hub.challenge='];
const responseSurfaces = [];
const webError = (error) => JSON.stringify({ error });

function request(transport, port, options = {}) {
  return new Promise((resolve, reject) => {
    const req = transport.request({ host: '127.0.0.1', port, path: options.path ?? callback,
      method: options.method ?? 'GET', headers: options.headers, ca: options.ca, agent: false,
      signal: AbortSignal.timeout(8000) }, (res) => {
      const chunks = [];
      const protocol = res.socket.getProtocol?.();
      res.on('data', (chunk) => chunks.push(chunk));
      res.once('error', reject);
      res.once('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        responseSurfaces.push(res.rawHeaders.join('\n'), body);
        resolve({ status: res.statusCode, headers: res.headers, body, protocol });
      });
    });
    req.once('error', reject);
    for (const chunk of options.chunks ?? []) req.write(chunk);
    if (!options.partial) req.end(options.body);
  });
}

function expect(result, status, body) {
  assert.equal(result.status, status);
  // Do not let the assertion engine render the response if it contains the marker.
  assert.ok(result.body === body, `unexpected response body for expected status ${status}`);
}

async function waitFor(get, condition) {
  for (let i = 0; i < 60; i++) {
    const value = await get();
    if (condition(value)) return value;
    await delay(100);
  }
  assert.fail('timed out waiting for fixture evidence');
}

function worker(script, args, env) {
  const proc = fork(path.join(__dirname, script), args, { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const logs = { stdout: [], stderr: [] };
  for (const stream of Object.keys(logs)) proc[stream].on('data', (chunk) => logs[stream].push(chunk));
  const closed = once(proc, 'close');
  const started = Promise.race([once(proc, 'message').then(([value]) => value.port),
    closed.then(() => { throw new Error(`${script} stopped before ready`); })]);
  // Observe early rejections if fixture setup is interrupted before awaiting readiness.
  started.catch(() => {});
  let stopping;
  return {
    started,
    output: (stream) => Buffer.concat(logs[stream]).toString('utf8'),
    stop() {
      stopping ??= (async () => {
        if (proc.connected) proc.send({ shutdown: true }, () => {});
        const timer = setTimeout(() => proc.kill('SIGKILL'), 8000);
        try {
          assert.deepEqual(await closed, [0, null], `${script} did not shut down cleanly`);
        } finally {
          clearTimeout(timer);
        }
      })();
      return stopping;
    },
  };
}

function signed(id) {
  // Intentionally non-canonical JSON, with CRLF, significant UTF-8 bytes and trailing whitespace.
  return Buffer.from(`{\r\n  "entry": [ { "changes": [ { "value": {
    "messages": [ { "text": { "body": "${fixture.signedText}" }, "type": "text",
                    "timestamp": "1800000000", "from": "${fixture.sender}", "id": "${id}" } ],
    "metadata": { "phone_number_id": "${fixture.phoneNumberId}" }, "messaging_product": "whatsapp"
  }, "field": "messages" } ], "id": "${fixture.metaWabaId}" } ],
  "object": "whatsapp_business_account" }\r\n  `);
}
const signature = (body) => 'sha256=' + createHmac('sha256', fixture.appSecret).update(body).digest('hex');

function isolatedEvidence() {
  const ipv4 = fs.readFileSync('/proc/net/route', 'utf8').trim().split('\n').slice(1).map((line) => line.trim().split(/\s+/));
  const ipv6 = fs.readFileSync('/proc/net/ipv6_route', 'utf8').trim().split('\n').filter(Boolean).map((line) => line.trim().split(/\s+/));
  const byInterface = os.networkInterfaces();
  assert.ok(fs.readlinkSync('/proc/self/ns/net') === process.env.DRY_NAMESPACE, 'shares PostgreSQL and emulator namespace');
  assert.deepEqual(fs.readdirSync('/sys/class/net'), ['lo']);
  assert.deepEqual(Object.keys(byInterface), ['lo']);
  assert.ok(byInterface.lo.some(({ address }) => address === '127.0.0.1'));
  assert.ok(byInterface.lo.every(({ internal, address }) => internal && ['127.0.0.1', '::1'].includes(address)));
  assert.ok(ipv4.every(([name, dest]) => name === 'lo' && dest !== '00000000'), 'no IPv4 external or default route');
  assert.ok(ipv6.every(([dest, prefix, , , , , , , flags, name]) => name === 'lo' &&
    (!(dest === '0'.repeat(32) && prefix === '00') || (Number.parseInt(flags, 16) & 0x200) !== 0)),
  'no IPv6 external or usable default route');
  return `interfaces=lo (${byInterface.lo.map(({ address }) => address).join(', ')}); non-loopback routes=0; usable default routes=0`;
}

function isolatedSinkProbe(host, port) {
  assert.ok(Number.isInteger(port) && port > 1024 && port <= 65535);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    socket.setTimeout(1500, () => socket.destroy(new Error('controlled sink probe timed out')));
    socket.once('error', reject);
    socket.once('connect', () => { socket.destroy(); resolve(); });
  });
}

test('dry namespace, TLS, and receive-only gateway acceptance', { timeout: 65_000 }, async (t) => {
  // A failed child TAP test does not reject its parent. Enforce the whole
  // isolation prerequisite here, before allocating credentials or listeners.
  const isolation = isolatedEvidence();
  await assert.rejects(isolatedSinkProbe('127.0.0.1', Number(process.env.DRY_SINK_V4)), { code: 'ECONNREFUSED' });
  await assert.rejects(isolatedSinkProbe('::1', Number(process.env.DRY_SINK_V6)), { code: 'ECONNREFUSED' });
  await t.test('namespace: default deny independently of application behavior', () => {
    console.log(isolation);
    console.log('controlled host sinks (IPv4/IPv6): both isolated TCP connects refused (ECONNREFUSED)');
  });

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-inbound-acceptance-'));
  let app, proxy;
  t.after(async () => {
    try {
      const results = await Promise.allSettled([proxy?.stop(), app?.stop()]);
      assert.ok(results.every(({ status }) => status === 'fulfilled'), 'all disposable listeners stopped');
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
  const key = path.join(scratch, 'server.key');
  const cert = path.join(scratch, 'server.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  app = worker('fixture.cjs', [], { ...process.env, DRY_VERIFY_TOKEN: token });
  const appPort = await app.started;
  proxy = worker('proxy.cjs', [key, cert, String(appPort)], { PATH: process.env.PATH });
  const proxyPort = await proxy.started;
  const ca = fs.readFileSync(cert);
  const tls = (options) => request(https, proxyPort, { ca, ...options });
  const state = async () => {
    const evidence = await request(http, appPort, { path: fixture.evidence });
    assert.equal(evidence.status, 200);
    return JSON.parse(evidence.body);
  };
  const noEffects = (before, after) => {
    assert.ok(JSON.stringify(after.rows) === JSON.stringify(before.rows), 'fixture PostgreSQL journal did not change');
    assert.equal(after.wakeAttempts, before.wakeAttempts, 'no additional wake attempts');
    assert.equal(after.wakeups, before.wakeups, 'no additional Pub/Sub deliveries');
  };
  const get = (query) => tls({ path: callback + query });
  const post = (body, options = {}) => tls({ method: 'POST', body,
    ...options, headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature(body), ...options.headers } });

  await t.test('TLS verifies the ephemeral IP SAN and rejects an untrusted certificate', async () => {
    await assert.rejects(request(https, proxyPort, { path: callback + challenge + tokenParam(token) }),
      { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    const result = await get(challenge + tokenParam(token));
    expect(result, 200, '1234567890');
    assert.match(result.headers['content-type'], /^text\/plain\b/);
    assert.ok(['TLSv1.2', 'TLSv1.3'].includes(result.protocol));
    console.log(`TLS negotiated ${result.protocol}; trust and hostname/IP verification enabled`);
  });

  await t.test('challenge: valid, invalid, missing, repeated tokens and actual app error', async () => {
    const before = await state();
    expect(await get(challenge + tokenParam(token)), 200, '1234567890');
    expect(await get(challenge + tokenParam(wrongToken)), 401, webError('unauthorized'));
    expect(await get(challenge + '&diagnostic=' + encodeURIComponent(missingTokenMarker)), 400, webError('invalid_request'));
    expect(await get(challenge + tokenParam(token) + tokenParam(wrongToken)), 400, webError('invalid_request'));
    expect(await tls({ path: appErrorCallback + challenge + tokenParam(token) }), 500, webError('internal_error'));
    noEffects(before, await state());
  });

  await t.test('positive signed byte-preserving POST; changed JSON serialization is rejected', async () => {
    const original = signed('wamid.dry-1');
    const changed = Buffer.from(JSON.stringify(JSON.parse(original.toString('utf8'))));
    expect(await post(changed, { headers: { 'x-hub-signature-256': signature(original) } }), 401, webError('unauthorized'));
    const before = await state();
    assert.ok(before.rows.length === 0 && before.wakeAttempts === 0 && before.wakeups === 0, 'signature rejection has no effects');
    expect(await post(original), 204, '');
    const after = await waitFor(state, ({ wakeups }) => wakeups === 1);
    assert.ok(after.rows.length === 1 && after.rows[0].id === 'wamid.dry-1' && after.rows[0].body === fixture.signedText);
    assert.equal(after.wakeAttempts, 1);
    console.log('Signed raw UTF-8 JSON: PostgreSQL fixture row committed and one Pub/Sub hint received');
  });

  await t.test('proxy strips client metadata and replaces upstream Host', async () => {
    const before = await state();
    const result = await get(challenge + tokenParam(token));
    expect(result, 200, '1234567890');
    expect(await tls({ path: callback + challenge + tokenParam(token), headers: {
      Host: '127.0.0.1', Cookie: 'fixture=1', Authorization: 'Bearer fixture-only',
      Forwarded: 'proto=https', 'X-Forwarded-For': '127.0.0.1', 'X-Dry-Extra': 'fixture',
      Connection: 'close, x-dry-hop', 'X-Dry-Hop': 'fixture',
    } }), 200, '1234567890');
    const after = await state();
    assert.equal(after.requests - before.requests, 2);
    assert.equal(after.unexpectedHeaders, before.unexpectedHeaders, 'metadata/host forwarded rather than dropped/replaced');
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.ok(result.headers['x-request-id'] === undefined, 'upstream internal headers are not exposed');
  });

  await t.test('public allowlist denies other methods and app, control, and internal paths', async () => {
    const health = '/api/saas/health';
    expect(await request(http, appPort, { path: health }), 200, '{"status":"ok","profile":"saas"}');
    const before = await state();
    for (const route of [health, fixture.evidence, '/api/saas/platform/tenants', '/socket.io/', '/api/v1/webhook',
      '/api/saas/whatsapp', '/api/saas/simulation/webhooks/whatsapp/' + fixture.callbackId, callback + '/']) {
      expect(await tls({ path: route }), 404, webError('not_found'));
    }
    expect(await tls({ method: 'PUT', path: callback + challenge + tokenParam(token) }), 405, webError('method_not_allowed'));
    expect(await tls({ method: 'HEAD' }), 405, '');
    const method = await tls({ method: 'OPTIONS' });
    expect(method, 405, webError('method_not_allowed'));
    assert.equal(method.headers.allow, 'GET, POST');
    const after = await state();
    assert.equal(after.requests, before.requests, 'rejections never reached the callback');
    noEffects(before, after);
  });

  await t.test('proxy bounds header, target and body bytes; exact limit still accepts signed bytes', async () => {
    const before = await state();
    const huge = Buffer.alloc(MAX_BODY + 1, 0x20);
    expect(await tls({ headers: { 'X-Dry-Padding': 'x'.repeat(9000) } }), 431, webError('headers_too_large'));
    expect(await get(challenge + tokenParam(token) + '&pad=' + 'a'.repeat(4096)), 414, webError('uri_too_long'));
    expect(await post(huge, { headers: { 'content-length': huge.length } }), 413, webError('payload_too_large'));
    expect(await post(huge, { body: undefined, chunks: [huge.subarray(0, MAX_BODY / 2), huge.subarray(MAX_BODY / 2)] }),
      413, webError('payload_too_large'));
    const raw = signed('wamid.dry-2');
    expect(await post(raw, { headers: { 'content-encoding': 'gzip' } }), 415, webError('unsupported_media_type'));
    expect(await post(raw, { body: undefined, chunks: [raw.subarray(0, 1)], partial: true }), 408, webError('request_timeout'));
    const after = await state();
    assert.equal(after.requests, before.requests, 'edge bounds must reject before upstream');
    noEffects(before, after);
    const exact = Buffer.concat([raw, Buffer.alloc(MAX_BODY - raw.length, 0x20)]);
    expect(await post(exact, { headers: { 'content-length': exact.length } }), 204, '');
    const stored = await waitFor(state, ({ wakeups }) => wakeups === 2);
    assert.ok(stored.rows.length === 2 && stored.rows[1].id === 'wamid.dry-2' && stored.rows[1].body === fixture.signedText);
    assert.equal(stored.wakeAttempts, 2);
  });

  await t.test('proxy upstream failure returns a fixed 502 and logs no target', async () => {
    await app.stop();
    expect(await get(challenge + tokenParam(token) + '&probe=' + encodeURIComponent(wrongToken)), 502, webError('bad_gateway'));
  });

  await t.test('captured actual app/proxy output and responses contain no sentinels or raw queries', async () => {
    await proxy.stop();
    const appOut = app.output('stdout');
    const appError = app.output('stderr');
    const access = proxy.output('stdout');
    const proxyError = proxy.output('stderr');
    const clean = (surface) => !forbidden.some((marker) => surface.includes(marker));
    // In-memory controls: the scanner must recognize plaintext and query-encoded forms.
    for (const marker of sentinels) assert.ok(!clean(marker) && !clean(encodeURIComponent(marker)), 'sentinel detection control');
    assert.ok([...responseSurfaces, appOut, appError, access, proxyError].every(clean),
      'a token sentinel or raw verification query appeared in captured logs or HTTP output (withheld)');
    assert.match(appOut, /app fixture ready/);
    assert.match(appError, /^SaaS request failed \{ requestId: '[0-9a-f-]+' \}\r?\n$/);
    assert.match(proxyError, /^proxy error upstream_unavailable\r?\n$/);
    const lines = access.trim().split('\n');
    assert.ok(lines.every((line) => /^proxy access (GET|POST|HEAD|PUT|OPTIONS|other) (webhook|rejected) (200|204|400|401|404|405|408|413|414|415|431|500|502)$/.test(line)),
      'access logs use only fixed request categories and numeric status');
    for (const line of ['proxy access GET webhook 200', 'proxy access GET webhook 401',
      'proxy access GET webhook 400', 'proxy access GET webhook 500', 'proxy access GET webhook 502',
      'proxy access POST webhook 204', 'proxy access other rejected 431']) {
      assert.ok(lines.includes(line), `missing expected sanitized access line: ${line}`);
    }
    assert.equal(lines.filter((line) => line === 'proxy access GET webhook 400').length, 2);
    console.log(`Log evidence: ${lines.length} proxy access lines, 1 application error, 1 proxy error, ` +
      `${responseSurfaces.length / 2} HTTP responses inspected; no sentinels or raw verification query (4 captured streams)`);
    console.log(`Observed proxy access: ${lines.filter((line) => /^proxy access GET webhook (?:200|400|401|500|502)$/.test(line)).join('; ')}`);
    console.log(`Observed errors: ${appError.trim().replace(/[0-9a-f-]{36}/, '<uuid>')}; ${proxyError.trim()}`);
  });
});
