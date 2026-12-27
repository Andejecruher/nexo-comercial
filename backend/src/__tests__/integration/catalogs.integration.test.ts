import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { env } from '../../config/env.config';
import { errorHandler } from '../../middlewares/errorHandler';
import { registerRoutes } from '../../routes';
import { createDepartmentsRouter } from '../../routes/departments.routes';
import { createTagsRouter } from '../../routes/tags.routes';
import { AppError } from '../../utils/app-error';
import { createTestApp } from '../setup/test-app';
import { createTenantResolverStub } from '../setup/tenant-stub';

jest.mock('../../middlewares/auth.middleware', () => ({
  authMiddleware: (
    req: { headers: Record<string, string | undefined>; user?: unknown },
    res: { status: (code: number) => { json: (payload: Record<string, unknown>) => void } },
    next: () => void,
  ) => {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing or invalid Authorization header' });
      return;
    }

    const token = authHeader.slice('Bearer '.length);
    if (!token.startsWith('role:')) {
      res.status(401).json({ error: 'Invalid token' });
      return;
    }

    const roles = token
      .slice('role:'.length)
      .split(',')
      .filter((role) => role.length > 0);

    req.user = {
      id: '550e8400-e29b-41d4-a716-446655440001',
      email: 'admin@vozciudadana.gob',
      fullName: 'Admin Test',
      roles,
    };

    next();
  },
}));

// Los tests de catálogos verifican comportamiento del controlador, no RBAC.
// Sustituyen requirePermissions por un guard que deriva permisos del rol del
// token, reproduciendo los outcomes (200/403) que estos tests ya afirman.
// SUPER_ADMIN es omnipermitido; COORDINADOR tiene lectura de catálogos.
jest.mock('../../middlewares/permission.middleware', () => {
  const { hasAllPermissions, hasAnyPermission } = require('../../utils/authorization.util');
  const { ForbiddenError, UnauthorizedError } = require('../../utils/app-error');
  const ROLE_PERMS: Record<string, string[]> = {
    SUPER_ADMIN: ['*'],
    COORDINADOR: ['departamentos.view', 'etiquetas.view'],
  };
  const allowed = (userPerms: string[], required: string[], mode: 'all' | 'any'): boolean => {
    if (userPerms.includes('*')) return true;
    return mode === 'any'
      ? hasAnyPermission(userPerms, required)
      : hasAllPermissions(userPerms, required);
  };
  const guard =
    (permissions: string | string[], mode: 'all' | 'any') =>
    (req: { user?: { roles?: string[] } }, _res: unknown, next: (err?: unknown) => void): void => {
      if (!req.user) {
        next(new UnauthorizedError('Authentication required'));
        return;
      }
      const roles = req.user.roles ?? [];
      const userPerms = Array.from(new Set(roles.flatMap((r) => ROLE_PERMS[r] ?? [])));
      const required = Array.isArray(permissions) ? permissions : [permissions];
      if (!allowed(userPerms, required, mode)) {
        next(new ForbiddenError(`Access denied. Required permissions: ${required.join(', ')}`));
        return;
      }
      next();
    };
  return {
    requirePermissions: (
      _prisma: unknown,
      permissions: string | string[],
      mode: 'all' | 'any' = 'all',
    ) => guard(permissions, mode),
    requireAnyPermission: (_prisma: unknown, permissions: string[]) => guard(permissions, 'any'),
    requirePlatformAdmin: () => (_req: unknown, _res: unknown, next: (err?: unknown) => void) => next(),
  };
});

type AsyncFn<TArgs extends unknown[], TResult> = (...args: TArgs) => Promise<TResult>;

const tagsService = {
  list: jest.fn<
    AsyncFn<
      [
        {
          cursor: string | undefined;
          limit: number;
          filters: { search?: string; color?: string };
        },
      ],
      {
        items: Array<Record<string, unknown>>;
        meta: { nextCursor: string | undefined; hasNextPage: boolean; count: number };
      }
    >
  >(),
  create: jest.fn<AsyncFn<[Record<string, unknown>], Record<string, unknown>>>(),
  update: jest.fn<AsyncFn<[string, Record<string, unknown>], Record<string, unknown>>>(),
  deleteTag: jest.fn<AsyncFn<[string], Record<string, unknown>>>(),
};

const departmentsService = {
  list: jest.fn<
    AsyncFn<
      [
        {
          cursor: string | undefined;
          limit: number;
          filters: { search?: string; isActive?: boolean };
        },
      ],
      {
        items: Array<Record<string, unknown>>;
        meta: { nextCursor: string | undefined; hasNextPage: boolean; count: number };
      }
    >
  >(),
  create: jest.fn<AsyncFn<[Record<string, unknown>], Record<string, unknown>>>(),
  update: jest.fn<AsyncFn<[string, Record<string, unknown>], Record<string, unknown>>>(),
  deactivate: jest.fn<AsyncFn<[string], Record<string, unknown>>>(),
};

const auditService = {
  logFromRequest: jest
    .fn<AsyncFn<[unknown, Record<string, unknown>], void>>()
    .mockResolvedValue(undefined),
};

const prismaStub = createTenantResolverStub() as never;

const app = createTestApp((_, router) => {
  router.use(
    '/api/v1/admin',
    createTagsRouter(tagsService as unknown as never, auditService as never, prismaStub),
  );
  router.use(
    '/api/v1/admin',
    createDepartmentsRouter(
      departmentsService as unknown as never,
      auditService as unknown as never,
      prismaStub,
    ),
  );
});

const ITEM_ID = '550e8400-e29b-41d4-a716-446655440002';

describe('Legacy neighborhood catalog boundaries', () => {
  const barrio = { id: ITEM_ID, name: 'Centro' };
  const prisma = {
    ...createTenantResolverStub(),
    neighborhood: {
      findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([barrio]),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    rateLimitCounter: { upsert: jest.fn(async () => ({ count: 1 })) },
  };
  const mountedApp = express();

  beforeAll(() => {
    const workers = jest.replaceProperty(env, 'WORKERS_ENABLED', false);
    try {
      mountedApp.use(express.json());
      registerRoutes(mountedApp, { prisma: prisma as never });
      mountedApp.use(errorHandler);
    } finally {
      workers.restore();
    }
  });

  it.each([
    { method: 'get', path: '' },
    { method: 'post', path: '' },
    { method: 'patch', path: `/${ITEM_ID}` },
    { method: 'delete', path: `/${ITEM_ID}` },
  ] as const)(
    'does not route $method /admin/neighborhoods$path even for SUPER_ADMIN',
    async ({ method, path }) => {
      const adminRequest = request(mountedApp)[method](`/api/v1/admin/neighborhoods${path}`);
      await adminRequest.set('Authorization', 'Bearer role:SUPER_ADMIN').expect(404);
      expect(prisma.neighborhood.findMany).not.toHaveBeenCalled();
      expect(prisma.neighborhood.create).not.toHaveBeenCalled();
      expect(prisma.neighborhood.update).not.toHaveBeenCalled();
      expect(prisma.neighborhood.delete).not.toHaveBeenCalled();
    },
  );

  it('does not route the retired public catalog or create a rate-limit bucket', async () => {
    await request(mountedApp).get('/api/v1/public/barrios').expect(404);
    expect(prisma.rateLimitCounter.upsert).not.toHaveBeenCalled();
    expect(prisma.neighborhood.findMany).not.toHaveBeenCalled();
  });
});

describe('Admin catalogs integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    auditService.logFromRequest.mockResolvedValue(undefined);
  });

  it('PATCH /api/v1/admin/tags/:id actualiza etiqueta con SUPER_ADMIN', async () => {
    tagsService.update.mockResolvedValue({
      id: ITEM_ID,
      name: 'infraestructura',
      description: 'Descripción actualizada',
      color: '#0EA5E9',
      createdAt: new Date().toISOString(),
    });

    const res = await request(app)
      .patch(`/api/v1/admin/tags/${ITEM_ID}`)
      .set('Authorization', 'Bearer role:SUPER_ADMIN')
      .send({ description: 'Descripción actualizada' });

    expect(res.status).toBe(200);
    expect(tagsService.update).toHaveBeenCalledWith(ITEM_ID, {
      description: 'Descripción actualizada',
    });
  });

  it('DELETE /api/v1/admin/tags/:id devuelve 409 si la etiqueta está asignada', async () => {
    tagsService.deleteTag.mockRejectedValue(
      AppError.conflict('No se puede eliminar una etiqueta que está asignada a ciudadanos'),
    );

    const res = await request(app)
      .delete(`/api/v1/admin/tags/${ITEM_ID}`)
      .set('Authorization', 'Bearer role:SUPER_ADMIN');

    expect(res.status).toBe(409);
  });

  it('GET /api/v1/admin/departments parsea filtro isActive y cursor pagination', async () => {
    departmentsService.list.mockResolvedValue({
      items: [
        {
          id: ITEM_ID,
          slug: 'general',
          name: 'General',
          description: 'Canal general',
          isActive: true,
          keywords: ['general'],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
      meta: {
        nextCursor: undefined,
        hasNextPage: false,
        count: 1,
      },
    });

    const res = await request(app)
      .get('/api/v1/admin/departments?isActive=true&search=general&limit=10')
      .set('Authorization', 'Bearer role:COORDINADOR');

    expect(res.status).toBe(200);
    expect(departmentsService.list).toHaveBeenCalledWith({
      cursor: undefined,
      limit: 10,
      filters: {
        isActive: true,
        search: 'general',
      },
    });
  });

  it('DELETE /api/v1/admin/departments/:id realiza soft delete (deactivate)', async () => {
    departmentsService.deactivate.mockResolvedValue({
      id: ITEM_ID,
      slug: 'obras',
      name: 'Obras',
      description: 'Área de obras',
      isActive: false,
      keywords: ['bacheo'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const res = await request(app)
      .delete(`/api/v1/admin/departments/${ITEM_ID}`)
      .set('Authorization', 'Bearer role:SUPER_ADMIN');

    expect(res.status).toBe(200);
    expect(departmentsService.deactivate).toHaveBeenCalledWith(ITEM_ID);
    expect((res.body as { department: { isActive: boolean } }).department.isActive).toBe(false);
  });

  it('PATCH /api/v1/admin/departments/:id devuelve 400 si payload es inválido', async () => {
    const res = await request(app)
      .patch(`/api/v1/admin/departments/${ITEM_ID}`)
      .set('Authorization', 'Bearer role:SUPER_ADMIN')
      .send({ slug: 'slug invalido' });

    expect(res.status).toBe(400);
    expect(departmentsService.update).not.toHaveBeenCalled();
  });
});
