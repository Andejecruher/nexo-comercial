import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CitizensView } from '@/components/ciudadanos/citizens-view';
import { useCitizens } from '@/hooks/ciudadanos/useCitizens';
import { usePermissions } from '@/hooks/shared/usePermissions';
import { adminUsersApi } from '@/lib/shared/admin-users-api';
import { citizensApi, type Citizen } from '@/lib/shared/citizens-api';
import { geoApi } from '@/lib/shared/geo-api';

vi.mock('@/hooks/ciudadanos/useCitizens', () => ({ useCitizens: vi.fn() }));
vi.mock('@/hooks/shared/usePermissions', () => ({
  usePermissions: vi.fn(),
}));
vi.mock('@/lib/shared/admin-users-api', () => ({ adminUsersApi: { list: vi.fn() } }));
vi.mock('@/lib/shared/geo-api', () => ({
  geoApi: { getByPostalCode: vi.fn() },
}));
vi.mock('@/hooks/shared/useTags', () => ({ useTags: () => ({ tags: [] }) }));
vi.mock('@/lib/shared/citizens-api', async (original) => ({
  ...(await original<object>()),
  citizensApi: { create: vi.fn(), update: vi.fn(), remove: vi.fn() },
}));
vi.mock('@/components/ciudadanos/CitizenFilters', () => ({ CitizenFilters: () => null }));
vi.mock('@/components/ciudadanos/CitizenWhatsAppPanel', () => ({
  CitizenWhatsAppPanel: () => null,
}));
vi.mock('@/components/shared/catalogs/PaginationControls', () => ({
  PaginationControls: () => null,
}));
vi.mock('@/components/ciudadanos/ExportButton', () => ({ ExportButton: () => null }));

const citizen: Citizen = {
  id: '123e4567-e89b-42d3-a456-426614174000',
  name: 'Ana',
  lastName: 'López',
  phone: '525512345678',
  email: 'ana@example.com',
  consentGiven: true,
  interests: [],
  sourceChannel: 'web',
  leadStatus: 'new',
  crmStage: 'lead',
  notes: 'Nota previa',
  assignedUserId: 'agent-1',
  createdAt: '',
  updatedAt: '',
};
const updateCitizenLocally = vi.fn();
const removeCitizenLocally = vi.fn();
const refresh = vi.fn();

function replaceContact(overrides: Partial<Citizen>) {
  const state = vi.mocked(useCitizens).getMockImplementation()!();
  vi.mocked(useCitizens).mockReturnValue({ ...state, citizens: [{ ...citizen, ...overrides }] });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(geoApi.getByPostalCode).mockResolvedValue({
    ok: false,
    status: 404,
    message: 'Código postal no encontrado',
  });
  vi.mocked(usePermissions).mockReturnValue({
    can: () => true,
    roles: [],
  } as unknown as ReturnType<typeof usePermissions>);
  vi.mocked(adminUsersApi.list).mockResolvedValue({
    ok: true,
    data: {
      users: [
        {
          id: 'agent-1',
          fullName: 'María Ruiz',
          email: 'maria@example.com',
          isActive: true,
          createdAt: '',
          roles: [],
        },
      ],
    },
  });
  vi.mocked(useCitizens).mockReturnValue({
    citizens: [citizen],
    loading: false,
    error: undefined,
    totalCount: 1,
    selectedCitizenIds: [],
    filters: { search: '', phone: '' },
    hasNextPage: false,
    hasPreviousPage: false,
    currentPage: 1,
    toggleCitizenSelection: vi.fn(),
    toggleSelectAllCurrentPage: vi.fn(),
    clearSelection: vi.fn(),
    refresh,
    clearFilters: vi.fn(),
    setSearch: vi.fn(),
    setPhone: vi.fn(),
    setLeadStatus: vi.fn(),
    setCrmStage: vi.fn(),
    setAssignedUserId: vi.fn(),
    setTagIds: vi.fn(),
    setPostalArea: vi.fn(),
    nextPage: vi.fn(),
    previousPage: vi.fn(),
    firstPage: vi.fn(),
    updateCitizenLocally,
    removeCitizenLocally,
  } as ReturnType<typeof useCitizens>);
});

describe('CitizensView actions', () => {
  it('does not offer creation without ciudadanos.create', () => {
    vi.mocked(usePermissions).mockReturnValue({
      can: (permission: string) => permission === 'ciudadanos.view',
      roles: [],
    } as unknown as ReturnType<typeof usePermissions>);
    render(<CitizensView />);
    expect(screen.queryByRole('button', { name: 'Nuevo contacto' })).not.toBeInTheDocument();
    expect(adminUsersApi.list).not.toHaveBeenCalled();
  });

  it('creates a contact with CRM fields and a postal address', async () => {
    vi.mocked(citizensApi.create).mockResolvedValueOnce({ ok: true, data: { citizen } });
    render(<CitizensView />);
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo contacto' }));
    expect(screen.getByRole('dialog', { name: 'Nuevo contacto' })).toBeInTheDocument();
    await screen.findByRole('option', { name: 'María Ruiz' });
    for (const [label, value] of [
      ['Nombre', 'Sol'],
      ['Apellido', 'Ruiz'],
      ['Teléfono', '525512345678'],
      ['Correo electrónico', 'sol@example.com'],
      ['Origen', 'campaign'],
      ['Etapa', 'prospect'],
      ['Dueño / Agente', 'agent-1'],
      ['Notas internas', 'Seguimiento pendiente'],
      ['Código postal', '03400'],
    ]) {
      fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
    }
    expect(screen.getByRole('option', { name: 'Manual' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Importación' })).toBeInTheDocument();
    expect(screen.getByLabelText('Notas internas')).toHaveAttribute('maxlength', '4000');
    fireEvent.click(screen.getByLabelText('Aceptó recibir mensajes de WhatsApp'));
    await screen.findByText('No encontramos el código postal en el catálogo.');
    fireEvent.click(screen.getByRole('button', { name: 'Escribir colonia' }));
    fireEvent.change(screen.getByLabelText('Colonia'), { target: { value: 'Centro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear contacto' }));
    await waitFor(() =>
      expect(citizensApi.create).toHaveBeenCalledWith({
        name: 'Sol',
        lastName: 'Ruiz',
        phone: '525512345678',
        email: 'sol@example.com',
        sourceChannel: 'campaign',
        crmStage: 'prospect',
        assignedUserId: 'agent-1',
        consentGiven: true,
        notes: 'Seguimiento pendiente',
        codigoPostal: '03400',
        colonia: 'Centro',
      }),
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('updates mutable CRM fields and keeps the existing origin read-only', async () => {
    vi.mocked(citizensApi.update).mockResolvedValueOnce({ ok: true, data: { citizen } });
    render(<CitizensView />);
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana López' }));
    expect(screen.getByLabelText('Origen')).toHaveValue('Sitio web');
    expect(screen.getByLabelText('Origen')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Etapa')).toHaveValue('lead');
    expect(screen.getByLabelText('Dueño / Agente')).toHaveValue('agent-1');
    expect(screen.getByLabelText('Notas internas')).toHaveValue('Nota previa');
    fireEvent.change(screen.getByLabelText('Etapa'), { target: { value: 'customer' } });
    fireEvent.change(screen.getByLabelText('Dueño / Agente'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Notas internas'), { target: { value: '' } });
    fireEvent.click(screen.getByLabelText('Aceptó recibir mensajes de WhatsApp'));
    fireEvent.change(screen.getByLabelText('Código postal'), { target: { value: '03400' } });
    await screen.findByText('No encontramos el código postal en el catálogo.');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() =>
      expect(citizensApi.update).toHaveBeenCalledWith(citizen.id, {
        crmStage: 'customer',
        assignedUserId: null,
        notes: null,
        consentGiven: false,
        asentamientoId: null,
        codigoPostal: '03400',
        estado: null,
        municipio: null,
        colonia: null,
      }),
    );
    expect(updateCitizenLocally).toHaveBeenCalledWith(citizen);
  });

  it('can set Lead when the existing contact has no stage', async () => {
    replaceContact({ crmStage: undefined });
    vi.mocked(citizensApi.update).mockResolvedValueOnce({ ok: true, data: { citizen } });
    render(<CitizensView />);
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana López' }));
    const stage = screen.getByLabelText('Etapa');
    expect(stage).toHaveValue('');
    fireEvent.change(stage, { target: { value: 'lead' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() =>
      expect(citizensApi.update).toHaveBeenCalledWith(citizen.id, { crmStage: 'lead' }),
    );
  });

  it('keeps the draft and shows the reason when an edit is rejected', async () => {
    vi.mocked(citizensApi.update).mockResolvedValueOnce({
      ok: false,
      status: 400,
      message: 'Revisa el formato del teléfono.',
    });
    render(<CitizensView />);
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana López' }));
    const phone = screen.getByLabelText('Teléfono');
    fireEvent.change(phone, { target: { value: 'abcdef' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Revisa el formato del teléfono.');
    expect(phone).toHaveValue('abcdef');
    expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeEnabled();
    expect(updateCitizenLocally).not.toHaveBeenCalled();
  });

  it('does not save a changed contact address while the postal code is looking up', async () => {
    const postal = {
      estado: { clave: '07', nombre: 'Chiapas' },
      municipio: { id: 'm-1', cEstado: '07', clave: '017', nombre: 'Cintalapa' },
      asentamientos: [
        {
          id: 'a-1',
          nombre: 'Centro',
          codigoPostal: '03400',
          tipoAsentamiento: 'Colonia',
          ciudad: null,
          zona: 'Urbano',
        },
      ],
    };
    const previousColony = {
      ...postal.asentamientos[0],
      id: 'a-0',
      nombre: 'Las Flores',
      codigoPostal: '03500',
    };
    replaceContact({
      asentamientoId: previousColony.id,
      codigoPostal: previousColony.codigoPostal,
      estado: postal.estado.nombre,
      municipio: postal.municipio.nombre,
      colonia: previousColony.nombre,
    });
    let finishLookup!: () => void;
    vi.mocked(geoApi.getByPostalCode)
      .mockResolvedValueOnce({ ok: true, data: { ...postal, asentamientos: [previousColony] } })
      .mockReturnValue(
        new Promise((resolve) => {
          finishLookup = () => resolve({ ok: true, data: postal });
        }),
      );
    vi.mocked(citizensApi.update).mockResolvedValueOnce({ ok: true, data: { citizen } });
    render(<CitizensView />);
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana López' }));
    expect(await screen.findByDisplayValue('Las Flores')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Código postal'), { target: { value: '03400' } });
    const save = screen.getByRole('button', { name: 'Guardar cambios' });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(citizensApi.update).not.toHaveBeenCalled();
    finishLookup();
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() =>
      expect(citizensApi.update).toHaveBeenCalledWith(citizen.id, {
        asentamientoId: 'a-1',
        codigoPostal: '03400',
        estado: 'Chiapas',
        municipio: 'Cintalapa',
        colonia: 'Centro',
      }),
    );
  });

  it('saves edited fields and updates the list locally', async () => {
    vi.mocked(citizensApi.update).mockResolvedValueOnce({
      ok: true,
      data: { citizen: { ...citizen, name: 'María', email: undefined } },
    });
    render(<CitizensView />);
    fireEvent.click(screen.getByRole('button', { name: 'Editar Ana López' }));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'María' } });
    fireEvent.change(screen.getByLabelText('Correo electrónico'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() =>
      expect(citizensApi.update).toHaveBeenCalledWith(citizen.id, { name: 'María', email: null }),
    );
    expect(updateCitizenLocally).toHaveBeenCalledWith(expect.objectContaining({ name: 'María' }));
  });

  it('asks for confirmation before deletion and removes the row locally', async () => {
    vi.mocked(citizensApi.remove).mockResolvedValueOnce({ ok: true, data: { citizen } });
    render(<CitizensView />);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar Ana López' }));
    expect(
      screen.getByText(/¿Estás seguro de que deseas eliminar al contacto Ana López/),
    ).toBeInTheDocument();
    expect(citizensApi.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Eliminar$/ }));
    await waitFor(() => expect(citizensApi.remove).toHaveBeenCalledWith(citizen.id));
    expect(removeCitizenLocally).toHaveBeenCalledWith(citizen.id);
  });
});
