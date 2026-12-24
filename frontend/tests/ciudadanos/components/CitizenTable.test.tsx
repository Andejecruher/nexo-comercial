import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CitizenTable } from '@/components/shared/citizens/CitizenTable';
import type { Citizen } from '@/lib/shared/citizens-api';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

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
    interests: [],
    crmStage: 'customer',
    createdAt: '',
    updatedAt: '',
    ...overrides,
  };
}

describe('CitizenTable', () => {
  it('muestra el badge de etapa (crmStage) junto al de seguimiento (leadStatus)', () => {
    render(
      <CitizenTable
        citizens={[makeCitizen({ crmStage: 'customer', leadStatus: 'new' })]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    expect(screen.getByText('Cliente')).toBeInTheDocument();
    expect(screen.getByText('Nuevo')).toBeInTheDocument();
  });

  it('muestra los dueños en el listado CRM y conserva un resumen de ubicación y origen', () => {
    render(
      <CitizenTable
        citizens={[
          makeCitizen({ assignedUserId: 'agent-1', colonia: 'Centro', sourceChannel: 'manual' }),
          makeCitizen({ id: 'c2', name: 'Sol', assignedUserId: null }),
          makeCitizen({ id: 'c3', name: 'Luz', assignedUserId: 'unknown' }),
        ]}
        agentsMap={new Map([['agent-1', { fullName: 'María Ruiz', email: 'maria@example.com' }]])}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    expect(screen.getByRole('columnheader', { name: 'Dueño' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Colonia' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Canal' })).toBeNull();
    const [ana, sol, luz] = screen.getAllByRole('row').slice(1);
    expect(within(ana).getByText('María Ruiz')).toBeInTheDocument();
    expect(within(ana).getByText('Centro · Manual')).toBeInTheDocument();
    expect(within(sol).getByText('Sin asignar')).toBeInTheDocument();
    expect(within(luz).getByText('Agente asignado')).toBeInTheDocument();
  });

  it('muestra máximo 2 chips de tags y el sobrante como +N', () => {
    render(
      <CitizenTable
        citizens={[
          makeCitizen({
            tags: [
              { id: 't1', name: 'VIP', color: '#ff0000' },
              { id: 't2', name: 'Prospecto', color: '#00ff00' },
              { id: 't3', name: 'Frecuente', color: '#0000ff' },
            ],
          }),
        ]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    expect(screen.getByText('VIP')).toBeInTheDocument();
    expect(screen.getByText('Prospecto')).toBeInTheDocument();
    expect(screen.getByText('+1')).toBeInTheDocument();
    expect(screen.queryByText('Frecuente')).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Colonia' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Canal' })).toBeInTheDocument();
  });

  it('renderiza la acción rápida de WhatsApp cuando hay teléfono', () => {
    render(
      <CitizenTable
        citizens={[makeCitizen({ phone: '525512345678' })]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    const link = screen.getByRole('link', { name: 'Enviar WhatsApp a Ana López' });
    expect(link).toHaveAttribute('href', 'https://wa.me/525512345678');
  });

  it('no muestra la acción de WhatsApp cuando no hay teléfono', () => {
    render(
      <CitizenTable
        citizens={[makeCitizen({ phone: undefined })]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    expect(screen.queryByRole('link', { name: /Enviar WhatsApp/ })).not.toBeInTheDocument();
  });

  it('muestra la última interacción relativa con tooltip del timestamp', () => {
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    render(
      <CitizenTable
        citizens={[makeCitizen({ lastInteractionAt: threeDaysAgo })]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    const time = screen.getByText('hace 3 d');
    expect(time).toBeInTheDocument();
    expect(time.closest('time')).toHaveAttribute('title');
  });

  it('muestra — cuando no hay última interacción', () => {
    render(
      <CitizenTable
        citizens={[makeCitizen({ lastInteractionAt: null })]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    expect(screen.getByText('—', { selector: 'time' })).toBeInTheDocument();
  });
});
