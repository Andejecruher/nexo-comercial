import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CitizenCrmPanel } from '@/components/ciudadanos/CitizenCrmPanel';
import type { PanelUserDto } from '@/lib/shared/admin-users-api';
import type { Citizen } from '@/lib/shared/citizens-api';

function makeCitizen(overrides: Partial<Citizen> = {}): Citizen {
  return {
    id: 'citizen-1',
    name: 'Ana',
    lastName: 'López',
    phone: '525512345678',
    sourceChannel: 'whatsapp',
    leadStatus: 'new',
    consentGiven: true,
    interests: [],
    crmStage: 'customer',
    assignedUserId: 'agent-1',
    notes: 'Cliente VIP',
    createdAt: '',
    updatedAt: '',
    ...overrides,
  };
}

const agent: PanelUserDto = {
  id: 'agent-1',
  email: 'agent@example.com',
  fullName: 'Juan Agente',
  isActive: true,
  createdAt: '',
  roles: [],
};

describe('CitizenCrmPanel', () => {
  it('muestra el estado inicial (etapa, dueño y notas)', () => {
    render(<CitizenCrmPanel citizen={makeCitizen()} agents={[agent]} onSave={vi.fn()} />);

    expect(screen.getByText('Cliente')).toBeInTheDocument();
    expect(screen.getByText('Juan Agente')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Cliente VIP')).toBeInTheDocument();
    expect(screen.getAllByRole('combobox')).toHaveLength(2);
  });

  it('deshabilita Guardar cuando no hay cambios', () => {
    render(<CitizenCrmPanel citizen={makeCitizen()} agents={[agent]} onSave={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeDisabled();
  });

  it('guarda las notas editadas y llama a onSave', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    render(
      <CitizenCrmPanel citizen={makeCitizen({ notes: '' })} agents={[agent]} onSave={onSave} />,
    );

    fireEvent.change(screen.getByLabelText('Notas internas'), {
      target: { value: 'Llamar la próxima semana' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ notes: 'Llamar la próxima semana' }));
  });

  it('asigna "Sin asignar" y guarda el cambio de dueño', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    render(<CitizenCrmPanel citizen={makeCitizen()} agents={[agent]} onSave={onSave} />);

    // Dueño es el segundo combobox.
    fireEvent.click(screen.getAllByRole('combobox')[1]);
    fireEvent.click(screen.getByText('Sin asignar'));

    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ assignedUserId: null }));
  });
});
