// Run from a local checkout with cached images. No host service or fixture DB is reused.
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { promisify } = require('node:util');
const path = require('node:path');
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');

const image = {
  pg: 'postgres:16-alpine',
  broker: 'gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators',
  app: 'nexo-comercial-dev-api:latest',
};
const dockerArgs = ['--host', 'unix:///var/run/docker.sock'];
const dockerEnv = { PATH: process.env.PATH, DOCKER_CONFIG: '/dev/null' };
const docker = (...args) => execFileSync('docker', [...dockerArgs, ...args], {
  encoding: 'utf8', timeout: 10_000, env: dockerEnv, stdio: ['ignore', 'pipe', 'pipe'],
}).trim();
const dockerForeground = async (...args) => (await promisify(execFile)('docker', [...dockerArgs, ...args], {
  encoding: 'utf8', timeout: 90_000, env: dockerEnv,
})).stdout.trim();

async function ready(check) {
  for (let i = 0; i < 45; i++) {
    try { return check(); } catch { await delay(500); }
  }
  throw new Error('Local dependency did not become ready');
}

async function main() {
  for (const ref of Object.values(image)) docker('image', 'inspect', '--format', '{{.Id}}', ref);
  const suffix = randomBytes(8).toString('hex');
  const names = Object.fromEntries(Object.keys(image).map((key) => [key, `nexo-inbound-dry-${key}-${suffix}`]));
  const owned = [];
  const label = `nexo.inbound-dry=${suffix}`;
  function flags(key) {
    owned.push(names[key]);
    return ['run', '--rm', '--pull=never', '--label', label, '--name', names[key]];
  }
  const user = `${process.getuid()}:${process.getgid()}`;
  const sinks = ['127.0.0.1', '::1'].map((host) => {
    let hits = 0;
    const server = http.createServer((_req, res) => { hits++; res.end('controlled-host-sink'); });
    return { host, server, get hits() { return hits; }, get port() { return server.address().port; } };
  });
  async function checkSinks(hits) {
    for (const sink of sinks) {
      const body = await new Promise((resolve, reject) => {
        const req = http.get({ host: sink.host, port: sink.port, agent: false, signal: AbortSignal.timeout(1000) }, (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { data += chunk; });
          res.once('error', reject);
          res.once('end', () => resolve(data));
        });
        req.once('error', reject);
      });
      assert.equal(body, 'controlled-host-sink');
      assert.equal(sink.hits, hits, 'only the host controls reached the sink');
    }
  }
  try {
    for (const { server, host } of sinks) {
      server.listen(0, host);
      await once(server, 'listening');
    }
    await checkSinks(1);
    console.log('Host-only HTTP sinks (IPv4/IPv6): reachable before isolated probes');

    const pg = docker(...flags('pg'), '-d', '--network', 'none', '--tmpfs', '/var/lib/postgresql/data',
      '-e', 'POSTGRES_USER=fixture', '-e', 'POSTGRES_PASSWORD=fixture_only', '-e', 'POSTGRES_DB=nexo_inbound_dry', image.pg,
    '-c', 'listen_addresses=127.0.0.1', '-c', `cluster_name=${names.pg}`);
    assert.equal(docker('inspect', '-f', '{{.HostConfig.NetworkMode}}', pg), 'none');
    assert.equal(docker('port', pg), '');
    const database = 'postgresql://fixture:fixture_only@127.0.0.1:5432/nexo_inbound_dry';
    const identity = await ready(() => docker('exec', pg, 'psql', database, '-XAt', '-v', 'ON_ERROR_STOP=1',
      '-c', "SELECT current_setting('cluster_name'),current_database(),current_user,current_setting('server_version_num')::int/10000,inet_server_addr()"));
    assert.equal(identity, `${names.pg}|nexo_inbound_dry|fixture|16|127.0.0.1`);
    console.log('PostgreSQL TCP identity: fixture database/principal, v16, 127.0.0.1');

    const network = `container:${pg}`;
    const broker = docker(...flags('broker'), '-d', '--network', network, '--entrypoint', '/usr/bin/env', image.broker,
      '-i', 'PATH=/google-cloud-sdk/bin:/usr/local/bin:/usr/bin:/bin', 'HOME=/tmp', 'CLOUDSDK_CONFIG=/tmp/gcloud',
      'CLOUDSDK_CORE_DISABLE_USAGE_REPORTING=true', 'CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK=true',
      '/bin/sh', '-ec', 'mkdir -m 700 /tmp/pubsub; exec gcloud beta emulators pubsub start --host-port=127.0.0.1:8680 --data-dir=/tmp/pubsub');
    const namespace = docker('exec', pg, 'readlink', '/proc/self/ns/net');
    assert.match(namespace, /^net:\[\d+\]$/);
    await ready(() => assert.equal(docker('exec', broker, 'readlink', '/proc/self/ns/net'), namespace));
    assert.equal(docker('inspect', '-f', '{{.HostConfig.NetworkMode}}', broker), network);
    console.log('Docker: PostgreSQL network=none, no published ports; emulator joins its namespace');

    const workspace = '/workspace/backend';
    const backend = path.resolve(__dirname, '../..');
    const mount = (src, dst) => ['--mount', `type=bind,src=${src},dst=${dst},readonly`];
    let failure;
    try {
      console.log(await dockerForeground(...flags('app'),
        '--network', network, '--user', user, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        ...mount(path.join(backend, 'src'), `${workspace}/src`), ...mount(path.join(backend, 'tsconfig.json'), `${workspace}/tsconfig.json`),
        ...mount(__dirname, `${workspace}/inbound-dry`), '-w', workspace, '--entrypoint', '/usr/bin/env', image.app,
        '-i', 'PATH=/usr/local/bin:/usr/bin:/bin', 'HOME=/tmp', 'NODE_ENV=test', `DRY_DB=${database}?connection_limit=1`,
        `DRY_CLUSTER=${names.pg}`, `DRY_NAMESPACE=${namespace}`, `DRY_SINK_V4=${sinks[0].port}`, `DRY_SINK_V6=${sinks[1].port}`,
        'PUBSUB_EMULATOR_HOST=127.0.0.1:8680', 'node', '--test', '--test-reporter=tap', 'inbound-dry/acceptance.test.cjs'));
    } catch (error) {
      if (error.stdout) process.stdout.write(error.stdout);
      // Docker exit 125 means the test process never started (and no sentinels were generated).
      console.error(`Acceptance container exit: ${error.code ?? error.signal ?? 'unavailable'}`);
      if (error.code === 125) process.stderr.write(error.stderr);
      failure = error;
    }
    await checkSinks(2);
    console.log('Host-only HTTP sinks (IPv4/IPv6): reachable after isolated probes; zero isolated requests arrived');
    if (failure) process.exitCode = typeof failure.code === 'number' ? failure.code : 1;
  } finally {
    for (const { server } of sinks) server.close();
    for (const name of owned.reverse()) {
      // Stop only a container matching both this run's name and label. --rm discards its state.
      const findOwned = () => docker('container', 'ls', '-a', '--no-trunc', '--filter', `name=^/${name}$`,
        '--filter', `label=${label}`, '--format', '{{.ID}}');
      try {
        const id = findOwned();
        if (id) docker('stop', '-t', '2', id);
      } catch {
        try { if (!findOwned()) continue; } catch { /* cannot confirm cleanup */ }
        console.error(`Could not confirm disposable container stopped: ${name}`);
        process.exitCode ||= 1;
      }
    }
  }
}

main().catch((error) => {
  console.error(`Local dry runner failed: ${error.syscall ? error.code : (error.code === 'ERR_ASSERTION' ? 'fixture assertion' : error.status ?? error.message.split('\n')[0])}`);
  process.exitCode = 1;
});
