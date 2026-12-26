import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CitizenTable } from '@/components/shared/citizens/CitizenTable';
import type { Citizen } from '@/lib/shared/citizens-api';
import type * as MessagingApiModule from '@/lib/shared/messaging-api';
import { getMockRouter } from '@/tests/shared/utils/next-navigation';
import { toast } from 'sonner';

const apiMocks = vi.hoisted(() => ({
  listConversations: vi.fn(),
  ensureOpen: vi.fn(),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('@/lib/shared/messaging-api', async (importOriginal) => {
  const actual = await importOriginal<typeof MessagingApiModule>();
  return {
    ...actual,
    messagingApi: {
      ...actual.messagingApi,
      listConversations: apiMocks.listConversations,
      ensureOpen: apiMocks.ensureOpen,
    },
  };
});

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
  beforeEach(() => {
    apiMocks.listConversations.mockResolvedValue({ ok: true, data: { items: [] } });
    apiMocks.ensureOpen.mockResolvedValue({
      ok: true,
      data: { conversation: { id: 'created-conv' } },
    });
  });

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

  it('muestra los dueños en el listado CRM y conserva el origen del contacto', () => {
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
    expect(screen.getByRole('columnheader', { name: 'Ubicación' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Canal' })).toBeNull();
    const [ana, sol, luz] = screen.getAllByRole('row').slice(1);
    expect(within(ana).getByText('María Ruiz')).toBeInTheDocument();
    expect(within(ana).getByText('Centro')).toBeInTheDocument();
    expect(within(ana).getByText('Manual')).toBeInTheDocument();
    expect(within(sol).getByText('Sin asignar')).toBeInTheDocument();
    expect(within(luz).getByText('Agente asignado')).toBeInTheDocument();
  });

  it('muestra colonia, municipio, estado y código postal en la columna Ubicación', () => {
    render(
      <CitizenTable
        citizens={[
          makeCitizen({
            colonia: 'Centro',
            municipio: 'Cuauhtémoc',
            estado: 'Ciudad de México',
            codigoPostal: '06000',
          }),
        ]}
        agentsMap={new Map()}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    const row = screen.getAllByRole('row')[1];
    expect(within(row).getByText('Centro')).toBeInTheDocument();
    expect(within(row).getByText('Cuauhtémoc · Ciudad de México · 06000')).toBeInTheDocument();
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
    expect(screen.getByRole('columnheader', { name: 'Ubicación' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Canal' })).toBeInTheDocument();
  });

  it('abre la conversación más reciente del contacto en la bandeja', async () => {
    apiMocks.listConversations.mockResolvedValue({
      ok: true,
      data: {
        items: [
          { id: 'conv-old', updatedAt: '2026-01-01T00:00:00.000Z' },
          { id: 'conv-new', updatedAt: '2026-01-03T00:00:00.000Z' },
        ],
      },
    });

    render(
      <CitizenTable
        citizens={[makeCitizen()]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Abrir conversación de Ana López' }));

    await waitFor(() =>
      expect(getMockRouter().push).toHaveBeenCalledWith(
        '/admin/conversaciones?status=active&conversation=conv-new',
      ),
    );
    expect(apiMocks.listConversations).toHaveBeenCalledWith({
      citizenId: 'citizen-1',
      limit: 20,
    });
    expect(apiMocks.ensureOpen).not.toHaveBeenCalled();
  });

  it('crea o reabre la conversación canónica cuando el contacto aún no tiene una', async () => {
    render(
      <CitizenTable
        citizens={[makeCitizen()]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Abrir conversación de Ana López' }));

    await waitFor(() =>
      expect(getMockRouter().push).toHaveBeenCalledWith(
        '/admin/conversaciones?status=active&conversation=created-conv',
      ),
    );
    expect(apiMocks.ensureOpen).toHaveBeenCalledWith('citizen-1');
  });

  it('informa el error cuando no se puede resolver la conversación', async () => {
    apiMocks.listConversations.mockResolvedValue({
      ok: false,
      message: 'Sin permisos para leer conversaciones',
    });

    render(
      <CitizenTable
        citizens={[makeCitizen()]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Abrir conversación de Ana López' }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('No se pudo abrir la conversación', {
        description: 'Sin permisos para leer conversaciones',
      }),
    );
    expect(getMockRouter().push).not.toHaveBeenCalled();
  });

  it('no muestra la acción de abrir conversación cuando no hay teléfono', () => {
    render(
      <CitizenTable
        citizens={[makeCitizen({ phone: undefined })]}
        loading={false}
        selectedCitizenIds={[]}
        onToggleCitizen={vi.fn()}
        onToggleSelectAll={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: /Abrir conversación/ })).not.toBeInTheDocument();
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
