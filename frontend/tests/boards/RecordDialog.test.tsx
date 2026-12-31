import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { RecordDialog } from '@/components/boards/RecordDialog';
import { boardsApi } from '@/lib/boards/api';

it('muestra nombre, correo o una etiqueta discreta para cada cambio', async () => {
  const original = { createdAt: '2026-06-18T12:00:00Z', changes: [] };
  const history = vi.spyOn(boardsApi, 'history').mockResolvedValue([
    { ...original, id: '1', actorName: 'Lucía Rivera', actorEmail: 'lucia@example.test' },
    { ...original, id: '2', actorEmail: 'editor@example.test' },
    { ...original, id: '3', actorUserId: '9455cfe5-730c-47ad-9b99-63fd324e0249' },
  ]);
  render(
    <RecordDialog
      boardId="board"
      columns={[]}
      item={{ id: 'item', title: 'Registro', revision: 1, values: {} }}
      isAdmin={false}
      open
      onOpenChange={vi.fn()}
      onSaved={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Historial de cambios' }));
  expect(await screen.findByText(/^Lucía Rivera ·/)).toBeInTheDocument();
  expect(screen.getByText(/^editor@example\.test ·/)).toBeInTheDocument();
  expect(screen.getByText(/^Usuario no disponible ·/)).toBeInTheDocument();
  expect(screen.queryByText(/9455cfe5/)).not.toBeInTheDocument();
  history.mockRestore();
});
