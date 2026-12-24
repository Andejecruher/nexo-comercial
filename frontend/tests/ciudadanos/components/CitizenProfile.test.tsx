import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CitizenProfile } from '@/components/ciudadanos/CitizenProfile';
import type { PanelUserDto } from '@/lib/shared/admin-users-api';
import type { Citizen } from '@/lib/shared/citizens-api';

function makeCitizen(overrides: Partial<Citizen> = {}): Citizen {
  return {
    id: 'citizen-1',
    name: 'Ana',
    lastName: 'López',
    phone: '525512345678',
    email: 'ana@example.com',
    sourceChannel: 'whatsapp',
    leadStatus: 'new',
    consentGiven: true,
    consentAt: '2026-12-01T12:00:00.000Z',
    interests: [],
    crmStage: 'customer',
    assignedUserId: 'agent-1',
    lastInteractionAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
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

describe('CitizenProfile', () => {
  it('muestra opt-in WhatsApp, etapa, dueño y última interacción', () => {
    render(<CitizenProfile citizen={makeCitizen()} agentsMap={new Map([['agent-1', agent]])} />);

    expect(screen.getByText('Opt-in WhatsApp')).toBeInTheDocument();
    expect(screen.getByText('Etapa: Cliente')).toBeInTheDocument();
    expect(screen.getByText('Seguimiento: Nuevo')).toBeInTheDocument();
    expect(screen.getByText('Origen: WhatsApp')).toBeInTheDocument();
    expect(screen.getByText('Dueño: Juan Agente')).toBeInTheDocument();
    expect(screen.getByText('hace 3 d')).toBeInTheDocument();
  });

  it('muestra "Sin opt-in" cuando no hay consentimiento y sin dueño', () => {
    render(<CitizenProfile citizen={makeCitizen({ consentGiven: false, assignedUserId: null })} />);

    expect(screen.getByText('Sin opt-in de WhatsApp')).toBeInTheDocument();
    expect(screen.queryByText(/Opt-in desde:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Dueño:/)).not.toBeInTheDocument();
  });
});
