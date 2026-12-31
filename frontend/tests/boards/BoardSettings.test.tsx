import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardSettings } from '@/components/boards/BoardSettings';
import { boardsApi } from '@/lib/boards/api';
import type * as BoardsModule from '@/lib/boards/api';

vi.mock('@/hooks/boards/useBoardAdmin', () => ({ useBoardAdmin: () => true }));
vi.mock('@/hooks/shared/usePermissions', () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock('@/lib/boards/api', async (original) => ({
  ...(await original<typeof BoardsModule>()),
  boardsApi: {
    schema: vi.fn(),
    column: vi.fn(),
    updateColumn: vi.fn(),
    deleteColumn: vi.fn(),
    update: vi.fn(),
  },
}));
const column = {
  id: 'field-1',
  key: 'nombre',
  name: 'Nombre',
  type: 'string' as const,
  isRequired: false,
  isConfidential: false,
  position: 0,
  config: {},
};
describe('configuración del tablero', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(boardsApi.schema).mockResolvedValue({
      board: { id: 'board-1', name: 'Ventas', schemaRevision: 1 },
      columns: [column],
    });
  });
  it('conserva tipo y clave al editar un campo', async () => {
    vi.mocked(boardsApi.updateColumn).mockResolvedValue(column);
    render(<BoardSettings boardId="board-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Editar' }));
    expect(screen.getByLabelText('Tipo de campo')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Nombre', { selector: '#field-name' }), {
      target: { value: 'Cliente' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar campo' }));
    await waitFor(() =>
      expect(boardsApi.updateColumn).toHaveBeenCalledWith('board-1', 'field-1', {
        name: 'Cliente',
        config: {},
        isRequired: false,
        isConfidential: false,
      }),
    );
  });
  it('muestra el motivo del bloqueo al eliminar un campo', async () => {
    vi.mocked(boardsApi.deleteColumn).mockRejectedValue(
      new Error('Otro campo depende de este campo.'),
    );
    render(<BoardSettings boardId="board-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar campo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Otro campo depende de este campo.');
  }, 15000);
});
