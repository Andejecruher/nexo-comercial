import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateBoardDialog } from '@/components/boards/CreateBoardDialog';
import { boardsApi } from '@/lib/boards/api';

describe('Nuevo tablero desde navegación', () => {
  afterEach(() => vi.restoreAllMocks());

  it('guarda el nombre, descripción e icono en el endpoint existente', async () => {
    const board = {
      id: 'board-1',
      schemaRevision: 1,
      name: 'Ventas',
      description: 'Seguimiento comercial',
      icon: 'chart',
    };
    const create = vi.spyOn(boardsApi, 'create').mockResolvedValue(board);
    const onCreated = vi.fn();

    render(<CreateBoardDialog open onOpenChange={vi.fn()} onCreated={onCreated} />);
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ventas' } });
    fireEvent.change(screen.getByLabelText('Descripción'), {
      target: { value: 'Seguimiento comercial' },
    });
    fireEvent.click(screen.getByText('Métricas'));
    expect(screen.getByRole('radio', { name: 'Métricas' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Crear tablero' }));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('Ventas', 'Seguimiento comercial', 'chart'),
    );
    expect(onCreated).toHaveBeenCalledWith(board);
  });
});
