import { CitizenFilters } from '@/components/ciudadanos/CitizenFilters';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('@/hooks/shared/usePermissions', () => ({
  usePermissions: () => ({ can: () => false }),
}));

vi.mock('@/components/shared/catalogs/PostalAreaPicker', () => ({
  PostalAreaPicker: ({ onSelect }: { onSelect: (area: object) => void }) => (
    <button
      type="button"
      onClick={() => onSelect({ kind: 'codigoPostal', id: '03400', label: '03400' })}
    >
      Seleccionar código postal
    </button>
  ),
}));

it('filters by SEPOMEX postal areas without a legacy barrio selector', () => {
  const onClear = vi.fn();
  const onPostalAreaChange = vi.fn();

  render(
    <CitizenFilters
      search=""
      phone=""
      codigoPostal="03400"
      onSearchChange={vi.fn()}
      onLeadStatusChange={vi.fn()}
      onPostalAreaChange={onPostalAreaChange}
      onClear={onClear}
    />,
  );

  expect(screen.queryByText(/barrio/i)).not.toBeInTheDocument();
  expect(screen.getByText('CP: 03400')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Filtrar por código postal o colonia'));
  fireEvent.click(screen.getByRole('button', { name: 'Seleccionar código postal' }));
  expect(onPostalAreaChange).toHaveBeenCalledWith({
    kind: 'codigoPostal',
    id: '03400',
    label: '03400',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  expect(onClear).toHaveBeenCalledOnce();
});
