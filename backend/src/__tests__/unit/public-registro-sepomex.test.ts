import express from 'express';
import request from 'supertest';
import { env } from '../../config/env.config';
import { PublicRegistroCiudadanoBodySchema } from '../../controllers/public-registro.controller';
import { requireTenantId } from '../../database/tenant-context';
import { errorHandler } from '../../middlewares/errorHandler';
import { createPublicRouter } from '../../routes/public.routes';

const registration = { fullName: 'Ana Martínez', phone: '521234567890', consentGiven: true };
const id = 'bcca922b-0110-48f9-9c09-fe152bbd17d1';

it('requires a SEPOMEX settlement and does not accept a legacy barrio in its place', () => {
  const address = { asentamientoId: id, codigoPostal: '03400', colonia: 'Centro' };
  expect(PublicRegistroCiudadanoBodySchema.parse({ ...registration, ...address })).toMatchObject(
    address,
  );
  expect(
    PublicRegistroCiudadanoBodySchema.safeParse({ ...registration, neighborhoodId: id }).success,
  ).toBe(false);
  expect(PublicRegistroCiudadanoBodySchema.safeParse(registration).success).toBe(false);
});

it('uses only the configured active public tenant and forwards SEPOMEX addresses to citizen creation', async () => {
  const previous = env.ALLOW_DEFAULT_TENANT_FALLBACK;
  const tenantId = '7f331319-cc10-4261-9fc4-9752ad3f25f1';
  const tenant = { findUnique: jest.fn().mockResolvedValue({ id: tenantId, status: 'active' }) };
  const create = jest.fn(async () => ({ tenant: requireTenantId() }));
  const app = express();
  app.use(express.json());
  app.use(
    '/public',
    createPublicRouter(
      { create } as never,
      { increment: async () => 1 } as never,
      {} as never,
      {} as never,
      { tenant } as never,
    ),
  );
  app.use(errorHandler);
  const post = (address: object) =>
    request(app)
      .post('/public/registro-ciudadano')
      .set('X-Tenant-Id', 'untrusted-tenant')
      .send({ ...registration, ...address });
  try {
    env.ALLOW_DEFAULT_TENANT_FALLBACK = false;
    await post({ asentamientoId: id }).expect(403);
    expect(create).not.toHaveBeenCalled();
    expect(tenant.findUnique).not.toHaveBeenCalled();
    env.ALLOW_DEFAULT_TENANT_FALLBACK = true;
    await post({ asentamientoId: id, codigoPostal: '03400', colonia: 'Centro' }).expect(201, {
      citizen: { tenant: tenantId },
    });
    await post({ neighborhoodId: id }).expect(400);
    expect(create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        asentamientoId: id,
        codigoPostal: '03400',
        colonia: 'Centro',
      }),
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(tenant.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { slug: env.DEFAULT_TENANT_SLUG },
      }),
    );
  } finally {
    env.ALLOW_DEFAULT_TENANT_FALLBACK = previous;
  }
});
