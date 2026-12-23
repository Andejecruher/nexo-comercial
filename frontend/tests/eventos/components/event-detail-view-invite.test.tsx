import { EventDetailView } from '@/components/eventos/event-detail-view';
import type { PostalArea } from '@/components/shared/catalogs/PostalAreaPicker';
import { eventsApi, type EventRecord } from '@/lib/eventos/events-api';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const getEvent = vi.fn();

vi.mock('@/hooks/eventos/useEvents', () => ({ useEvents: () => ({ getEvent }) }));
vi.mock('@/hooks/shared/usePermissions', () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock('@/hooks/shared/useTags', () => ({
  useTags: () => ({ tags: [{ id: 'tag-id', name: 'Vecinos' }] }),
}));
vi.mock('@/lib/eventos/events-api', () => ({
  eventsApi: {
    invite: vi.fn(),
    listRegistrations: vi.fn(),
  },
}));
vi.mock('@/components/shared/catalogs/PostalAreaPicker', () => ({
  PostalAreaPicker: ({ onSelect }: { onSelect: (area: PostalArea) => void }) => (
    <>
      <button
        type="button"
        onClick={() => onSelect({ kind: 'codigoPostal', id: '03400', label: '03400' })}
      >
        Elegir código postal
      </button>
      <button
        type="button"
        onClick={() => onSelect({ kind: 'asentamientoId', id: 'colony-id', label: 'Centro' })}
      >
        Elegir colonia
      </button>
    </>
  ),
}));

it('sends the selected postal criteria and tags without a legacy neighborhood filter', async () => {
  const event: EventRecord = {
    id: 'event-id',
    title: 'Asamblea',
    slug: 'asamblea',
    eventType: 'townhall',
    status: 'published',
    startsAt: '2026-04-12T18:00:00Z',
    createdAt: '2026-04-10T18:00:00Z',
    updatedAt: '2026-04-10T18:00:00Z',
  };
  getEvent.mockResolvedValue({ ok: true, event });
  vi.mocked(eventsApi.listRegistrations).mockResolvedValue({
    ok: true,
    data: { registrations: [], meta: { hasNextPage: false, count: 0 } },
  });
  vi.mocked(eventsApi.invite).mockResolvedValue({
    ok: true,
    data: { result: { queued: 1, alreadyInvited: 0 } },
  });

  render(<EventDetailView eventId={event.id} />);
  fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Invitaciones' }), { button: 0 });

  fireEvent.click(screen.getByRole('button', { name: 'Tags' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Vecinos' }));
  fireEvent.click(screen.getByRole('button', { name: /Tags/ }));
  fireEvent.click(screen.getByText('Agregar colonia o código postal'));
  fireEvent.click(screen.getByRole('button', { name: 'Elegir código postal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Elegir colonia' }));
  fireEvent.change(screen.getByLabelText('Mensaje *'), { target: { value: ' Nos vemos ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar invitaciones' }));

  await waitFor(() => expect(eventsApi.invite).toHaveBeenCalledTimes(1));
  expect(eventsApi.invite).toHaveBeenCalledWith(event.id, {
    message: 'Nos vemos',
    tagIds: ['tag-id'],
    asentamientoIds: ['colony-id'],
    codigoPostales: ['03400'],
  });
});
