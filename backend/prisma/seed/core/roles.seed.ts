import { PrismaClient } from '@prisma/client';

/**
 * RBAC Role Seed — Nexo Comercial
 *
 * Define los roles del sistema; el slug es su clave estable.
 */
export interface RoleDef {
  readonly name: string;
  readonly slug: string;
  readonly description: string;
}

export const PANEL_ROLES: readonly RoleDef[] = [
  {
    name: 'SUPER_ADMIN',
    slug: 'super-admin',
    description: 'Acceso total al sistema. Gestión de usuarios, roles y configuración.',
  },
  {
    name: 'COORDINADOR',
    slug: 'coordinador',
    description:
      'Coordina operadores y gestiona WhatsApp, eventos y configuración operativa.',
  },
  {
    name: 'CAPTURISTA',
    slug: 'capturista',
    description: 'Captura y gestiona jornadas y eventos.',
  },
  {
    name: 'OPERADOR_CHAT',
    slug: 'operador-chat',
    description: 'Atiende conversaciones de ciudadanos y gestiona WhatsApp.',
  },
  {
    name: 'LIDER',
    slug: 'lider',
    description: 'Consulta jornadas y eventos.',
  },
];

/**
 * Instala los roles del sistema que falten.
 */
export async function seedRoles(prisma: PrismaClient): Promise<void> {
  await prisma.role.createMany({ data: [...PANEL_ROLES], skipDuplicates: true });
}
