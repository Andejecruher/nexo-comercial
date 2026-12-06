// TCP forwarding keeps Docker's browser port publication separate from the
// internal application network, and preserves HTTP and Socket.IO unchanged.
const net = require('node:net');

for (const [port, service, targetPort] of [
  [3000, 'frontend', 3000],
  [8001, 'api', 8001],
  [8002, 'simulation-broker', 8001],
]) {
  net.createServer((client) => {
    const target = net.createConnection({ host: service, port: targetPort });
    client.on('error', () => target.destroy());
    target.on('error', () => client.destroy());
    client.on('close', () => target.destroy());
    target.on('close', () => client.destroy());
    client.pipe(target).pipe(client);
  }).listen(port, '0.0.0.0');
}
