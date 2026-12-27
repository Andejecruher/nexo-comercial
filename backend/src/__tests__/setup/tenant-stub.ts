import { jest } from '@jest/globals';

/**
 * Tenant de prueba para suites unitarias/integración.
 *
 * Las rutas protegidas montan `createTenantContextMiddleware`, que resuelve el
 * tenant desde la membresía del usuario. Estos stubs cubren exactamente las
 * consultas del resolver sin tocar una base real.
 */
export const TEST_TENANT_ID = '550e8400-e29b-41d4-a716-4466554400aa';

export interface TenantResolverStub {
  tenantMembership: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
  };
  tenant: { findUnique: jest.Mock };
  communicationLine: {
    findUnique: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
  };
  platformUserRole: {
    count: jest.Mock;
    findMany: jest.Mock;
  };
}

export function createTenantResolverStub(tenantId: string = TEST_TENANT_ID): TenantResolverStub {
  return {
    tenantMembership: {
      findMany: jest.fn(async () => [{ tenantId }]),
      findFirst: jest.fn(async () => ({ id: 'test-membership' })),
    },
    tenant: {
      findUnique: jest.fn(async () => ({ id: tenantId, status: 'active' })),
    },
    platformUserRole: {
      count: jest.fn(async () => 0),
      findMany: jest.fn(async () => []),
    },
    communicationLine: {
      findUnique: jest.fn(async () => null),
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
    },
  };
}
