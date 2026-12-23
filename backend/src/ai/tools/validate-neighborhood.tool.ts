import { z } from 'zod';
import type { GeoRepository } from '../../repositories/geo.repository';
import { neighborhoodMatchKey } from '../../utils/neighborhood-match-key';

const validateNeighborhoodSchema = z.object({
  query: z.string().trim().min(2).max(120),
  codigoPostal: z
    .string()
    .regex(/^[0-9]{5}$/)
    .optional(),
});

export class ValidateNeighborhoodTool {
  readonly key = 'validateNeighborhood';

  constructor(private readonly geo?: Pick<GeoRepository, 'findExactSettlements'>) {}

  async execute(input: unknown): Promise<unknown> {
    const parsed = validateNeighborhoodSchema.safeParse(input);
    if (!parsed.success) {
      return { error: 'INVALID_INPUT', details: parsed.error.issues };
    }

    const { query, codigoPostal } = parsed.data;
    const postalQuery = /^[0-9]{5}$/.test(query);
    const settlements = await this.geo?.findExactSettlements(
      postalQuery ? { cp: query } : { matchKey: neighborhoodMatchKey(query), cp: codigoPostal },
    );

    if (settlements?.length === 1) {
      const [settlement] = settlements;
      return {
        valid: true,
        asentamientoId: settlement.id,
        colonia: settlement.nombre,
        codigoPostal: settlement.codigoPostal,
        estado: settlement.estado.nombre,
        municipio: settlement.municipio.nombre,
        suggestions: [],
      };
    }

    return {
      valid: false,
      asentamientoId: null,
      suggestions: (settlements ?? []).map((item) => ({
        asentamientoId: item.id,
        colonia: item.nombre,
        codigoPostal: item.codigoPostal,
        estado: item.estado.nombre,
        municipio: item.municipio.nombre,
      })),
    };
  }
}
