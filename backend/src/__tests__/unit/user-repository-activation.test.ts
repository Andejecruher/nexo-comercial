import { describe, expect, it, jest } from '@jest/globals';
import { UserRepository } from '../../repositories/user.repository';
import type { PrismaService } from '../../services/prisma.service';

/**
 * Accepting an owner invitation must also activate the pending membership.
 * Otherwise the owner can log in but the workspace context is denied.
 */
describe('UserRepository.acceptInvitation', () => {
  it('activa membresías pendientes y encola su invalidación', async () => {
    const tx = {
      userInvitation: {
        updateMany: jest.fn(async (..._args: unknown[]) => ({ count: 1 })),
      },
      user: {
        update: jest.fn(async (..._args: unknown[]) => ({})),
        findUnique: jest.fn(async (..._args: unknown[]) => ({ id: 'user-1' })),
      },
      tenantMembership: {
        // A different Owner keeps this test focused on membership activation;
        // the Owner policy reconciliation is covered by the PostgreSQL suites.
        findMany: jest.fn(async (..._args: unknown[]) => [
          { id: 'membership-1', tenantId: 'tenant-1', tenant: { ownerId: 'owner-2' } },
        ]),
        updateMany: jest.fn(async (..._args: unknown[]) => ({ count: 1 })),
      },
      authorizationInvalidationEvent: {
        create: jest.fn(async (..._args: unknown[]) => ({
          id: 'event-1',
          sequence: 1n,
          occurredAt: new Date(),
        })),
      },
    };
    const prisma = {
      $transaction: <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as PrismaService;

    const repository = new UserRepository(prisma);
    await repository.acceptInvitation('invitation-1', 'user-1', 'new-hash');

    expect(tx.tenantMembership.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['membership-1'] } },
      data: { status: 'active', joinedAt: expect.any(Date) },
    });
    expect(tx.authorizationInvalidationEvent.create).toHaveBeenCalledTimes(1);
  });
});
