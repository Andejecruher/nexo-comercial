const actionNames = {
  view: 'Consultar',
  create: 'Crear',
  update: 'Editar',
  delete: 'Archivar',
  adjust: 'Ajustar existencias de',
  cancel: 'Cancelar',
} as const;

function commerceModule(
  module: string,
  label: string,
  actions: readonly (keyof typeof actionNames)[],
) {
  return {
    module,
    label,
    actions,
    permissions: actions.map((action) => ({
      slug: `${module}.${action}`,
      module,
      name: `${actionNames[action]} ${label}`,
      description: `Permite ${actionNames[action].toLowerCase()} ${label}.`,
      scope: 'TENANT' as const,
    })),
  };
}

export const COMMERCE_PERMISSION_MODULES = [
  commerceModule('contactos_comerciales', 'contactos comerciales', [
    'view',
    'create',
    'update',
    'delete',
  ]),
  commerceModule('inventario', 'inventario', ['view', 'create', 'update', 'delete', 'adjust']),
  commerceModule('pedidos', 'pedidos', ['view', 'create', 'cancel']),
  commerceModule('tableros', 'tableros', ['view', 'create', 'update', 'delete']),
];

export const COMMERCE_PERMISSION_CATALOG = COMMERCE_PERMISSION_MODULES.flatMap(
  ({ permissions }) => permissions,
);

export function isDefaultCommerceRole(slug: string): boolean {
  return slug === 'tenant-admin' || slug === 'coordinador';
}
