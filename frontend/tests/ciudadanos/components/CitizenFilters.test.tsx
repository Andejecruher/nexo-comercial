import { CitizenFilters } from '@/components/ciudadanos/CitizenFilters';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

vi.mock('@/hooks/shared/usePermissions', () => ({
  usePermissions: () => ({ can: () => false }),
}));

vi.mock('@/components/shared/catalogs/PostalAreaPicker', () => ({
  PostalAreaPicker: ({
    onSelect,
    layout,
  }: {
    onSelect: (area: object) => void;
    layout?: string;
  }) => (
    <button
      type="button"
      data-layout={layout}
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
      tags={[]}
      agents={[]}
      onSearchChange={vi.fn()}
      onLeadStatusChange={vi.fn()}
      onCrmStageChange={vi.fn()}
      onAssignedUserIdChange={vi.fn()}
      onTagIdsChange={vi.fn()}
      onPostalAreaChange={onPostalAreaChange}
      onClear={onClear}
    />,
  );

  expect(screen.queryByText(/barrio/i)).not.toBeInTheDocument();
  expect(screen.getByText('CP: 03400')).toBeInTheDocument();
  const toggle = screen.getByRole('button', { name: 'Filtros de ubicación (1)' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: 'Seleccionar código postal' })).toBeNull();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const postal = screen.getByRole('button', { name: 'Seleccionar código postal' });
  expect(postal).toHaveAttribute('data-layout', 'filter');
  fireEvent.click(postal);
  expect(onPostalAreaChange).toHaveBeenCalledWith({
    kind: 'codigoPostal',
    id: '03400',
    label: '03400',
  });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('button', { name: 'Seleccionar código postal' })).toBeNull();
  expect(screen.getByText('CP: 03400')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
  expect(onClear).toHaveBeenCalledOnce();
});

it('shows CRM filters (etapa, dueño, etiquetas) as active badges', () => {
  render(
    <CitizenFilters
      search=""
      phone=""
      leadStatus="engaged"
      crmStage="lead"
      assignedUserId="unassigned"
      tagIds={['t1']}
      tags={[{ id: 't1', name: 'VIP', color: '#f00', createdAt: '' }]}
      agents={[]}
      onSearchChange={vi.fn()}
      onLeadStatusChange={vi.fn()}
      onCrmStageChange={vi.fn()}
      onAssignedUserIdChange={vi.fn()}
      onTagIdsChange={vi.fn()}
      onPostalAreaChange={vi.fn()}
      onClear={vi.fn()}
    />,
  );

  expect(screen.getByText('Etapa: Lead')).toBeInTheDocument();
  expect(screen.getByText('Dueño: Sin asignar')).toBeInTheDocument();
  expect(screen.getByText('VIP')).toBeInTheDocument();
  expect(screen.getByText('Estatus: En seguimiento')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Filtros de ubicación' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});
