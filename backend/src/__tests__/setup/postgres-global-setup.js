/**
 * Creates one disposable, fully migrated PostgreSQL database for the whole
 * `test:postgres` run.
 *
 * Why: most real-PostgreSQL suites connect to `process.env.DATABASE_URL`.
 * Pointing them at the shared development database makes the run depend on
 * whatever migrations that database happens to have applied. The admin
 * connection below is only used to CREATE the throwaway database; every suite
 * then connects to the migrated copy. `postgres-global-teardown.js` drops it.
 *
 * Safety:
 *  - Only a local PostgreSQL host is accepted.
 *  - Production is rejected.
 *  - The database name is generated and validated, never taken from input.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PrismaClient } = require('@prisma/client');

const LOCAL_HOSTS = ['localhost', '127.0.0.1', 'postgres'];
const URL_FILE_ENV = 'NEXO_POSTGRES_URL_FILE';

function adminUrl() {
  return (
    process.env.DATABASE_URL ?? 'postgresql://nexo:secret@localhost:5432/nexocomercial'
  );
}

module.exports = async () => {
  if (process.env.NEXO_POSTGRES_DISPOSABLE === '0') return;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to create a disposable test database in production');
  }

  const connection = new URL(adminUrl());
  // In local development DATABASE_URL may use the docker-compose service name
  // (`postgres`). The same server is published on localhost; tests run on the
  // host, so normalize it. Any other non-local host is rejected below.
  if (connection.hostname === 'postgres') connection.hostname = 'localhost';
  if (!LOCAL_HOSTS.includes(connection.hostname)) {
    throw new Error(
      `PostgreSQL integration tests require a local database (got ${connection.hostname})`,
    );
  }

  const database = `nexo_test_${Date.now()}_${process.pid}`;
  if (!/^[a-z][a-z0-9_]+$/.test(database)) throw new Error('Invalid test database name');

  const admin = new PrismaClient({ datasources: { db: { url: connection.toString() } } });
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
  } finally {
    await admin.$disconnect();
  }

  const testUrl = new URL(connection.toString());
  testUrl.pathname = `/${database}`;
  testUrl.searchParams.delete('schema');

  execFileSync(
    process.execPath,
    [
      require.resolve('prisma/build/index.js'),
      'migrate',
      'deploy',
      '--schema',
      path.resolve(__dirname, '../../../prisma/schema.prisma'),
    ],
    { env: { ...process.env, DATABASE_URL: testUrl.toString() }, stdio: 'pipe' },
  );

  const urlFile = path.join(os.tmpdir(), `nexo-jest-postgres-${process.pid}.json`);
  fs.writeFileSync(
    urlFile,
    JSON.stringify({ adminUrl: connection.toString(), testUrl: testUrl.toString(), database }),
  );
  process.env[URL_FILE_ENV] = urlFile;
  process.env.DATABASE_URL = testUrl.toString();
};
