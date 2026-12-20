import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { runWithTenant } from '../../database/tenant-context';
import { UserRepository } from '../../repositories/user.repository';
import type { PrismaService } from '../../services/prisma.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const ROLE_ID = '44444444-4444-4444-8444-444444444444';

function buildRepository() {
  const membershipUpsert = jest.fn(async (_args: unknown) => ({ id: 'membership-1' }));
  const userRoleFindFirst = jest.fn(async (_args: unknown) => ({ roleId: ROLE_ID }));
  const user = {
    id: USER_ID,
    email: 'member@acme.test',
    fullName: 'Member',
    hashedPassword: 'synthetic-hash',
    isActive: true,
    createdAt: new Date('2026-12-17T10:00:00Z'),
    invitations: [],
    userRoles: [],
  };
  const tx = {
    user: {
      create: jest.fn(async () => ({ id: USER_ID })),
      update: jest.fn(async () => undefined),
      findUnique: jest.fn(async () => user),
    },
    userRole: {
      createMany: jest.fn(async () => undefined),
      findFirst: userRoleFindFirst,
    },
    userInvitation: {
      create: jest.fn(async () => ({
        id: 'invitation-1',
        status: 'pending',
        expiresAt: new Date(Date.now() + 60_000),
      })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    tenantMembership: { upsert: membershipUpsert },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  return {
    repository: new UserRepository(prisma as unknown as PrismaService),
    membershipUpsert,
    userRoleFindFirst,
  };
}

describe('UserRepository tenant membership lifecycle', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('creates an invited membership with the assigned role when inviting a new user', async () => {
    const { repository, membershipUpsert } = buildRepository();

    await runWithTenant(TENANT_ID, () =>
      repository.createPendingWithInvitation({
        email: 'member@acme.test',
        hashedPassword: 'synthetic-hash',
        fullName: 'Member',
        roleIds: [ROLE_ID],
        tokenHash: 'synthetic-token-hash',
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );

    expect(membershipUpsert).toHaveBeenCalledWith({
      where: { tenantId_userId: { tenantId: TENANT_ID, userId: USER_ID } },
      // Invitation flows never touch isOwner: ownership is only set at provisioning.
      update: { status: 'invited', roleId: ROLE_ID },
      create: {
        tenantId: TENANT_ID,
        userId: USER_ID,
        status: 'invited',
        isOwner: false,
        roleId: ROLE_ID,
      },
    });
  });

  it('activates the invited membership when the invitation is accepted', async () => {
    const { repository, membershipUpsert } = buildRepository();

    await runWithTenant(TENANT_ID, () =>
      repository.acceptInvitation('invitation-1', USER_ID, 'new-hash'),
    );

    expect(membershipUpsert).toHaveBeenCalledWith({
      where: { tenantId_userId: { tenantId: TENANT_ID, userId: USER_ID } },
      update: { status: 'active' },
      create: {
        tenantId: TENANT_ID,
        userId: USER_ID,
        status: 'active',
        isOwner: false,
        roleId: ROLE_ID,
      },
    });
  });

  it('returns a re-invited existing user to invited status with their role', async () => {
    const { repository, membershipUpsert, userRoleFindFirst } = buildRepository();

    await runWithTenant(TENANT_ID, () =>
      repository.createInvitationForExistingUser({
        userId: USER_ID,
        tokenHash: 'synthetic-token-hash',
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );

    expect(userRoleFindFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, userId: USER_ID },
      select: { roleId: true },
      orderBy: { assignedAt: 'asc' },
    });
    expect(membershipUpsert).toHaveBeenCalledWith({
      where: { tenantId_userId: { tenantId: TENANT_ID, userId: USER_ID } },
      update: { status: 'invited', roleId: ROLE_ID },
      create: {
        tenantId: TENANT_ID,
        userId: USER_ID,
        status: 'invited',
        isOwner: false,
        roleId: ROLE_ID,
      },
    });
  });
});
