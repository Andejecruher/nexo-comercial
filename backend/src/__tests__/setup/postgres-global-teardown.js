/** Drops the disposable database created by postgres-global-setup.js. */
const fs = require('node:fs');
const { PrismaClient } = require('@prisma/client');

module.exports = async () => {
  const urlFile = process.env.NEXO_POSTGRES_URL_FILE;
  if (!urlFile || !fs.existsSync(urlFile)) return;

  const { adminUrl, database } = JSON.parse(fs.readFileSync(urlFile, 'utf8'));
  if (!/^[a-z][a-z0-9_]+$/.test(database)) throw new Error('Invalid test database name');

  const admin = new PrismaClient({ datasources: { db: { url: adminUrl } } });
  try {
    // Same bounded cleanup as the per-suite helper: never wait forever on a
    // connection left behind by a suite.
    await admin.$queryRawUnsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
    );
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  } finally {
    await admin.$disconnect();
    fs.rmSync(urlFile, { force: true });
  }
};
