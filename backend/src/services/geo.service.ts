import type {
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
}
