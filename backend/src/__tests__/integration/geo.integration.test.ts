import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

import { env } from '../../config/env.config';
import { errorHandler } from '../../middlewares/errorHandler';
import { registerRoutes } from '../../routes';
import type { PrismaService } from '../../services/prisma.service';

const path = '/api/v1/geo';
const cache = 'public, max-age=86400';
const chiapas = { clave: '07', nombre: 'Chiapas' };
const cintalapa = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  cEstado: '07',
  clave: '017',
  nombre: 'Cintalapa de Figueroa',
};
const settlement = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  nombre: 'Cintalapa de Figueroa Centro',
  tipoAsentamiento: 'Colonia',
  ciudad: 'Cintalapa de Figueroa',
  zona: 'Urbano',
  codigoPostal: '30400',
};
const searchResult = { ...settlement, cEstado: '07', municipioId: cintalapa.id };

type Query = (args: unknown) => Promise<unknown>;
const prisma = {
  geoEstado: { findMany: jest.fn<Query>() },
  geoMunicipio: { findMany: jest.fn<Query>() },
  geoAsentamiento: { findMany: jest.fn<Query>() },
  rateLimitCounter: { upsert: jest.fn<Query>() },
};
const app = express();

describe('Public SEPOMEX Geo API', () => {
  beforeAll(() => {
    const workers = jest.replaceProperty(env, 'WORKERS_ENABLED', false);
    try {
      app.use(express.json());
      registerRoutes(app, { prisma: prisma as unknown as PrismaService });
      app.use(errorHandler);
    } finally {
      workers.restore();
    }
  });

  beforeEach(() => {
    prisma.geoEstado.findMany.mockReset();
    prisma.geoMunicipio.findMany.mockReset();
    prisma.geoAsentamiento.findMany.mockReset();
    prisma.rateLimitCounter.upsert.mockReset();
    prisma.rateLimitCounter.upsert.mockResolvedValue({ count: 1 });
  });

  it('lists states by name without authentication or tenant context', async () => {
    const states = [{ clave: '01', nombre: 'Aguascalientes' }, chiapas];
    prisma.geoEstado.findMany.mockResolvedValue(states);

    await request(app)
      .get(`${path}/estados`)
      .expect(200)
      .expect('Cache-Control', cache)
      .expect(states);
    expect(prisma.geoEstado.findMany).toHaveBeenCalledWith({
      orderBy: { nombre: 'asc' },
      select: { clave: true, nombre: true },
    });
  });

  it('lists only Chiapas municipalities, ordered by name', async () => {
    const municipalities = [
      {
        ...cintalapa,
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        clave: '001',
        nombre: 'Acacoyagua',
      },
      cintalapa,
    ];
    prisma.geoMunicipio.findMany.mockResolvedValue(municipalities);

    await request(app)
      .get(`${path}/estados/07/municipios`)
      .expect(200)
      .expect('Cache-Control', cache)
      .expect(municipalities);
    expect(prisma.geoMunicipio.findMany).toHaveBeenCalledWith({
      where: { cEstado: '07' },
      orderBy: { nombre: 'asc' },
      select: { id: true, cEstado: true, clave: true, nombre: true },
    });
  });

  it('returns Chiapas, Cintalapa and all results for postal code 30400', async () => {
    const other = {
      ...settlement,
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      nombre: 'Las Flores',
    };
    prisma.geoAsentamiento.findMany.mockResolvedValue([
      { ...settlement, estado: chiapas, municipio: cintalapa },
      { ...other, estado: chiapas, municipio: cintalapa },
    ]);

    await request(app)
      .get(`${path}/cp/30400`)
      .expect(200)
      .expect('Cache-Control', cache)
      .expect({ estado: chiapas, municipio: cintalapa, asentamientos: [settlement, other] });
    expect(prisma.geoAsentamiento.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { codigoPostal: '30400' } }),
    );
  });

  it('returns a clean, non-cacheable 404 for an unknown postal code', async () => {
    prisma.geoAsentamiento.findMany.mockResolvedValue([]);
    const res = await request(app).get(`${path}/cp/00000`).expect(404);
    expect(res.body).toEqual({
      success: false,
      error: 'Postal code not found',
      code: 'NOT_FOUND',
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('normalizes search against matchKey and defaults to 20 results', async () => {
    prisma.geoAsentamiento.findMany.mockResolvedValue([searchResult]);

    await request(app)
      .get(`${path}/asentamientos`)
      .query({ search: '  Colonia CINTALÁPA de Figuéroa  ' })
      .expect(200)
      .expect('Cache-Control', cache)
      .expect([searchResult]);
    expect(prisma.geoAsentamiento.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { matchKey: { contains: 'cintalapa de figueroa' } },
        take: 20,
      }),
    );
  });

  it('combines reverse-lookup filters with an explicit limit of 50', async () => {
    prisma.geoAsentamiento.findMany.mockResolvedValue([searchResult]);

    await request(app)
      .get(`${path}/asentamientos`)
      .query({ cp: '30400', cEstado: '07', municipioId: cintalapa.id, limit: 50 })
      .expect(200)
      .expect('Cache-Control', cache)
      .expect([searchResult]);
    expect(prisma.geoAsentamiento.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { codigoPostal: '30400', cEstado: '07', municipioId: cintalapa.id },
        take: 50,
      }),
    );
  });

  it.each([
    ['/estados/7/municipios', 'cEstado'],
    ['/cp/3040x', 'cp'],
    ['/asentamientos?search[]=Centro', 'search'],
    ['/asentamientos?cp=3040', 'cp'],
    ['/asentamientos?cEstado=07a', 'cEstado'],
    ['/asentamientos?municipioId=no-uuid', 'municipioId'],
    ['/asentamientos?limit=51', 'limit'],
    ['/asentamientos?limit=0', 'limit'],
    ['/asentamientos?limit=1.5', 'limit'],
    ['/asentamientos?limit=1&limit=2', 'limit'],
  ])('rejects invalid input at %s before querying the catalog', async (suffix, field) => {
    const res = await request(app).get(`${path}${suffix}`).expect(400);
    expect(res.body).toEqual({
      success: false,
      error: 'Validation failed',
      code: 'VALIDATION_ERROR',
      issues: [{ path: field, message: expect.any(String) }],
    });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(prisma.geoEstado.findMany).not.toHaveBeenCalled();
    expect(prisma.geoMunicipio.findMany).not.toHaveBeenCalled();
    expect(prisma.geoAsentamiento.findMany).not.toHaveBeenCalled();
  });

  it('uses a separate per-IP rate-limit bucket and does not cache 429s', async () => {
    prisma.rateLimitCounter.upsert.mockResolvedValue({ count: 61 });
    const res = await request(app)
      .get(`${path}/asentamientos`)
      .set('X-Forwarded-For', '192.0.2.10')
      .expect(429);
    expect(res.body).toEqual({ error: expect.any(String), code: 'RATE_LIMITED' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(prisma.rateLimitCounter.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          scope_bucketKey_windowStart: {
            scope: 'public_geo',
            bucketKey: '192.0.2.10',
            windowStart: expect.any(Date),
          },
        },
      }),
    );
    expect(prisma.geoAsentamiento.findMany).not.toHaveBeenCalled();
  });

  it('does not expose a write endpoint', async () => {
    await request(app).post(`${path}/estados`).send(chiapas).expect(404);
    expect(prisma.geoEstado.findMany).not.toHaveBeenCalled();
  });
});
