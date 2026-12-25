import { Router } from 'express';
import {
  GeoController,
  geoMunicipalityBarriosParams,
  geoPostalCodeParams,
  geoSettlementQuery,
  geoStateParams,
  geoSuggestionQuery,
} from '../controllers/geo.controller';
import { createIpWindowRateLimitMiddleware } from '../middlewares/public-ip-rate-limit.middleware';
import { validate } from '../middlewares/validation';
import type { GeoService } from '../services/geo.service';
import type { PostgresRateLimiter } from '../services/postgres-rate-limiter.service';

export function createGeoRouter(geoService: GeoService, rateLimiter: PostgresRateLimiter): Router {
  const router = Router();
  const controller = new GeoController(geoService);
  const rateLimit = createIpWindowRateLimitMiddleware(rateLimiter, {
    scope: 'public_geo',
    windowSeconds: 60,
    max: 60,
  });

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/estados', rateLimit, controller.listStates);
  router.get(
    '/estados/:cEstado/municipios',
    rateLimit,
    validate({ params: geoStateParams }),
    controller.listMunicipalities,
  );
  router.get(
    '/estados/:cEstado/municipios/:municipioId/asentamientos',
    rateLimit,
    validate({ params: geoMunicipalityBarriosParams }),
    controller.listMunicipalityBarrios,
  );
  router.get(
    '/cp/:cp',
    rateLimit,
    validate({ params: geoPostalCodeParams }),
    controller.lookupPostalCode,
  );
  router.get(
    '/asentamientos',
    rateLimit,
    validate({ query: geoSettlementQuery }),
    controller.searchSettlements,
  );
  router.get(
    '/suggestions',
    rateLimit,
    validate({ query: geoSuggestionQuery }),
    controller.suggest,
  );

  return router;
}
