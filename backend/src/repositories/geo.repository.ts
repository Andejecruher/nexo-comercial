import type { Prisma, PrismaClient } from '@prisma/client';

const stateSelect = { clave: true, nombre: true } as const;
const municipalitySelect = { id: true, cEstado: true, clave: true, nombre: true } as const;
const settlementSelect = {
  id: true,
  nombre: true,
  tipoAsentamiento: true,
  ciudad: true,
  zona: true,
  codigoPostal: true,
} as const;
const settlementSearchSelect = { ...settlementSelect, cEstado: true, municipioId: true } as const;
const settlementPostalCodeSelect = {
  ...settlementSelect,
  estado: { select: stateSelect },
  municipio: { select: municipalitySelect },
} as const;
const suggestionSelect = {
  ...settlementSearchSelect,
  estado: { select: stateSelect },
  municipio: { select: municipalitySelect },
} as const;
const barrioSettlementSelect = {
  id: true,
  nombre: true,
  matchKey: true,
  codigoPostal: true,
} as const;
const settlementOrderBy = [
  { nombre: 'asc' },
  { id: 'asc' },
] satisfies Prisma.GeoAsentamientoOrderByWithRelationInput[];
const suggestionPostalOrderBy = [
  { codigoPostal: 'asc' },
  ...settlementOrderBy,
] satisfies Prisma.GeoAsentamientoOrderByWithRelationInput[];

export type GeoState = Prisma.GeoEstadoGetPayload<{ select: typeof stateSelect }>;
export type GeoMunicipality = Prisma.GeoMunicipioGetPayload<{ select: typeof municipalitySelect }>;
export type GeoSettlement = Prisma.GeoAsentamientoGetPayload<{ select: typeof settlementSelect }>;
export type GeoSettlementSearchResult = Prisma.GeoAsentamientoGetPayload<{
  select: typeof settlementSearchSelect;
}>;
export type GeoAddressSuggestion = Prisma.GeoAsentamientoGetPayload<{
  select: typeof suggestionSelect;
}>;
type GeoSettlementPostalCodeResult = Prisma.GeoAsentamientoGetPayload<{
  select: typeof settlementPostalCodeSelect;
}>;
export type GeoBarrioSettlement = Prisma.GeoAsentamientoGetPayload<{
  select: typeof barrioSettlementSelect;
}>;

export type GeoSettlementFilters = {
  matchKey?: string;
  cp?: string;
  cEstado?: string;
  municipioId?: string;
  limit: number;
};

export class GeoRepository {
  constructor(
    private readonly prisma: Pick<PrismaClient, 'geoEstado' | 'geoMunicipio' | 'geoAsentamiento'>,
  ) {}

  listStates(): Promise<GeoState[]> {
    return this.prisma.geoEstado.findMany({ orderBy: { nombre: 'asc' }, select: stateSelect });
  }

  listMunicipalities(cEstado: string): Promise<GeoMunicipality[]> {
    return this.prisma.geoMunicipio.findMany({
      where: { cEstado },
      orderBy: { nombre: 'asc' },
      select: municipalitySelect,
    });
  }

  findByPostalCode(codigoPostal: string): Promise<GeoSettlementPostalCodeResult[]> {
    return this.prisma.geoAsentamiento.findMany({
      where: { codigoPostal },
      orderBy: settlementOrderBy,
      select: settlementPostalCodeSelect,
    });
  }

  findExactSettlements({
    matchKey,
    cp,
  }: {
    matchKey?: string;
    cp?: string;
  }): Promise<GeoSettlementPostalCodeResult[]> {
    if (!matchKey && !cp) return Promise.resolve([]);
    return this.prisma.geoAsentamiento.findMany({
      where: { matchKey, codigoPostal: cp },
      orderBy: settlementOrderBy,
      take: 5,
      select: settlementPostalCodeSelect,
    });
  }

  searchSettlements({
    matchKey,
    cp,
    cEstado,
    municipioId,
    limit,
  }: GeoSettlementFilters): Promise<GeoSettlementSearchResult[]> {
    return this.prisma.geoAsentamiento.findMany({
      where: {
        ...(matchKey === undefined ? {} : { matchKey: { contains: matchKey } }),
        ...(cp === undefined ? {} : { codigoPostal: cp }),
        ...(cEstado === undefined ? {} : { cEstado }),
        ...(municipioId === undefined ? {} : { municipioId }),
      },
      orderBy: settlementOrderBy,
      take: limit,
      select: settlementSearchSelect,
    });
  }

  findMunicipalitySettlements(
    cEstado: string,
    municipioId: string,
  ): Promise<GeoBarrioSettlement[]> {
    return this.prisma.geoAsentamiento.findMany({
      where: { cEstado, municipioId },
      orderBy: [{ nombre: 'asc' }, { codigoPostal: 'asc' }, { id: 'asc' }],
      select: barrioSettlementSelect,
    });
  }

  suggest(q: string, matchKey: string, limit: number, skip = 0): Promise<GeoAddressSuggestion[]> {
    const byPostalPrefix = /^[0-9]{1,5}$/.test(q);
    return this.prisma.geoAsentamiento.findMany({
      where: byPostalPrefix
        ? { codigoPostal: { startsWith: q } }
        : {
            OR: [
              { matchKey: { contains: matchKey } },
              { municipio: { nombre: { contains: q, mode: 'insensitive' } } },
              { estado: { nombre: { contains: q, mode: 'insensitive' } } },
            ],
          },
      orderBy: byPostalPrefix ? suggestionPostalOrderBy : settlementOrderBy,
      skip,
      take: limit,
      select: suggestionSelect,
    });
  }

  suggestAllTokens(tokens: string[], limit: number): Promise<GeoAddressSuggestion[]> {
    return this.prisma.geoAsentamiento.findMany({
      where: {
        AND: tokens.map((token) => ({
          OR: [
            { matchKey: { contains: token } },
            { municipio: { nombre: { contains: token, mode: 'insensitive' } } },
            { estado: { nombre: { contains: token, mode: 'insensitive' } } },
          ],
        })),
      },
      orderBy: settlementOrderBy,
      take: limit,
      select: suggestionSelect,
    });
  }
}
