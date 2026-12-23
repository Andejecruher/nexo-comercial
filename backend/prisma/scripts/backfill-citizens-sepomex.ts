import { Prisma, PrismaClient } from '@prisma/client';
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { neighborhoodMatchKey } from '../../src/utils/neighborhood-match-key';

const BATCH_SIZE = 250;
const REPORT_LIMIT = 25;
const USAGE =
  'Uso: pnpm db:backfill-citizens-sepomex\n' +
  'Rellena direcciones SEPOMEX faltantes antes de retirar la tabla neighborhoods.';

interface LegacyNeighborhood {
  id: string;
  name: string;
  matchKey: string;
  postalCode: string | null;
  municipality: string | null;
}

interface Settlement {
  id: string;
  nombre: string;
  codigoPostal: string;
  estado: { nombre: string };
  municipio: { nombre: string };
}

function matchNeighborhood(neighborhood: LegacyNeighborhood, candidates: Settlement[]) {
  const exact = candidates.filter(({ codigoPostal }) => codigoPostal === neighborhood.postalCode);
  if (exact.length === 1) return exact[0];

  const municipality = neighborhoodMatchKey(neighborhood.municipality ?? '');
  if (!municipality) return undefined;
  const inMunicipality = (items: Settlement[]) =>
    items.filter(({ municipio }) => neighborhoodMatchKey(municipio.nombre) === municipality);

  const exactInMunicipality = inMunicipality(exact);
  if (exactInMunicipality.length === 1) return exactInMunicipality[0];

  const secondary = inMunicipality(candidates);
  // No se elige arbitrariamente entre registros ambiguos.
  return secondary.length === 1 ? secondary[0] : undefined;
}

async function backfill(prisma: PrismaClient) {
  const [legacy] = await prisma.$queryRaw<Array<{ exists: boolean }>>`
    SELECT to_regclass('neighborhoods') IS NOT NULL AS "exists"
  `;
  if (!legacy?.exists) {
    throw new Error('El backfill solo se puede ejecutar antes de retirar neighborhoods');
  }

  let cursor: string | undefined;
  let mapped = 0;
  let unmatched = 0;
  let updated = 0;
  const sample: LegacyNeighborhood[] = [];

  for (;;) {
    // La CLI opera sobre el esquema previo aunque el cliente Prisma final ya no
    // exponga las tablas y campos legados.
    const after = cursor ? Prisma.sql`WHERE id > ${cursor}::uuid` : Prisma.empty;
    const neighborhoods = await prisma.$queryRaw<LegacyNeighborhood[]>`
      SELECT id, name, match_key AS "matchKey", postal_code AS "postalCode", municipality
      FROM neighborhoods
      ${after}
      ORDER BY id
      LIMIT ${BATCH_SIZE}
    `;
    if (!neighborhoods.length) break;
    cursor = neighborhoods[neighborhoods.length - 1].id;

    const candidates = await prisma.geoAsentamiento.findMany({
      where: { matchKey: { in: [...new Set(neighborhoods.map(({ matchKey }) => matchKey))] } },
      select: {
        id: true,
        matchKey: true,
        nombre: true,
        codigoPostal: true,
        estado: { select: { nombre: true } },
        municipio: { select: { nombre: true } },
      },
    });
    const byKey = new Map<string, Settlement[]>();
    for (const candidate of candidates) {
      const group = byKey.get(candidate.matchKey);
      if (group) group.push(candidate);
      else byKey.set(candidate.matchKey, [candidate]);
    }

    for (const neighborhood of neighborhoods) {
      const match = matchNeighborhood(neighborhood, byKey.get(neighborhood.matchKey) ?? []);
      if (!match) {
        unmatched++;
        if (sample.length < REPORT_LIMIT) sample.push(neighborhood);
        continue;
      }
      mapped++;
      updated += await prisma.$executeRaw`
        UPDATE citizens
        SET asentamiento_id = ${match.id}::uuid, codigo_postal = ${match.codigoPostal},
            estado = ${match.estado.nombre}, municipio = ${match.municipio.nombre},
            colonia = ${match.nombre}, updated_at = now()
        WHERE neighborhood_id = ${neighborhood.id}::uuid AND asentamiento_id IS NULL
      `;
    }
  }

  console.log(`Barrios mapeados: ${mapped}`);
  console.log(`Barrios sin match: ${unmatched}`);
  for (const { id, name, postalCode, municipality } of sample) {
    console.log(`- ${name} | municipio: ${municipality ?? '—'} | CP: ${postalCode ?? '—'} | ${id}`);
  }
  if (unmatched > sample.length) console.log(`… ${unmatched - sample.length} más`);
  console.log(`Ciudadanos actualizados: ${updated}`);
}

async function main(args: string[]) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(USAGE);
    return;
  }
  if (args.length) throw new Error(USAGE);

  config({ path: resolve(__dirname, '../../.env') });
  const prisma = new PrismaClient();
  try {
    await backfill(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

void main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(
    `No se pudo completar el backfill SEPOMEX: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
