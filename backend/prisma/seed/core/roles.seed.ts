import type { SeedPrisma } from '../shared/utils';

/**
 * RBAC Role Seed — Nexo Comercial (Fase 1 RBAC hibrido)
 */

export interface RoleDef {
  readonly name: string;
  readonly slug: string;
  readonly description: string;
  readonly isSystem?: boolean;
}

/** Rol global exclusivo de la plataforma. tenantId = null. */
export const PLATFORM_ROLES: readonly RoleDef[] = [
  {
    name: 'SUPER_ADMIN',
    slug: 'super-admin',
    description: 'Acceso total a la plataforma. Gestión global de tenants, roles y permisos.',
    isSystem: true,
  },
];

/** Plantilla de roles base creados para cada tenant nuevo. */
export const TENANT_DEFAULT_ROLES: readonly RoleDef[] = [
  {
    name: 'TENANT_ADMIN',
    slug: 'tenant-admin',
    description: 'Administrador del tenant. Gestiona usuarios, roles y configuración del tenant.',
    isSystem: true,
  },
  {
    name: 'COORDINADOR',
    slug: 'coordinador',
    description: 'Coordina operadores y gestiona WhatsApp, eventos y configuración operativa.',
    isSystem: true,
  },
  {
    name: 'CAPTURISTA',
    slug: 'capturista',
    description: 'Captura y gestiona jornadas y eventos.',
    isSystem: true,
  },
  {
    name: 'OPERADOR_CHAT',
    slug: 'operador-chat',
    description: 'Atiende conversaciones de ciudadanos y gestiona WhatsApp.',
    isSystem: true,
  },
  {
    name: 'LIDER',
    slug: 'lider',
    description: 'Consulta jornadas y eventos.',
    isSystem: true,
  },
];

export const PANEL_ROLES = PLATFORM_ROLES;

export async function seedRoles(prisma: SeedPrisma): Promise<void> {
  for (const role of PLATFORM_ROLES) {
    const existing = await prisma.role.findFirst({
      where: { slug: role.slug, tenantId: null },
      select: { id: true },
    });
    if (existing) {
      await prisma.role.update({
        where: { id: existing.id },
        data: { name: role.name, description: role.description, isSystem: role.isSystem ?? false },
      });
    } else {
      await prisma.role.create({
        data: {
          name: role.name,
          slug: role.slug,
          description: role.description,
          isSystem: role.isSystem ?? false,
          tenantId: null,
        },
      });
    }
  }

  console.log(`✅ ${PLATFORM_ROLES.length} platform roles seeded: ${PLATFORM_ROLES.map((r) => r.name).join(', ')}`);
}
