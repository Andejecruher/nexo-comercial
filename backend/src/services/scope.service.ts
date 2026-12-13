import type { ScopeContext } from '../types/auth.types';
import type { PrismaService } from './prisma.service';

export type { ScopeContext } from '../types/auth.types';

/**
 * Platform-panel roles that resolve to the administrative scope. Kept in one
 * place so HTTP scope resolution and background revalidation cannot drift.
 */
export const ADMIN_SCOPE_ROLES: readonly string[] = ['SUPER_ADMIN', 'CAPTURISTA'];

export function hasAdminScopeRoles(roleNames: readonly string[]): boolean {
  return roleNames.some((name) => ADMIN_SCOPE_ROLES.includes(name));
}

export class ScopeService {
  constructor(private readonly prisma: PrismaService) {}

  async resolveScope(userId: string): Promise<ScopeContext> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        userRoles: { select: { role: { select: { name: true } } } },
      },
    });

    if (!user) return { kind: 'none' };

    const roleNames = user.userRoles.map((userRole) => userRole.role.name);
    if (hasAdminScopeRoles(roleNames)) {
      return { kind: 'admin' };
    }

    return { kind: 'none' };
  }
}
