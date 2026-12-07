const http = require('node:http');
const net = require('node:net');

function destination(url, apiOnly) {
  const path = (url ?? '').split('?')[0];
  if (/^\/api\/saas(?:\/|$)/.test(path)) return ['simulation-broker', 8001];
  return apiOnly ? undefined : ['frontend', 3000];
}

function listen(port, apiOnly) {
  const server = http.createServer((request, response) => {
    const target = destination(request.url, apiOnly);
    if (!target) {
      response.writeHead(404).end();
      return;
    }
    const upstream = http.request({
      hostname: target[0],
      port: target[1],
      method: request.method,
      path: request.url,
      headers: request.headers,
    }, (received) => {
      response.writeHead(received.statusCode, received.headers);
      received.pipe(response);
    });
    upstream.on('error', () => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  });
  server.on('upgrade', (request, client, head) => {
    const target = destination(request.url, apiOnly);
    if (!target) {
      client.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    const upstream = net.createConnection({ host: target[0], port: target[1] });
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    upstream.once('connect', () => {
      let headers = '';
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        headers += request.rawHeaders[i] + ': ' + request.rawHeaders[i + 1] + '\r\n';
      }
      upstream.write(request.method + ' ' + request.url + ' HTTP/1.1\r\n' + headers + '\r\n');
      if (head.length) upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
  });
  server.listen(port, '0.0.0.0');
}

listen(3000, false);
listen(8000, true);
