import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { runAsSystem } from '../../database/tenant-context';
import { TenantRepository } from '../../repositories/tenant.repository';
import type { PrismaService } from '../../services/prisma.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '33333333-3333-4333-8333-333333333333';

function buildRepository() {
  const membershipCreate = jest.fn(async (_args: unknown) => ({ id: 'membership-1' }));
  const tx = {
    user: {
      create: jest.fn(async () => ({
        id: OWNER_ID,
        email: 'owner@acme.test',
        fullName: 'Ana Pérez',
      })),
    },
    tenant: {
      create: jest.fn(async () => undefined),
      findUnique: jest.fn(async () => ({ id: TENANT_ID, branding: null })),
    },
    tenantBranding: { create: jest.fn(async () => undefined) },
    tenantMembership: { create: membershipCreate },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  return {
    repository: new TenantRepository(prisma as unknown as PrismaService),
    membershipCreate,
  };
}

describe('TenantRepository.createProvisionedTenant', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('creates the owner membership in the same transaction as the tenant', async () => {
    const { repository, membershipCreate } = buildRepository();

    await runAsSystem(
      () =>
        repository.createProvisionedTenant({
          id: TENANT_ID,
          name: 'Acme',
          slug: 'acme',
          contactEmail: 'owner@acme.test',
          timezone: 'America/Mexico_City',
          currency: 'MXN',
          owner: {
            email: 'owner@acme.test',
            fullName: 'Ana Pérez',
            hashedPassword: 'synthetic-hash',
          },
          branding: { primaryColor: '#2563EB', secondaryColor: '#0F172A' },
        }),
      'test:provision-owner-membership',
    );

    expect(membershipCreate).toHaveBeenCalledWith({
      data: {
        tenantId: TENANT_ID,
        userId: OWNER_ID,
        isOwner: true,
        status: 'active',
      },
    });
  });
});
