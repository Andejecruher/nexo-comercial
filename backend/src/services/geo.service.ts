import type {
  GeoAddressSuggestion,
  GeoMunicipality,
  GeoRepository,
  GeoSettlement,
  GeoSettlementFilters,
  GeoSettlementSearchResult,
  GeoState,
} from '../repositories/geo.repository';
import { NotFoundError } from '../utils/app-error';
import { neighborhoodMatchKey } from '../utils/neighborhood-match-key';

type SettlementSearch = Omit<GeoSettlementFilters, 'matchKey'> & { search?: string };
type PostalCodeLookup = {
  estado: GeoState;
  municipio: GeoMunicipality;
  asentamientos: GeoSettlement[];
};

export type GeoBarrioOption = {
  nombre: string;
  matchKey: string;
  codigosPostales: Array<{ codigoPostal: string; asentamientoId: string }>;
};

export class GeoService {
  constructor(private readonly geo: GeoRepository) {}

  listStates(): Promise<GeoState[]> {
    return this.geo.listStates();
  }

  listMunicipalities(cEstado: string): Promise<GeoMunicipality[]> {
    return this.geo.listMunicipalities(cEstado);
  }

  async lookupPostalCode(cp: string): Promise<PostalCodeLookup> {
    const rows = await this.geo.findByPostalCode(cp);
    const first = rows[0];
    if (!first) throw new NotFoundError('Postal code not found');

    return {
      estado: first.estado,
      municipio: first.municipio,
      asentamientos: rows.map(
        ({ estado: _estado, municipio: _municipio, ...settlement }) => settlement,
      ),
    };
  }

  async searchSettlements({
    search,
    ...filters
  }: SettlementSearch): Promise<GeoSettlementSearchResult[]> {
    const matchKey = search === undefined ? undefined : neighborhoodMatchKey(search);
    if (matchKey === '') return [];
    return this.geo.searchSettlements({ ...filters, matchKey });
  }

  async listMunicipalityBarrios({
    cEstado,
    municipioId,
  }: {
    cEstado: string;
    municipioId: string;
  }): Promise<GeoBarrioOption[]> {
    const rows = await this.geo.findMunicipalitySettlements(cEstado, municipioId);
    const byMatchKey = new Map<string, GeoBarrioOption>();
    for (const row of rows) {
      let barrio = byMatchKey.get(row.matchKey);
      if (!barrio) {
        barrio = { nombre: row.nombre, matchKey: row.matchKey, codigosPostales: [] };
        byMatchKey.set(row.matchKey, barrio);
      }
      if (!barrio.codigosPostales.some((entry) => entry.codigoPostal === row.codigoPostal)) {
        barrio.codigosPostales.push({ codigoPostal: row.codigoPostal, asentamientoId: row.id });
      }
    }
    return [...byMatchKey.values()];
  }

  async searchSuggestions({
    q,
    limit,
    offset = 0,
  }: {
    q: string;
    limit: number;
    offset?: number;
  }): Promise<GeoAddressSuggestion[]> {
    const byPostalPrefix = /^[0-9]{1,5}$/.test(q);
    const matchKey = neighborhoodMatchKey(q);
    if (matchKey === '' && !byPostalPrefix) return [];

    if (byPostalPrefix || !matchKey.includes(' ')) {
      return this.geo.suggest(q, matchKey, limit, offset);
    }

    const direct = await this.geo.suggest(q, matchKey, limit, offset);
    if (direct.length > 0) return direct;

    // Multi-token query: a single contains() over the whole phrase usually
    // returns nothing because the words span several fields (colonia,
    // municipio, estado). Match rows where EVERY token appears in at least
    // one of those fields, so "San Francisco de Cintalapa Chiapas" finds the
    // "San Francisco" colonies of Cintalapa, Chiapas.
    const tokens = matchKey.split(' ').filter(Boolean);
    const all = await this.geo.suggestAllTokens(tokens, 200);
    return all.slice(offset, offset + limit);
  }
}
