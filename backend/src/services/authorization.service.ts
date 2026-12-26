import { requireTenantId } from '../database/tenant-context';
import type { PrismaService } from './prisma.service';

export const TICKET_READ_PERMISSIONS = ['conversaciones.view', 'tickets.view'] as const;
const TICKET_TRACE_PERMISSION = 'ai_traces.view';

export type AuthenticatedUserProfile = {
  id: string;
  email: string;
  fullName: string | null;
  isActive: boolean;
  roles: Array<{ id: string; name: string; slug: string }>;
  permissions: string[];
  permissionsByModule: Record<string, string[]>;
};

export class AuthorizationService {
  constructor(private readonly prisma: PrismaService) {}

  async getAuthenticatedUserProfile(userId: string): Promise<AuthenticatedUserProfile | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        isActive: true,
        userRoles: {
          select: {
            role: {
              select: {
                id: true,
                name: true,
                slug: true,
                rolePermissions: {
                  where: { permission: { isActive: true } },
                  select: { permission: { select: { slug: true, module: true } } },
                },
              },
            },
          },
        },
      },
    });

    if (!user || !user.isActive) return null;

    const roles = user.userRoles.map(({ role }) => ({
      id: role.id,
      name: role.name,
      slug: role.slug,
    }));
    const permissionEntries = user.userRoles.flatMap(({ role }) =>
      role.rolePermissions.map(({ permission }) => permission),
    );
    const permissions = Array.from(
      new Set(permissionEntries.map((permission) => permission.slug)),
    ).sort();
    const permissionsByModule: Record<string, string[]> = {};

    for (const permission of permissions) {
      const [module, action] = permission.split('.');
      if (!module || !action) continue;
      permissionsByModule[module] = permissionsByModule[module] ?? [];
      if (!permissionsByModule[module].includes(action)) permissionsByModule[module].push(action);
    }

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      isActive: user.isActive,
      roles,
      permissions,
      permissionsByModule,
    };
  }

  async getUserPermissionSlugs(userId: string): Promise<string[]> {
    const profile = await this.getAuthenticatedUserProfile(userId);
    return profile?.permissions ?? [];
  }

  async canViewTicketAiTraces(userId: string): Promise<boolean> {
    const tenantId = requireTenantId();
    const roles = await this.prisma.userRole.findMany({
      where: { userId, tenantId, user: { isActive: true } },
      select: {
        role: {
          select: {
            rolePermissions: {
              where: {
                permission: {
                  isActive: true,
                  slug: { in: [...TICKET_READ_PERMISSIONS, TICKET_TRACE_PERMISSION] },
                },
              },
              select: { permission: { select: { slug: true } } },
            },
          },
        },
      },
    });
    const permissions = new Set(
      roles.flatMap(({ role }) => role.rolePermissions.map(({ permission }) => permission.slug)),
    );
    return (
      permissions.has(TICKET_TRACE_PERMISSION) &&
      TICKET_READ_PERMISSIONS.some((permission) => permissions.has(permission))
    );
  }
}
