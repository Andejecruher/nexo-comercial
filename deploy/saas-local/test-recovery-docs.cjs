'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve } = require('node:path');
const test = require('node:test');

const root = resolve(__dirname, '../..');
const doc = readFileSync(resolve(root, 'docs/saas-local.md'), 'utf8');
const examples = [...doc.matchAll(/```sh\n([\s\S]*?)\n```/g)].map(([, text]) => text);

function sandbox(t) {
  const home = mkdtempSync(resolve(tmpdir(), 'nexo-recovery-'));
  t.after(() => rmSync(home, { recursive: true }));
  return home;
}

function run(example, home, stub, env = {}) {
  assert.ok(example, 'missing documented shell example');
  const result = spawnSync('bash', ['-c', `${stub}\n${example}`], {
    env: { HOME: home, PATH: process.env.PATH, ...env }, encoding: 'utf8',
  });
  assert.ifError(result.error);
  return result;
}

test('documented admin commands authenticate with the password injected into postgres', () => {
  const compose = readFileSync(resolve(root, 'docker-compose.saas-local.yml'), 'utf8');
  assert.match(compose, /^      POSTGRES_PASSWORD: \$\{NEXO_LOCAL_ADMIN_PASSWORD:/m);
  const invocations = doc.split('\n').filter((line) => /PGPASSWORD=.*\b(pg_dump|pg_restore|psql)\b/.test(line));
  const admin = invocations.filter((line) => !line.includes('NEXO_LOCAL_MIGRATOR_PASSWORD'));
  assert.equal(admin.length, 5);
  for (const line of admin) assert.match(line, /PGPASSWORD="\$POSTGRES_PASSWORD"/);
});

test('documented backup fails without leaving a dump when pg_dump fails', (t) => {
  const home = sandbox(t);
  const probe = run(examples.find((example) => example.includes('pg_dump')), home,
    'c() { printf "partial\n"; printf "dump failed\n" >&2; return 71; }');
  assert.equal(probe.status, 71);
  assert.equal(probe.stdout, '');
  assert.equal(probe.stderr, 'dump failed\n');
  assert.deepEqual(readdirSync(resolve(home, '.config/nexo-comercial/saas-local/backups')), []);
});

test('documented restore never calls pg_restore after database creation fails', (t) => {
  const home = sandbox(t);
  const backup = resolve(home, 'sample.dump');
  writeFileSync(backup, 'sample archive');
  const probe = run(examples.find((example) => example.includes('pg_restore')), home,
    'c() { case "$*" in *pg_restore*) printf "UNEXPECTED restore\n"; return 72;; esac; printf "database exists\n" >&2; return 73; }',
    { BACKUP: backup });
  assert.equal(probe.status, 73);
  assert.equal(probe.stdout, '');
  assert.equal(probe.stderr, 'database exists\n');
  assert.equal(readFileSync(backup, 'utf8'), 'sample archive');
});
