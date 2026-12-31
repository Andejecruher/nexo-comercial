import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SWRConfig } from 'swr';
import { BoardsList } from '@/components/boards/BoardsList';
import { boardsApi } from '@/lib/boards/api';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/hooks/shared/useTenant', () => ({
  useOptionalTenant: () => ({ activeTenant: { tenant: { id: 'tenant-1' } } }),
}));
vi.mock('@/hooks/shared/usePermissions', () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock('@/lib/boards/api', () => ({
  boardsApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
}));
const renderList = () =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <BoardsList />
    </SWRConfig>,
  );

describe('listado de tableros', () => {
  beforeEach(() => vi.clearAllMocks());
  it('busca en el servidor y muestra tarjetas con configuración', async () => {
    vi.mocked(boardsApi.list).mockResolvedValue([
      { id: 'board-1', name: 'Ventas', schemaRevision: 1 },
    ]);
    renderList();
    expect(await screen.findByRole('link', { name: 'Ventas' })).toHaveAttribute(
      'href',
      '/boards/board-1',
    );
    expect(screen.getByRole('link', { name: 'Configurar' })).toHaveAttribute(
      'href',
      '/boards/board-1/settings',
    );
    fireEvent.change(screen.getByLabelText('Buscar tableros'), { target: { value: 'Ventas' } });
    await waitFor(() => expect(boardsApi.list).toHaveBeenCalledWith(0, 'Ventas'));
  });
  it('pide confirmación antes de eliminar', async () => {
    vi.mocked(boardsApi.list).mockResolvedValue([
      { id: 'board-1', name: 'Ventas', schemaRevision: 1 },
    ]);
    vi.mocked(boardsApi.delete).mockResolvedValue({
      id: 'board-1',
      name: 'Ventas',
      schemaRevision: 1,
    });
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar Ventas' }));
    expect(boardsApi.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar tablero' }));
    await waitFor(() => expect(boardsApi.delete).toHaveBeenCalledWith('board-1'));
  });
});
