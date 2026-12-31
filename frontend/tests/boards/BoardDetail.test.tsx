import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardDetail } from '@/components/boards/BoardDetail';
import { BoardApiError, boardsApi } from '@/lib/boards/api';
import type * as BoardsModule from '@/lib/boards/api';

vi.mock('@/hooks/shared/useTenant', () => ({
  useOptionalTenant: () => ({ activeTenant: { tenant: { id: 'tenant' } } }),
}));
const permissions = vi.hoisted(() => ({ edit: true }));
vi.mock('@/hooks/shared/usePermissions', () => ({
  usePermissions: () => ({ can: () => permissions.edit }),
}));
vi.mock('@/hooks/boards/useBoardAdmin', () => ({ useBoardAdmin: () => true }));
vi.mock('@/components/boards/BoardNavigationGuard', () => ({ BoardNavigationGuard: () => null }));
vi.mock('@/components/boards/RecordDialog', () => ({
  RecordDialog: ({ open, readOnly }: { open: boolean; readOnly: boolean }) =>
    open ? <span>{readOnly ? 'Registro de solo lectura' : 'Registro editable'}</span> : null,
}));
vi.mock('@/components/boards/UnifiedField', () => ({ UnifiedField: () => null }));
vi.mock('@/lib/boards/api', async (original) => ({
  ...(await original<typeof BoardsModule>()),
  boardsApi: { schema: vi.fn(), views: vi.fn(), search: vi.fn(), updateView: vi.fn() },
}));
const view = {
  id: 'v1',
  name: 'Vista general',
  filters: [],
  sort: [],
  visibleProperties: [],
  isDefault: true,
  revision: 1,
};
const column = {
  id: 'c1',
  key: 'nombre',
  name: 'Nombre',
  type: 'string' as const,
  isRequired: false,
  isConfidential: false,
  position: 0,
  config: {},
};
const result = { items: [], total: 0, pagination: { page: 1, pageSize: 20 }, included: {} };

describe('detalle de tablero', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permissions.edit = true;
    vi.mocked(boardsApi.schema).mockResolvedValue({
      board: { id: 'b1', name: 'Ventas', schemaRevision: 1 },
      columns: [column],
    });
    vi.mocked(boardsApi.views).mockResolvedValue([
      view,
      { ...view, id: 'v2', name: 'Otra vista', isDefault: false },
    ]);
    vi.mocked(boardsApi.search).mockResolvedValue(result);
  });
  it('distingue un tablero sin registros y resultados filtrados', async () => {
    render(<BoardDetail boardId="b1" />);
    expect(
      await screen.findByText('Agrega tu primer registro para comenzar.', {}, { timeout: 10000 }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Buscar registros...'), {
      target: { value: 'algo' },
    });
    expect(
      await screen.findByText('No se encontraron registros', {}, { timeout: 10000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Limpiar búsqueda' })).toBeInTheDocument();
  });
  it('advierte los cambios y ofrece recargar ante conflicto de revisión', async () => {
    vi.mocked(boardsApi.updateView).mockRejectedValue(new BoardApiError(409, 'conflicto'));
    render(<BoardDetail boardId="b1" />);
    await screen.findByText('Agrega tu primer registro para comenzar.', {}, { timeout: 10000 });
    const unload = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(unload()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Acciones para Nombre' }));
    fireEvent.click(screen.getByRole('button', { name: 'Solo vacíos' }));
    expect(
      await screen.findByText('Hay cambios sin guardar', {}, { timeout: 10000 }),
    ).toBeInTheDocument();
    expect(unload()).toBe(false);
    fireEvent.change(screen.getByLabelText('Vista activa'), { target: { value: 'v2' } });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar y continuar' }));
    expect(
      await screen.findByText('La vista cambió en otra sesión', {}, { timeout: 10000 }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Recargar vista' }));
    await waitFor(() => expect(unload()).toBe(true));
  });
  it('cancela las solicitudes anteriores al cambiar de tablero', async () => {
    const { rerender } = render(<BoardDetail boardId="b1" />);
    await waitFor(() => expect(boardsApi.schema).toHaveBeenCalled());
    const signal = vi.mocked(boardsApi.schema).mock.calls[0][1];
    rerender(<BoardDetail boardId="b2" />);
    expect(signal?.aborted).toBe(true);
    await waitFor(() =>
      expect(boardsApi.schema).toHaveBeenCalledWith('b2', expect.any(AbortSignal)),
    );
  });
  it('envía filtros tipados y oculta las acciones de consulta de campos incompatibles', async () => {
    vi.mocked(boardsApi.schema).mockResolvedValue({
      board: { id: 'b1', name: 'Ventas', schemaRevision: 1 },
      columns: [
        { ...column, type: 'boolean', name: 'Activo' },
        { ...column, id: 'c2', name: 'Producto', type: 'product_single' },
      ],
    });
    render(<BoardDetail boardId="b1" />);
    await screen.findByText('Agrega tu primer registro para comenzar.', {}, { timeout: 10000 });
    fireEvent.click(screen.getByRole('button', { name: 'Acciones para Producto' }));
    expect(screen.queryByRole('button', { name: 'Aplicar Filtro' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Orden ascendente' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Acciones para Producto' }));
    fireEvent.click(screen.getByRole('button', { name: 'Acciones para Activo' }));
    fireEvent.change(screen.getByLabelText('Filtrar Activo'), { target: { value: 'false' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar Filtro' }));
    await waitFor(() =>
      expect(boardsApi.search).toHaveBeenLastCalledWith(
        'b1',
        expect.objectContaining({ filters: [{ column_id: 'c1', operator: 'eq', value: false }] }),
        expect.any(AbortSignal),
      ),
    );
  });
  it('guía al usuario cuando no hay campos', async () => {
    vi.mocked(boardsApi.schema).mockResolvedValue({
      board: { id: 'b1', name: 'Ventas', schemaRevision: 1 },
      columns: [],
    });
    render(<BoardDetail boardId="b1" />);
    expect(await screen.findByText('Vamos a preparar tu tablero')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Crear mi primer campo' })).toBeInTheDocument();
  });
  it('presenta el registro sin controles de mutación cuando falta permiso de edición', async () => {
    permissions.edit = false;
    vi.mocked(boardsApi.search).mockResolvedValue({
      ...result,
      items: [{ id: 'r1', title: 'Cliente', revision: 1, values: {} }],
      total: 1,
    });
    render(<BoardDetail boardId="b1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cliente' }, { timeout: 10000 }));
    expect(screen.getByText('Registro de solo lectura')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nuevo registro' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Eliminar Cliente' })).toBeDisabled();
  });
});
