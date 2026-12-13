import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';

/** Installs the active Prisma baseline in a disposable PostgreSQL database. */
export async function migrateIsolatedDatabase(admin: PrismaClient, database: string): Promise<URL> {
  if (!/^[a-z][a-z0-9_]+$/.test(database)) throw new Error('Invalid test database name');
  const url = new URL(process.env.DATABASE_URL!);
  if (!['localhost', '127.0.0.1', 'postgres'].includes(url.hostname)) {
    throw new Error('PostgreSQL integration tests require a local database');
  }
  await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
  url.pathname = `/${database}`;
  url.searchParams.delete('schema');
  execFileSync(
    process.execPath,
    [
      require.resolve('prisma/build/index.js'),
      'migrate',
      'deploy',
      '--schema',
      resolve(__dirname, '../../../prisma/schema.prisma'),
    ],
    { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
  );
  return url;
}

export async function dropIsolatedDatabase(admin: PrismaClient, database: string): Promise<void> {
  if (!/^[a-z][a-z0-9_]+$/.test(database)) throw new Error('Invalid test database name');
  // A pooled connection that survived $disconnect makes DROP DATABASE wait on
  // a lock until the hook times out. Terminate only this disposable database's
  // backends and force the drop; a bounded retry covers a backend that is still
  // finishing its own exit. This cleans resources, it does not skip assertions.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await admin.$queryRawUnsafe(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE datname = '${database}' AND pid <> pg_backend_pid()`,
      );
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      return;
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}
