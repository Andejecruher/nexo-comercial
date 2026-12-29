import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardsList } from '@/components/boards/BoardsList';
import { boardsApi } from '@/lib/boards/api';

vi.mock('@/lib/boards/api', () => ({ boardsApi: { list: vi.fn(), create: vi.fn() } }));

describe('listado de tableros', () => {
  beforeEach(() => {
    vi.mocked(boardsApi.list).mockReset();
    vi.mocked(boardsApi.create).mockReset();
  });
  it('crea un tablero y actualiza el listado', async () => {
    vi.mocked(boardsApi.list)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'board-1', name: 'Ventas', description: 'Seguimiento' }]);
    vi.mocked(boardsApi.create).mockResolvedValueOnce({ id: 'board-1', name: 'Ventas' });
    render(<BoardsList />);
    expect(await screen.findByText('Aún no hay tableros')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Crear tablero' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Ventas' } });
    fireEvent.change(within(dialog).getByLabelText('Descripción'), {
      target: { value: 'Seguimiento' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Crear tablero' }));
    await waitFor(() => expect(boardsApi.create).toHaveBeenCalledWith('Ventas', 'Seguimiento'));
    expect(await screen.findByRole('link', { name: /Ventas/ })).toHaveAttribute(
      'href',
      '/boards/board-1',
    );
  });
  it('permite avanzar cuando hay más de 50 tableros', async () => {
    vi.mocked(boardsApi.list)
      .mockResolvedValueOnce(
        Array.from({ length: 51 }, (_, i) => ({ id: String(i), name: `Tablero ${i}` })),
      )
      .mockResolvedValueOnce([{ id: '51', name: 'Último' }]);
    render(<BoardsList />);
    fireEvent.click(await screen.findByRole('button', { name: 'Siguiente' }));
    expect(await screen.findByText('Último')).toBeInTheDocument();
    expect(boardsApi.list).toHaveBeenLastCalledWith(50);
  });
});
