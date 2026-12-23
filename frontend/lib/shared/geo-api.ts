import { apiClient } from '@/lib/shared/api-client';

export interface GeoEstado {
  clave: string;
  nombre: string;
}

export interface GeoMunicipio {
  id: string;
  cEstado: string;
  clave: string;
  nombre: string;
}

export interface GeoAsentamiento {
  id: string;
  nombre: string;
  codigoPostal: string;
  tipoAsentamiento: string | null;
  ciudad: string | null;
  zona: string | null;
}

export interface GeoAddressValue {
  asentamientoId: string | null;
  codigoPostal: string;
  estado: string;
  municipio: string;
  colonia: string;
}

interface GeoPostalCode {
  estado: GeoEstado;
  municipio: GeoMunicipio;
  asentamientos: GeoAsentamiento[];
}

interface GeoAsentamientoSearchResult extends GeoAsentamiento {
  cEstado: string;
  municipioId: string;
}

export interface GeoAsentamientoSearchParams {
  search?: string;
  cp?: string;
  cEstado?: string;
  municipioId?: string;
  limit?: number;
}

const publicRequest = { skipAuth: true };

export const geoApi = {
  getEstados: () => apiClient.get<GeoEstado[]>('/geo/estados', publicRequest),

  getMunicipios: (cEstado: string) =>
    apiClient.get<GeoMunicipio[]>(
      `/geo/estados/${encodeURIComponent(cEstado)}/municipios`,
      publicRequest,
    ),

  getByPostalCode: (cp: string) =>
    apiClient.get<GeoPostalCode>(`/geo/cp/${encodeURIComponent(cp)}`, publicRequest),

  searchAsentamientos: (params: GeoAsentamientoSearchParams) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) query.set(key, String(value));
    }
    const suffix = query.size ? `?${query}` : '';
    return apiClient.get<GeoAsentamientoSearchResult[]>(
      `/geo/asentamientos${suffix}`,
      publicRequest,
    );
  },
};
