import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { GeoService } from '../services/geo.service';

const stateCode = z.string().regex(/^[0-9]{2}$/);
const postalCode = z.string().regex(/^[0-9]{5}$/);

export const geoStateParams = z.object({ cEstado: stateCode });
export const geoPostalCodeParams = z.object({ cp: postalCode });
export const geoSettlementQuery = z.object({
  search: z.string().optional(),
  cp: postalCode.optional(),
  cEstado: stateCode.optional(),
  municipioId: z.string().uuid().optional(),
  limit: z.preprocess(
    (value) => (typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : value),
    z.number().int().min(1).max(50).default(20),
  ),
});

function respond(res: Response, next: NextFunction, result: Promise<unknown>): void {
  void result
    .then((data) => {
      res.set('Cache-Control', 'public, max-age=86400').json(data);
    })
    .catch(next);
}

export class GeoController {
  constructor(private readonly geo: GeoService) {}

  listStates = (_req: Request, res: Response, next: NextFunction): void => {
    respond(res, next, this.geo.listStates());
  };

  listMunicipalities = (req: Request, res: Response, next: NextFunction): void => {
    respond(res, next, this.geo.listMunicipalities(req.params.cEstado));
  };

  lookupPostalCode = (req: Request, res: Response, next: NextFunction): void => {
    respond(res, next, this.geo.lookupPostalCode(req.params.cp));
  };

  searchSettlements = (req: Request, res: Response, next: NextFunction): void => {
    // The route's validate middleware replaces req.query with this parsed shape.
    const filters = req.query as unknown as z.output<typeof geoSettlementQuery>;
    respond(res, next, this.geo.searchSettlements(filters));
  };
}
