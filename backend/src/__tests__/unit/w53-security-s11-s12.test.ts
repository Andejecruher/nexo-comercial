import { describe, expect, it, jest } from '@jest/globals';
import { AuthorizationService } from '../../services/authorization.service';

describe('W5.3 S11/S12 executable security checks', () => {
  it('S11: permission slugs are re-read from the database, so a revoked permission is absent even for an older token', async () => {
    const prisma = {
      user: {
        findUnique: (jest.fn() as any).mockResolvedValue({
          id: 'u1',
          email: 'u1@example.com',
          fullName: 'User',
          isActive: true,
          userRoles: [], // permission revoked in DB
        }) as never,
      },
      platformUserRole: {
        count: (jest.fn() as any).mockResolvedValue(0),
        findMany: (jest.fn() as any).mockResolvedValue([]),
      },
    } as any;
    const service = new AuthorizationService(prisma);
    const slugs = await service.getUserPermissionSlugs('u1');
    expect(slugs).toEqual([]);
    expect(slugs).not.toContain('campanas_whatsapp.create');
  });

  it('S12: an owner with no assigned roles receives no operational permissions', async () => {
    const prisma = {
      user: {
        findUnique: (jest.fn() as any).mockResolvedValue({
          id: 'owner-1',
          email: 'owner@example.com',
          fullName: 'Owner',
          isActive: true,
          userRoles: [],
        }) as any,
      },
      platformUserRole: {
        count: (jest.fn() as any).mockResolvedValue(0),
        findMany: (jest.fn() as any).mockResolvedValue([]),
      },
    } as any;
    const service = new AuthorizationService(prisma);
    const profile = await service.getAuthenticatedUserProfile('owner-1');
    expect(profile?.permissions).toEqual([]);
    expect(profile?.permissions).not.toContain('users.create');
    expect(profile?.permissions).not.toContain('campanas_whatsapp.create');
  });
});
