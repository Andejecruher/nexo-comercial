import { usePermissionsCatalog } from '@/hooks/shared/useAccessControl';
import type { PermissionDto } from '@/lib/shared/roles-permissions-api';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionsView } from '@/components/accesos/PermissionsView';

/** Radix menus open on pointerdown/keyboard, which jsdom only delivers explicitly. */
const openMenu = (trigger: HTMLElement) => fireEvent.keyDown(trigger, { key: 'Enter' });

vi.mock('@/hooks/shared/usePermissions', () => ({
  usePermissions: () => ({
    can: () => true,
    isPlatformAdmin: true,
    roles: ['SUPER_ADMIN'],
    guards: {
      canViewPermissions: () => true,
      canCreatePermissions: () => true,
      canUpdatePermissions: () => true,
      canDeactivatePermissions: () => true,
    },
  }),
}));

vi.mock('@/hooks/shared/useAccessControl', () => ({
  usePermissionsCatalog: vi.fn(),
}));

vi.mock('@/lib/shared/roles-permissions-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  rolesPermissionsApi: {
    listPermissionRoles: vi.fn(async () => ({ ok: true, data: { roles: [] } })),
  },
}));

const permission = (overrides: Partial<PermissionDto> = {}): PermissionDto => ({
  id: 'p-1',
  name: 'Actualizar canales e IA',
  slug: 'ai.update',
  module: 'ai',
  description: 'Editar registros del módulo canales e IA.',
  createdAt: '2026-08-23T22:57:00.000Z',
  updatedAt: '2026-08-23T22:57:00.000Z',
  isActive: true,
  isSystem: false,
  roleCount: 3,
  rolesPreview: [
    { id: 'r-1', name: 'ADMIN', slug: 'admin' },
    { id: 'r-2', name: 'LIDER', slug: 'lider' },
  ],
  ...overrides,
});

const catalog = vi.mocked(usePermissionsCatalog);

function mockCatalog(overrides: Partial<ReturnType<typeof usePermissionsCatalog>> = {}) {
  const value = {
    permissions: [permission()],
    modules: ['ai', 'departamentos'],
    moduleFacets: [
      { module: 'ai', count: 4 },
      { module: 'departamentos', count: 5 },
    ],
    pagination: { page: 1, limit: 15, total: 83, totalPages: 6 },
    loading: false,
    error: undefined,
    refresh: vi.fn(),
    createPermission: vi.fn(async () => ({ success: true })),
    updatePermission: vi.fn(async () => ({ success: true })),
    setPermissionStatus: vi.fn(async () => ({ success: true })),
    ...overrides,
  } as unknown as ReturnType<typeof usePermissionsCatalog>;
  catalog.mockReturnValue(value);
  return value;
}

describe('PermissionsView', () => {
  beforeEach(() => {
    catalog.mockReset();
  });

  it('renders the consolidated module filter, backend note and catalog count', async () => {
    mockCatalog();
    render(<PermissionsView />);

    expect(screen.getByRole('heading', { name: 'Administración de permisos' })).toBeInTheDocument();
    expect(screen.getByText(/permisos registrados/)).toHaveTextContent('83 permisos registrados');
    expect(screen.getByRole('heading', { name: 'Todos los permisos' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filtrar por módulo' })).toHaveTextContent(
      'Todos los módulos',
    );
    expect(screen.queryByRole('tablist', { name: 'Módulos de permisos' })).not.toBeInTheDocument();
    expect(
      screen.getByText(/no asigna automáticamente la regla de autorización en el backend/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Validación en backend')).toBeChecked();
  });

  it('filters the catalog by a searchable module selector', async () => {
    mockCatalog();
    render(<PermissionsView />);

    fireEvent.click(screen.getByRole('combobox', { name: 'Filtrar por módulo' }));
    fireEvent.click(await screen.findByRole('option', { name: /Departamentos 5/ }));

    await waitFor(() => {
      expect(catalog).toHaveBeenLastCalledWith(
        expect.objectContaining({ module: 'departamentos' }),
      );
    });
    expect(screen.getByRole('combobox', { name: 'Filtrar por módulo' })).toHaveTextContent(
      'Departamentos',
    );
  });

  it('shows the row data, role avatars and the actions menu', async () => {
    mockCatalog();
    render(<PermissionsView />);

    const row = screen.getByRole('row', { name: /Actualizar canales e IA/ });
    expect(within(row).getByText('ai.update')).toBeInTheDocument();
    expect(within(row).getByText('AD')).toBeInTheDocument();
    expect(within(row).getByText('LI')).toBeInTheDocument();
    expect(within(row).getByText('+1 Rol')).toBeInTheDocument();
    expect(within(row).getByText('Activo')).toBeInTheDocument();

    openMenu(within(row).getByRole('button', { name: 'Acciones para Actualizar canales e IA' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Editar' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Clonar' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Desactivar' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Archivo' })).not.toBeInTheDocument();
  });

  it('opens the clone dialog prefilled from the row', async () => {
    mockCatalog();
    render(<PermissionsView />);

    openMenu(screen.getByRole('button', { name: 'Acciones para Actualizar canales e IA' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Clonar' }));

    expect(await screen.findByRole('heading', { name: 'Clonar permiso' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toHaveValue('Actualizar canales e IA (copia)');
    expect(screen.getByLabelText('Clave técnica')).toHaveValue('');
  });

  it('navigates between numbered pages instead of appending rows', async () => {
    mockCatalog();
    render(<PermissionsView />);

    expect(screen.getByText('1–15')).toBeInTheDocument();
    expect(screen.getByText('Página 1 de 6')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeDisabled();

    mockCatalog({
      permissions: [permission({ id: 'p-2', name: 'Ver canales e IA' })],
      pagination: { page: 2, limit: 15, total: 83, totalPages: 6 },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));

    await waitFor(() => {
      expect(catalog).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, limit: 15 }));
    });
    expect(await screen.findByText('Ver canales e IA')).toBeInTheDocument();
    expect(screen.queryByText('Actualizar canales e IA')).not.toBeInTheDocument();
    expect(screen.getByText('Página 2 de 6')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeEnabled();
  });

  it('changes the page size and returns to the first page', async () => {
    mockCatalog({ pagination: { page: 3, limit: 15, total: 83, totalPages: 6 } });
    render(<PermissionsView />);

    fireEvent.click(screen.getByRole('combobox', { name: 'Elementos por página' }));
    fireEvent.click(await screen.findByRole('option', { name: '25' }));

    await waitFor(() => {
      expect(catalog).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, limit: 25 }));
    });
  });
});
