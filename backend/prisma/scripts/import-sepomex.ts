import { Prisma, PrismaClient } from '@prisma/client';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { readFile, utils } from 'xlsx';
import { neighborhoodMatchKey } from '../../src/utils/neighborhood-match-key';

const BATCH_SIZE = 1_000;
const CHIAPAS = '07';
const CINTALAPA = '017';
const EXPECTED_STATES = 32;
const EXPECTED_CINTALAPA = 864;
const DEFAULT_WORKBOOK = resolve(__dirname, '../data/CPdescarga.xls');
const USAGE = 'Usage: pnpm db:import-sepomex [path/to/CPdescarga.xls]';

type Settlement = Omit<Prisma.GeoAsentamientoCreateManyInput, 'municipioId'> & {
  municipioClave: string;
};

const municipalityKey = (cEstado: string, clave: string) => `${cEstado}:${clave}`;

function readCatalog(path: string) {
  const workbook = readFile(path, { dense: true, cellText: false, cellHTML: false });
  const states = new Map<string, Prisma.GeoEstadoCreateManyInput>();
  const municipalities = new Map<string, Prisma.GeoMunicipioCreateManyInput>();
  const settlements: Settlement[] = [];
  let cintalapa = 0;

  for (const sheetName of workbook.SheetNames) {
    if (sheetName === 'Nota') continue;

    const rows = utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[sheetName], {
      raw: true,
    });
    for (const [index, row] of rows.entries()) {
      const required = (key: string) => {
        const value = row[key];
        if ((typeof value !== 'string' && typeof value !== 'number') || !String(value).trim()) {
          throw new Error(`${sheetName}, data row ${index + 1}: missing ${key}`);
        }
        return String(value);
      };
      const code = (key: string, length: number) => {
        const value = required(key);
        if (!/^\d+$/.test(value) || value.length > length) {
          throw new Error(`${sheetName}, data row ${index + 1}: invalid ${key}`);
        }
        return value.padStart(length, '0');
      };
      const optional = (key: string) => {
        const value = row[key];
        return typeof value === 'string' ? value.trim() || undefined : undefined;
      };

      const cEstado = code('c_estado', 2);
      const clave = code('c_mnpio', 3);
      const key = municipalityKey(cEstado, clave);
      const estado = required('d_estado').trim();
      const municipio = required('D_mnpio').trim();
      if (!states.has(cEstado)) states.set(cEstado, { clave: cEstado, nombre: estado });
      if (!municipalities.has(key)) municipalities.set(key, { cEstado, clave, nombre: municipio });
      const nombre = required('d_asenta').trim();
      settlements.push({
        cEstado,
        municipioClave: clave,
        codigoPostal: code('d_codigo', 5),
        idAsentaCpcons: required('id_asenta_cpcons'),
        nombre,
        matchKey: neighborhoodMatchKey(nombre),
        tipoAsentamiento: optional('d_tipo_asenta'),
        ciudad: optional('d_ciudad'),
        zona: optional('d_zona'),
      });
      if (cEstado === CHIAPAS && clave === CINTALAPA) cintalapa++;
    }
  }

  if (states.size !== EXPECTED_STATES || cintalapa !== EXPECTED_CINTALAPA) {
    throw new Error(
      `Unexpected workbook counts: states ${states.size}/${EXPECTED_STATES}, ` +
        `Cintalapa ${cintalapa}/${EXPECTED_CINTALAPA}`,
    );
  }
  return { states: [...states.values()], municipalities: [...municipalities.values()], settlements };
}

function* batches<T>(rows: T[]) {
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    yield rows.slice(start, start + BATCH_SIZE);
  }
}

async function importCatalog(prisma: PrismaClient, catalog: ReturnType<typeof readCatalog>) {
  await prisma.geoEstado.createMany({ data: catalog.states, skipDuplicates: true });
  for (const data of batches(catalog.municipalities)) {
    await prisma.geoMunicipio.createMany({ data, skipDuplicates: true });
  }

  const storedMunicipalities = await prisma.geoMunicipio.findMany({
    select: { cEstado: true, clave: true, id: true },
  });
  const ids = new Map(
    storedMunicipalities.map((row) => [municipalityKey(row.cEstado, row.clave), row.id]),
  );
  for (const block of batches(catalog.settlements)) {
    const data = block.map(({ municipioClave, ...row }) => {
      const key = municipalityKey(row.cEstado, municipioClave);
      const municipioId = ids.get(key);
      if (!municipioId) throw new Error(`Missing municipality in the database: ${key}`);
      return { ...row, municipioId };
    });
    await prisma.geoAsentamiento.createMany({ data, skipDuplicates: true });
  }

  const [states, municipalities, settlements, chiapas, cintalapa] = await Promise.all([
    prisma.geoEstado.count(),
    prisma.geoMunicipio.count(),
    prisma.geoAsentamiento.count(),
    prisma.geoAsentamiento.count({ where: { cEstado: CHIAPAS } }),
    prisma.geoAsentamiento.count({
      where: { cEstado: CHIAPAS, municipio: { cEstado: CHIAPAS, clave: CINTALAPA } },
    }),
  ]);
  console.log(`geo_estados: ${states}`);
  console.log(`geo_municipios: ${municipalities}`);
  console.log(`geo_asentamientos: ${settlements}`);
  console.log(`Chiapas (${CHIAPAS}): ${chiapas}`);
  console.log(`Cintalapa (${CHIAPAS}:${CINTALAPA}): ${cintalapa}`);
  if (states !== EXPECTED_STATES || cintalapa !== EXPECTED_CINTALAPA) {
    throw new Error(
      `Expected ${EXPECTED_STATES} states and ${EXPECTED_CINTALAPA} settlements in Cintalapa`,
    );
  }
}

async function main(args: string[]) {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(`${USAGE}\nDefault workbook: prisma/data/CPdescarga.xls`);
    return;
  }
  if (args.length > 1 || args[0]?.startsWith('-')) throw new Error(USAGE);

  config({ path: resolve(__dirname, '../../.env') });
  const catalog = readCatalog(args[0] ? resolve(args[0]) : DEFAULT_WORKBOOK);
  const prisma = new PrismaClient();
  try {
    await importCatalog(prisma, catalog);
  } finally {
    await prisma.$disconnect();
  }
}

void main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(`SEPOMEX import failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
