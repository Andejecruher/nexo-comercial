import { PrismaClient } from '@prisma/client';

/**
 * RBAC Permission Seed — Nexo Comercial
 *
 * Estructura extensible basada en los módulos del sidebar (NAV_ITEMS).
 * Cada módulo declara sus acciones; el `slug` sigue la convención
 * `{modulo}.{accion}` (ej. `tickets.view`, `tickets.create`).
 *
 * El campo `group` solo organiza los módulos para construir la matriz
 * de roles; NO se persiste (el modelo `Permission` solo guarda `module`).
 */

export type PermissionGroup = 'whatsapp' | 'campana' | 'configuracion';
export type PermissionAction =
  | 'view'
  | 'create'
  | 'update'
  | 'delete'
  | 'export'
  | 'manage'
  | 'assign'
  | 'deactivate'
  | 'test';

export interface PermissionDef {
  /** Nombre legible del permiso. */
  readonly name: string;
  /** Clave única `{modulo}.{accion}`. */
  readonly slug: string;
  /** Módulo al que pertenece (coincide con el prefijo del slug). */
  readonly module: string;
  /** Descripción funcional del permiso. */
  readonly description: string;
}

export interface PermissionModule {
  /** Grupo funcional para la matriz de roles. */
  readonly group: PermissionGroup;
  /** Módulo (prefijo del slug). */
  readonly module: string;
  /** Etiqueta legible para generar nombres y descripciones. */
  readonly label: string;
  /** Acciones habilitadas para el módulo. */
  readonly actions: readonly PermissionAction[];
  /** Permisos generados para el módulo. */
  readonly permissions: readonly PermissionDef[];
}

export const TENANT_WORKSPACE_PERMISSION: PermissionDef = {
  name: 'Read tenant workspace context',
  slug: 'tenant.workspace.read',
  module: 'tenant',
  description: 'Read the authenticated member workspace context only.',
};

export const TENANT_CRM_PERMISSIONS: readonly PermissionDef[] = [
  {
    name: 'Read tenant CRM data',
    slug: 'tenant.crm.read',
    module: 'tenant',
    description: 'Read CRM records inside the authorized tenant only.',
  },
  {
    name: 'Write tenant CRM data',
    slug: 'tenant.crm.write',
    module: 'tenant',
    description: 'Create, update and delete CRM records inside the authorized tenant only.',
  },
];

export const TENANT_TICKET_PERMISSIONS: readonly PermissionDef[] = [
  {
    name: 'Read tenant tickets',
    slug: 'tenant.tickets.read',
    module: 'tenant',
    description: 'Read tickets and their messages inside the authorized tenant only.',
  },
  {
    name: 'Manage tenant tickets',
    slug: 'tenant.tickets.manage',
    module: 'tenant',
    description:
      'Create, update the status of and close tickets inside the authorized tenant only.',
  },
];

export const TENANT_MESSAGING_PERMISSIONS: readonly PermissionDef[] = [
  {
    name: 'Read tenant messaging',
    slug: 'tenant.messaging.read',
    module: 'tenant',
    description: 'Read conversations and messages inside the authorized tenant only.',
  },
  {
    name: 'Manage tenant conversations',
    slug: 'tenant.conversations.manage',
    module: 'tenant',
    description:
      'Update conversations, assignments and delivery state inside the authorized tenant only.',
  },
  {
    name: 'Send tenant messaging',
    slug: 'tenant.messaging.send',
    module: 'tenant',
    description:
      'Create outbound messages for an authorized tenant member. Never granted automatically.',
  },
];

export const TENANT_CAMPAIGN_PERMISSIONS: readonly PermissionDef[] = [
  {
    name: 'Read tenant campaigns',
    slug: 'tenant.campaigns.read',
    module: 'tenant',
    description: 'Read campaigns and their private media inside the authorized tenant only.',
  },
  {
    name: 'Manage tenant campaigns',
    slug: 'tenant.campaigns.manage',
    module: 'tenant',
    description:
      'Create campaigns and upload their private media inside the authorized tenant only.',
  },
  {
    name: 'Execute tenant campaigns',
    slug: 'tenant.campaigns.execute',
    module: 'tenant',
    description:
      'Reserved for the future commercial execution of a campaign. It enables no send in Phase 2.6E.',
  },
];

export const TENANT_TEMPLATE_PERMISSIONS: readonly PermissionDef[] = [
  {
    name: 'Read tenant templates',
    slug: 'tenant.templates.read',
    module: 'tenant',
    description: 'Read the template catalogue and template media inside the authorized tenant only.',
  },
  {
    name: 'Manage tenant templates',
    slug: 'tenant.templates.manage',
    module: 'tenant',
    description:
      'Create, edit, delete and upload samples for templates inside the authorized tenant only.',
  },
];

export const TENANT_INVENTORY_PERMISSIONS: readonly PermissionDef[] = [
  {
    name: 'Read tenant inventory',
    slug: 'tenant.inventory.read',
    module: 'tenant',
    description:
      'Read products, warehouses, balances and movements inside the authorized tenant only.',
  },
  {
    name: 'Manage tenant inventory products',
    slug: 'tenant.inventory.products.manage',
    module: 'tenant',
    description:
      'Create, edit and deactivate categories, products and variants inside the authorized tenant only.',
  },
  {
    name: 'Manage tenant inventory warehouses',
    slug: 'tenant.inventory.warehouses.manage',
    module: 'tenant',
    description:
      'Create, edit and deactivate warehouses and locations inside the authorized tenant only.',
  },
  {
    name: 'Register tenant inventory movements',
    slug: 'tenant.inventory.movements.manage',
    module: 'tenant',
    description:
      'Register inputs, outputs, adjustments, transfers and compensating reversals inside the authorized tenant only.',
  },
];

export const TENANT_CATALOG_PERMISSIONS: readonly PermissionDef[] = [
  {
    name: 'Read tenant catalog',
    slug: 'tenant.catalog.read',
    module: 'tenant',
    description:
      'Read the commercial catalog, its publications and images inside the authorized tenant only.',
  },
  {
    name: 'Manage tenant catalog',
    slug: 'tenant.catalog.manage',
    module: 'tenant',
    description:
      'Create and edit publications, prices, variants, images and storefront settings inside the authorized tenant only.',
  },
  {
    name: 'Publish tenant catalog',
    slug: 'tenant.catalog.publish',
    module: 'tenant',
    description:
      'Publish, unpublish and archive commercial publications and open the public storefront inside the authorized tenant only.',
  },
];

const ACTION_LABELS: Record<PermissionAction, string> = {
  view: 'Ver',
  create: 'Crear',
  update: 'Actualizar',
  delete: 'Eliminar',
  export: 'Exportar',
  manage: 'Administrar',
  assign: 'Asignar',
  deactivate: 'Activar o desactivar',
  test: 'Testear',
};

const ACTION_DESCRIPTIONS: Record<PermissionAction, string> = {
  view: 'Listar y consultar',
  create: 'Crear',
  update: 'Editar',
  delete: 'Eliminar o desactivar',
  export: 'Exportar',
  manage: 'Administrar asignaciones de',
  assign: 'Asignar o remover',
  deactivate: 'Activar o desactivar',
  test: 'Testear',
};

/**
 * Construye un módulo de permisos a partir de sus acciones.
 * Genera `slug`, `name`, `module` y `description` de forma determinista.
 */
function defineModule(
  group: PermissionGroup,
  module: string,
  label: string,
  actions: readonly PermissionAction[],
): PermissionModule {
  return {
    group,
    module,
    label,
    actions,
    permissions: actions.map((action) => ({
      slug: `${module}.${action}`,
      name: `${ACTION_LABELS[action]} ${label}`,
      module,
      description: `${ACTION_DESCRIPTIONS[action]} registros del módulo ${label}.`,
    })),
  };
}

export const MODULE_PERMISSIONS: readonly PermissionModule[] = [
  // ──────────────────────────────────────────────────────────────────────
  // GESTIÓN DE WHATSAPP
  // ──────────────────────────────────────────────────────────────────────
  defineModule('whatsapp', 'indicadores_atencion', 'indicadores de atención', ['view', 'export']),
  defineModule('whatsapp', 'conversaciones', 'conversaciones', [
    'view',
    'create',
    'update',
    'delete',
  ]),
  defineModule('whatsapp', 'tickets', 'tickets', ['view', 'create', 'update', 'delete']),
  defineModule('whatsapp', 'ciudadanos', 'ciudadanos', ['view', 'create', 'update', 'delete']),
  defineModule('whatsapp', 'campanas_whatsapp', 'campañas de WhatsApp', [
    'view',
    'create',
    'update',
    'delete',
  ]),
  defineModule('whatsapp', 'mensajes_masivos', 'mensajes masivos', [
    'view',
    'create',
    'update',
    'delete',
  ]),
  defineModule('whatsapp', 'plantillas', 'plantillas', ['view', 'create', 'update', 'delete']),

  // ──────────────────────────────────────────────────────────────────────
  // GESTIÓN DE CAMPAÑA
  // ──────────────────────────────────────────────────────────────────────
  defineModule('campana', 'eventos', 'eventos', ['view', 'create', 'update', 'delete']),

  // ──────────────────────────────────────────────────────────────────────
  // CONFIGURACIÓN DE PLATAFORMA
  // ──────────────────────────────────────────────────────────────────────
  defineModule('configuracion', 'configuracion', 'configuración', ['view', 'update']),
  defineModule('configuracion', 'users', 'usuarios', [
    'view',
    'create',
    'update',
    'delete',
    'deactivate',
  ]),
  defineModule('configuracion', 'departamentos', 'departamentos', [
    'view',
    'create',
    'update',
    'delete',
  ]),
  defineModule('configuracion', 'barrios', 'barrios', ['view', 'create', 'update', 'delete']),
  defineModule('configuracion', 'etiquetas', 'etiquetas', ['view', 'create', 'update', 'delete']),
  defineModule('configuracion', 'ai', 'canales e IA', ['view', 'create', 'update', 'delete']),
  defineModule('configuracion', 'analytics', 'analítica transversal', ['view']),
  defineModule('configuracion', 'roles', 'roles', ['view', 'create', 'update', 'delete', 'assign']),
  defineModule('configuracion', 'permissions', 'permisos', [
    'view',
    'create',
    'update',
    'delete',
    'manage',
    'deactivate',
  ]),
  defineModule('configuracion', 'email-diagnostics', 'email diagnostics', [
    'view',
    'create',
    'update',
    'delete',
    'test',
  ]),
];

/** Lista plana de permisos lista para sembrar. */
export const PERMISSIONS: readonly PermissionDef[] = [
  ...MODULE_PERMISSIONS.flatMap((entry) => entry.permissions),
  TENANT_WORKSPACE_PERMISSION,
  ...TENANT_CRM_PERMISSIONS,
  ...TENANT_TICKET_PERMISSIONS,
  ...TENANT_MESSAGING_PERMISSIONS,
  ...TENANT_CAMPAIGN_PERMISSIONS,
  ...TENANT_TEMPLATE_PERMISSIONS,
  ...TENANT_INVENTORY_PERMISSIONS,
  ...TENANT_CATALOG_PERMISSIONS,
];

/**
 * Devuelve los slugs de todos los permisos de un grupo funcional.
 */
export function slugsForGroup(group: PermissionGroup): readonly string[] {
  return MODULE_PERMISSIONS.filter((entry) => entry.group === group).flatMap((entry) =>
    entry.permissions.map((permission) => permission.slug),
  );
}

/**
 * Devuelve los slugs de todos los permisos de un módulo concreto.
 */
export function slugsForModule(module: string): readonly string[] {
  return MODULE_PERMISSIONS.filter((entry) => entry.module === module).flatMap((entry) =>
    entry.permissions.map((permission) => permission.slug),
  );
}

/** Devuelve los slugs de un módulo filtrando por acciones concretas. */
export function slugsForModuleActions(
  module: string,
  actions: readonly PermissionAction[],
): readonly string[] {
  const wanted = new Set<string>(actions.map((a) => `${module}.${a}`));
  return MODULE_PERMISSIONS.filter((entry) => entry.module === module).flatMap((entry) =>
    entry.permissions.filter((permission) => wanted.has(permission.slug)).map((p) => p.slug),
  );
}

/**
 * Instala los permisos que falten sin reescribir el catálogo existente.
 */
export async function seedPermissions(prisma: PrismaClient): Promise<void> {
  await prisma.permission.createMany({
    data: PERMISSIONS.map((permission) => ({ ...permission, isActive: true, isSystem: true })),
    skipDuplicates: true,
  });
}
