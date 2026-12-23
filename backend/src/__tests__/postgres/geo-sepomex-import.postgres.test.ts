import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { utils, writeFile } from 'xlsx';
import { dropIsolatedDatabase, migrateIsolatedDatabase } from './baseline-schema';

it('imports an XLS in batches and leaves the catalog unchanged on a second run', async () => {
  const database = `geo_import_${randomUUID().replaceAll('-', '')}`;
  const fixture = mkdtempSync(join(tmpdir(), 'geo-sepomex-'));
  const admin = new PrismaClient();
  let prisma: PrismaClient | undefined;
  try {
    const url = await migrateIsolatedDatabase(admin, database);
    const client = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    prisma = client;
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Ignore this sheet']]), 'Nota');
    const header = [
      'c_estado',
      'D_mnpio',
      'd_estado',
      'c_mnpio',
      'd_codigo',
      'id_asenta_cpcons',
      'd_asenta',
      'd_tipo_asenta',
      'd_ciudad',
      'd_zona',
    ];
    for (let state = 1; state <= 32; state++) {
      const rows = state === 7
        ? Array.from({ length: 1014 }, (_, i) => [
            state, i < 864 ? 'Cintalapa' : 'Other', 'Chiapas', i < 864 ? 17 : 18,
            1000, i + 1, 'Colonia Árbol', 'Colonia', '', 'Urbano',
          ])
        : [[state, 'Municipality', `State ${state}`, 17, 1000, '0001', 'Example']];
      utils.book_append_sheet(workbook, utils.aoa_to_sheet([header, ...rows]), `State ${state}`);
    }
    const path = join(fixture, 'CPdescarga.xls');
    writeFile(workbook, path, { bookType: 'biff8' });

    const run = () =>
      execFileSync(process.execPath, [
        require.resolve('ts-node/dist/bin.js'),
        '--project', 'scripts/tsconfig.json', 'prisma/scripts/import-sepomex.ts', path,
      ], {
        cwd: resolve(__dirname, '../../..'),
        env: { ...process.env, DATABASE_URL: url.toString() },
        encoding: 'utf8',
      });

    const first = run();
    expect(first).toContain('geo_estados: 32');
    expect(first).toContain('geo_municipios: 33');
    expect(first).toContain('geo_asentamientos: 1045');
    expect(first).toContain('Chiapas (07): 1014');
    expect(first).toContain('Cintalapa (07:017): 864');
    const findExample = () => client.geoAsentamiento.findUniqueOrThrow({
      where: { codigoPostal_idAsentaCpcons_cEstado: {
        codigoPostal: '01000', idAsentaCpcons: '1', cEstado: '07',
      } },
      include: { municipio: true },
    });
    const before = await findExample();
    expect(before).toMatchObject({
      nombre: 'Colonia Árbol',
      matchKey: 'arbol',
      ciudad: null,
      tipoAsentamiento: 'Colonia',
      zona: 'Urbano',
      municipio: { clave: '017', nombre: 'Cintalapa', cEstado: '07' },
    });
    expect(await prisma.geoAsentamiento.count({ where: { idAsentaCpcons: '0001' } })).toBe(31);
    expect(run()).toBe(first);
    expect(await findExample()).toEqual(before);
  } finally {
    await prisma?.$disconnect();
    await dropIsolatedDatabase(admin, database);
    await admin.$disconnect();
    rmSync(fixture, { recursive: true, force: true });
  }
}, 60000);
