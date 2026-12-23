import { InviteAudienceBuilder } from '@/components/eventos/InviteAudienceBuilder';
import type { PostalArea } from '@/components/shared/catalogs/PostalAreaPicker';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const postalArea: PostalArea = { kind: 'codigoPostal', id: '03400', label: '03400' };

it('uses postal criteria or tags for invitations without the legacy barrio selector', () => {
  const onSend = vi.fn();
  const props = {
    tags: [],
    message: 'Nos vemos',
    onTagsChange: vi.fn(),
    onPostalAreasChange: vi.fn(),
    onMessageChange: vi.fn(),
    onSend,
    // Old callers supplied these props. They no longer produce a selector or a segment.
    neighborhoods: [{ id: 'legacy-id', name: 'Centro' }],
    selectedNeighborhoodIds: ['legacy-id'],
    onNeighborhoodsChange: vi.fn(),
  };
  const renderWithCriteria = (selectedTagIds: string[], selectedPostalAreas: PostalArea[]) => (
    <InviteAudienceBuilder
      {...props}
      selectedTagIds={selectedTagIds}
      selectedPostalAreas={selectedPostalAreas}
    />
  );
  const { rerender } = render(renderWithCriteria([], []));

  expect(screen.queryByRole('button', { name: /barrios/i })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Enviar invitaciones' })).toBeDisabled();

  rerender(renderWithCriteria([], [postalArea]));
  fireEvent.click(screen.getByRole('button', { name: 'Enviar invitaciones' }));
  expect(onSend).toHaveBeenCalledTimes(1);

  rerender(renderWithCriteria(['tag-id'], []));
  fireEvent.click(screen.getByRole('button', { name: 'Enviar invitaciones' }));
  expect(onSend).toHaveBeenCalledTimes(2);
});
