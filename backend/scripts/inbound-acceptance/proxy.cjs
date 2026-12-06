// A local acceptance fixture, not a deployable or general-purpose reverse proxy.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { once } = require('node:events');

const ROUTE = /^\/api\/saas\/webhooks\/whatsapp\/[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;
const MAX_HEADERS = 8 * 1024;
const MAX_TARGET = 4 * 1024;
const MAX_BODY = 256 * 1024;
const MAX_RESPONSE = 32 * 1024;
const BODY_TIMEOUT = 2000;
const UPSTREAM_TIMEOUT = 6000;

function errorBody(code) {
  return Buffer.from(JSON.stringify({ error: code }));
}

function access(method, route, status) {
  const category = ['GET', 'POST', 'HEAD', 'PUT', 'OPTIONS'].includes(method) ? method : 'other';
  console.log(`proxy access ${category} ${route} ${status}`);
}

function handle(req, res, port) {
  const target = req.url;
  const path = target.split('?', 1)[0];
  const route = ROUTE.test(path) ? 'webhook' : 'rejected';
  res.on('finish', () => access(req.method, route, res.statusCode));
  const closed = () => res.writableEnded || res.destroyed;
  const reply = (status, headers, body) => {
    if (closed()) return;
    res.writeHead(status, { ...headers, 'Cache-Control': 'no-store', Connection: 'close' });
    res.end(body);
  };
  const reject = (status, code, headers = {}) =>
    reply(status, { 'Content-Type': 'application/json', ...headers }, errorBody(code));
  req.on('error', () => res.destroy());
  if (Buffer.byteLength(target) > MAX_TARGET) return reject(414, 'uri_too_long');
  if (route !== 'webhook') return reject(404, 'not_found');
  if (req.method !== 'GET' && req.method !== 'POST') return reject(405, 'method_not_allowed', { Allow: 'GET, POST' });

  const contentLength = Number(req.headers['content-length'] ?? 0);
  const chunked = req.headers['transfer-encoding'] !== undefined;
  if (contentLength > MAX_BODY) return reject(413, 'payload_too_large');
  if (req.method === 'GET' && (contentLength !== 0 || chunked)) return reject(400, 'invalid_request');
  const contentType = req.headers['content-type'];
  const encoding = req.headers['content-encoding'];
  const signatures = req.headersDistinct['x-hub-signature-256'] ?? [];
  const hop = (req.headers.connection ?? '').toLowerCase().split(',').map((name) => name.trim());
  if (req.method === 'POST') {
    if (signatures.length > 1 || hop.some((name) => ['content-type', 'x-hub-signature-256'].includes(name))) {
      return reject(400, 'invalid_request');
    }
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType ?? '') ||
        (encoding !== undefined && encoding.toLowerCase() !== 'identity')) {
      return reject(415, 'unsupported_media_type');
    }
  }

  const relay = (body) => {
    if (closed()) return;
    const headers = {};
    if (req.method === 'POST') {
      headers['Content-Type'] = contentType;
      headers['Content-Length'] = body.length;
      if (signatures.length === 1) headers['X-Hub-Signature-256'] = signatures[0];
    }
    // A fixed loopback destination, fixed path for POST, and raw query only for GET challenge.
    const unavailable = () => {
      if (closed()) return;
      console.error('proxy error upstream_unavailable');
      reject(502, 'bad_gateway');
    };
    try {
      const request = http.request({ host: '127.0.0.1', port, method: req.method,
        path: req.method === 'GET' ? target : path, headers, agent: false,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT) }, (answer) => {
        const chunks = [];
        let size = 0;
        answer.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_RESPONSE) {
            request.destroy();
            unavailable();
          } else chunks.push(chunk);
        });
        answer.on('error', unavailable);
        answer.once('end', () => {
          if (closed()) return;
          const type = answer.headers['content-type'];
          const safeHeaders = /^(?:text\/plain|application\/json)(?:; charset=utf-8)?$/i.test(type ?? '')
            ? { 'Content-Type': type } : {};
          reply(answer.statusCode, safeHeaders, Buffer.concat(chunks, size));
        });
      });
      request.on('error', unavailable);
      res.once('close', () => request.destroy());
      request.end(body);
    } catch { unavailable(); }
  };

  const chunks = [];
  let size = 0;
  const timer = setTimeout(() => reject(408, 'request_timeout'), BODY_TIMEOUT);
  const clear = () => clearTimeout(timer);
  res.once('finish', clear);
  res.once('close', clear);
  req.on('data', (chunk) => {
    if (closed()) return;
    size += chunk.length;
    if (size > MAX_BODY) return reject(413, 'payload_too_large');
    chunks.push(chunk);
  });
  req.once('end', () => {
    clear();
    if (!closed()) relay(Buffer.concat(chunks, size));
  });
}

function socketReply(socket, status, reason, code) {
  if (!socket.writable) return socket.destroy();
  const body = errorBody(code);
  access(undefined, 'rejected', status);
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nContent-Type: application/json\r\n` +
    `Content-Length: ${body.length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n${body}`);
}

async function main() {
  if (typeof process.send !== 'function') throw new Error('Run the dry acceptance harness instead');
  const [key, cert, upstream] = process.argv.slice(2);
  const port = Number(upstream);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid fixture upstream');
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert), minVersion: 'TLSv1.2',
    maxHeaderSize: MAX_HEADERS, headersTimeout: BODY_TIMEOUT, requestTimeout: 4000,
    connectionsCheckingInterval: 250, handshakeTimeout: 3000 }, (req, res) => handle(req, res, port));
  server.on('clientError', (error, socket) => {
    if (error.code === 'HPE_HEADER_OVERFLOW') socketReply(socket, 431, 'Request Header Fields Too Large', 'headers_too_large');
    else if (error.code === 'ERR_HTTP_REQUEST_TIMEOUT') socketReply(socket, 408, 'Request Timeout', 'request_timeout');
    else if (error.code !== 'ECONNRESET') socketReply(socket, 400, 'Bad Request', 'invalid_request');
  });
  // Tunnels/upgrades and special Expect handshakes never reach the loopback app.
  for (const event of ['connect', 'upgrade']) {
    server.on(event, (_req, socket) => socketReply(socket, 405, 'Method Not Allowed', 'method_not_allowed'));
  }
  for (const event of ['checkContinue', 'checkExpectation']) {
    server.on(event, (req, res) => {
      res.on('finish', () => access(req.method, 'rejected', 417));
      res.writeHead(417, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(errorBody('expectation_failed'));
    });
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.send({ port: server.address().port });
  await once(process, 'message');
  server.close();
  server.closeAllConnections();
  await once(server, 'close');
  process.disconnect();
}

main().catch(() => {
  console.error('proxy fixture startup or cleanup failed');
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
