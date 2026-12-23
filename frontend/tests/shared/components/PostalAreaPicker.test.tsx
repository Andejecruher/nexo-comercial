import { PostalAreaPicker } from '@/components/shared/catalogs/PostalAreaPicker';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('@/components/shared/catalogs/PostalAddressLookup', () => ({
  PostalAddressLookup: ({
    onChange,
  }: {
    onChange: (value: {
      asentamientoId: string;
      codigoPostal: string;
      colonia: string;
      estado: string;
      municipio: string;
    }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onChange({
          asentamientoId: 'colonia-id',
          codigoPostal: '03400',
          colonia: 'Centro',
          estado: 'Chiapas',
          municipio: 'Cintalapa',
        })
      }
    >
      Seleccionar dirección
    </button>
  ),
}));

it('allows choosing the entire postal code or only the selected colony', () => {
  const onSelect = vi.fn();
  render(<PostalAreaPicker onSelect={onSelect} />);
  expect(screen.getByRole('button', { name: /por código postal/i })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Seleccionar dirección' }));
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /por código postal/i }));
  expect(onSelect).toHaveBeenLastCalledWith({ kind: 'codigoPostal', id: '03400', label: '03400' });
  fireEvent.click(screen.getByRole('button', { name: /por colonia/i }));
  expect(onSelect).toHaveBeenLastCalledWith({
    kind: 'asentamientoId',
    id: 'colonia-id',
    label: 'Centro',
  });
});
