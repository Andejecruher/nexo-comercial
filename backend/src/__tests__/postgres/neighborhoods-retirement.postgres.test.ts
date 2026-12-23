import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

it('retires the neighborhoods table and legacy FK while freezing the text column', async () => {
  const database = `neighborhood_retire_${randomUUID().replaceAll('-', '')}`;
  const admin = new PrismaClient();
  let prisma: PrismaClient | undefined;
  try {
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });

    const [table] = await prisma.$queryRaw<Array<{ exists: boolean }>>`
      SELECT to_regclass('neighborhoods') IS NOT NULL AS "exists"
    `;
    expect(table.exists).toBe(false);

    const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'citizens'
        AND column_name IN ('neighborhood_id', 'neighborhood')
      ORDER BY column_name
    `;
    expect(columns.map((row) => row.column_name)).toEqual(['neighborhood']);

    const migrationSql = readFileSync(
      resolve(
        __dirname,
        '../../../prisma/migrations/00000000000067_retire_legacy_neighborhoods/migration.sql',
      ),
      'utf8',
    );
    expect(migrationSql).toContain('"neighborhood_id" IS NOT NULL AND "asentamiento_id" IS NULL');
  } finally {
    await prisma?.$disconnect();
    await dropIsolatedDatabase(admin, database);
    await admin.$disconnect();
  }
}, 60000);
