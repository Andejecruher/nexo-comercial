import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

describe('global SEPOMEX catalog — real PostgreSQL', () => {
  const database = `geo_sepomex_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let prisma: PrismaClient;

  beforeAll(async () => {
    admin = new PrismaClient();
    const url = await migrateIsolatedDatabase(admin, database);
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  }, 60000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (admin) {
      await dropIsolatedDatabase(admin, database);
      await admin.$disconnect();
    }
  });

  it('stores global codes and enforces relationships and official identifiers', async () => {
    const globalTables = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('geo_estados', 'geo_municipios', 'geo_asentamientos')
      GROUP BY table_name
      HAVING NOT bool_or(column_name = 'tenant_id')
      ORDER BY table_name`;
    expect(globalTables.map((row) => row.table_name)).toEqual([
      'geo_asentamientos',
      'geo_estados',
      'geo_municipios',
    ]);

    await prisma.$executeRaw`
      INSERT INTO geo_estados (clave, nombre) VALUES ('07', 'Chiapas'), ('08', 'Chihuahua')`;
    const [municipio] = await prisma.$queryRaw<Array<{ id: string; clave: string }>>`
      INSERT INTO geo_municipios (c_estado, clave, nombre)
      VALUES ('07', '017', 'Cintalapa') RETURNING id, clave`;
    expect(municipio.clave).toBe('017');
    await expect(prisma.$executeRaw`
      INSERT INTO geo_municipios (c_estado, clave, nombre) VALUES ('08', '017', 'Other municipality')
    `).resolves.toBe(1);
    await expect(prisma.$executeRaw`
      INSERT INTO geo_municipios (c_estado, clave, nombre) VALUES ('07', '017', 'Duplicate')
    `).rejects.toMatchObject({ meta: { code: '23505' } });
    await expect(prisma.$executeRaw`
      INSERT INTO geo_municipios (c_estado, clave, nombre) VALUES ('99', '001', 'Unknown state')
    `).rejects.toMatchObject({ meta: { code: '23503' } });

    const insertSettlement = (estado: string, municipioId: string, cp: string, asenta: string) =>
      prisma.$queryRaw<Array<{ id: string; codigo_postal: string; created_at: Date }>>`
        INSERT INTO geo_asentamientos (
          c_estado, municipio_id, codigo_postal, id_asenta_cpcons, nombre, match_key, updated_at
        ) VALUES (${estado}, ${municipioId}::uuid, ${cp}, ${asenta}, 'Test', 'test', CURRENT_TIMESTAMP)
        RETURNING id, codigo_postal, created_at`;

    const [asentamiento] = await insertSettlement('07', municipio.id, '01000', '0001');
    expect(asentamiento).toMatchObject({
      id: expect.any(String),
      codigo_postal: '01000',
      created_at: expect.any(Date),
    });
    await expect(insertSettlement('07', municipio.id, '01000', '0002')).resolves.toHaveLength(1);
    await expect(insertSettlement('07', municipio.id, '01000', '0001')).rejects.toMatchObject({
      meta: { code: '23505' },
    });
    await expect(insertSettlement('99', municipio.id, '01000', '0003')).rejects.toMatchObject({
      meta: { code: '23503' },
    });
    await expect(insertSettlement('07', randomUUID(), '01000', '0003')).rejects.toMatchObject({
      meta: { code: '23503' },
    });
  });

  it('indexes state, postal code, municipality and normalized name', async () => {
    const indexes = await prisma.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename IN ('geo_municipios', 'geo_asentamientos')`;

    expect(indexes.map(({ indexdef }) => indexdef)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('ON public.geo_municipios USING btree (c_estado)'),
        expect.stringContaining('ON public.geo_asentamientos USING btree (codigo_postal)'),
        expect.stringContaining('ON public.geo_asentamientos USING btree (c_estado, municipio_id)'),
        expect.stringContaining('ON public.geo_asentamientos USING gin (match_key gin_trgm_ops)'),
      ]),
    );
  });
});
