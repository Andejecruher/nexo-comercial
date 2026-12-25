import { PostalAreaPicker } from '@/components/shared/catalogs/PostalAreaPicker';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const estado = { clave: '07', nombre: 'Chiapas' };
const municipio = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  cEstado: '07',
  clave: '017',
  nombre: 'Cintalapa',
};
const suggestion = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  nombre: 'Centro',
  codigoPostal: '03400',
  tipoAsentamiento: 'Colonia',
  ciudad: null,
  zona: 'Urbano',
  cEstado: '07',
  municipioId: municipio.id,
  estado,
  municipio,
};
const barrios = [
  {
    nombre: 'Centro',
    matchKey: 'centro',
    codigosPostales: [
      { codigoPostal: '03400', asentamientoId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
      { codigoPostal: '03401', asentamientoId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
    ],
  },
  {
    nombre: 'Las Flores',
    matchKey: 'las flores',
    codigosPostales: [
      { codigoPostal: '30400', asentamientoId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' },
    ],
  },
  ...Array.from({ length: 13 }, (_, index) => ({
    nombre: `Colonia ${index + 1}`,
    matchKey: `colonia ${index + 1}`,
    codigosPostales: [{ codigoPostal: '30400', asentamientoId: `barrio-${index + 1}` }],
  })),
];

function respond(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

beforeEach(() => {
  request.mockReset();
  request.mockImplementation(async (url) => {
    const pathname = new URL(String(url), 'http://localhost').pathname;
    if (pathname.endsWith('/estados')) return respond([estado]);
    if (pathname.endsWith(`/estados/07/municipios`)) return respond([municipio]);
    if (pathname.endsWith('/asentamientos')) return respond(barrios);
    return respond([suggestion]);
  });
  vi.stubGlobal('fetch', request);
});

afterEach(() => vi.unstubAllGlobals());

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

describe('PostalAreaPicker in filter layout', () => {
  function catalog() {
    return within(screen.getByRole('group', { name: 'Catálogo de ubicaciones' }));
  }

  function summary() {
    return within(screen.getByRole('group', { name: 'Ubicación seleccionada' }));
  }

  async function openCatalog() {
    await waitFor(() => expect(catalog().getByLabelText('Estado')).not.toBeDisabled());
    fireEvent.change(catalog().getByLabelText('Estado'), { target: { value: '07' } });
  }

  async function chooseMunicipio() {
    await waitFor(() => expect(catalog().getByLabelText('Municipio')).not.toBeDisabled());
    fireEvent.change(catalog().getByLabelText('Municipio'), {
      target: { value: municipio.id },
    });
  }

  it('lists every barrio of the municipality without a 12-item cap and lets choosing a postal code for it', async () => {
    const onSelect = vi.fn();
    render(<PostalAreaPicker layout="filter" onSelect={onSelect} />);

    expect(
      screen.getByText('Elegí un estado y un municipio para ver todas las colonias.'),
    ).toBeInTheDocument();

    await openCatalog();
    await chooseMunicipio();

    const list = await screen.findByRole('listbox', { name: 'Colonias' });
    expect(within(list).getAllByRole('option')).toHaveLength(15);
    expect(screen.getByText('15 colonias de Cintalapa')).toBeInTheDocument();
    const [url, init] = request.mock.lastCall ?? [];
    expect(String(url)).toContain(`/geo/estados/07/municipios/${municipio.id}/asentamientos`);
    expect(init?.headers).not.toHaveProperty('Authorization');

    fireEvent.click(within(list).getByRole('option', { name: /Centro/ }));
    expect(onSelect).toHaveBeenLastCalledWith({
      kind: 'codigoPostal',
      id: '03400',
      label: '03400',
    });
    expect(screen.getByText('Autocompletado')).toBeInTheDocument();
    expect(summary().getByLabelText('CP')).toHaveValue('03400');
    expect(summary().getByLabelText('Estado')).toHaveValue('Chiapas');
    expect(summary().getByLabelText('Municipio')).toHaveValue('Cintalapa');
    expect(summary().getByLabelText('Colonia')).toHaveValue('Centro');
    expect(screen.getByText('Filtrando por código postal 03400')).toBeInTheDocument();

    fireEvent.change(summary().getByLabelText('Código postal de la colonia'), {
      target: { value: '03401' },
    });
    expect(onSelect).toHaveBeenLastCalledWith({
      kind: 'codigoPostal',
      id: '03401',
      label: '03401',
    });
  });

  it('narrows the full barrio list by postal code and announces catalog errors', async () => {
    const onSelect = vi.fn();
    render(<PostalAreaPicker layout="filter" onSelect={onSelect} />);

    await openCatalog();
    await chooseMunicipio();
    await screen.findByRole('option', { name: /Las Flores/ });

    fireEvent.change(screen.getByLabelText('Código postal (opcional)'), {
      target: { value: '304' },
    });
    expect(screen.getByText('14 de 15 colonias para el CP 304')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /Las Flores/ }));
    expect(onSelect).toHaveBeenLastCalledWith({
      kind: 'codigoPostal',
      id: '30400',
      label: '30400',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Cambiar ubicación' }));
    await openCatalog();
    await chooseMunicipio();
    await screen.findByRole('option', { name: /Las Flores/ });

    request.mockImplementationOnce(async (url) =>
      String(url).endsWith('/asentamientos')
        ? respond({ error: 'down' }, 503)
        : respond([municipio]),
    );
    fireEvent.change(catalog().getByLabelText('Municipio'), { target: { value: '' } });
    await waitFor(() => expect(catalog().getByLabelText('Municipio')).not.toBeDisabled());
    fireEvent.change(catalog().getByLabelText('Municipio'), {
      target: { value: municipio.id },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/no pudimos consultar/i);
  });

  it('suggests from a partial postal code, autocompletes all fields and toggles filter granularity', async () => {
    const onSelect = vi.fn();
    render(<PostalAreaPicker layout="filter" onSelect={onSelect} />);

    fireEvent.click(screen.getByRole('button', { name: 'Buscar por texto' }));
    fireEvent.click(
      screen.getByRole('button', { name: /Escribe CP, colonia, municipio o estado/ }),
    );
    const search = screen.getByRole('combobox', {
      name: /Buscar por código postal, colonia, municipio o estado/,
    });
    fireEvent.change(search, { target: { value: '034' } });

    const option = await screen.findByRole('option', {
      name: 'Centro · Cintalapa, Chiapas · 03400',
    });
    const [url, init] = request.mock.lastCall ?? [];
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toMatchObject({
      q: '034',
      limit: '20',
    });
    expect(init?.headers).not.toHaveProperty('Authorization');

    fireEvent.click(option);
    expect(onSelect).toHaveBeenLastCalledWith({
      kind: 'codigoPostal',
      id: '03400',
      label: '03400',
    });
    expect(screen.getByText('Autocompletado')).toBeInTheDocument();
    expect(screen.getByLabelText('CP')).toHaveValue('03400');
    expect(screen.getByLabelText('Estado')).toHaveValue('Chiapas');
    expect(screen.getByLabelText('Municipio')).toHaveValue('Cintalapa');
    expect(screen.getByLabelText('Colonia')).toHaveValue('Centro');
    expect(screen.getByText('Filtrando por código postal 03400')).toBeInTheDocument();
  });

  it('suggests addresses from municipality or state text, not only postal codes', async () => {
    const onSelect = vi.fn();
    render(<PostalAreaPicker layout="filter" onSelect={onSelect} />);

    fireEvent.click(screen.getByRole('button', { name: 'Buscar por texto' }));
    fireEvent.click(
      screen.getByRole('button', { name: /Escribe CP, colonia, municipio o estado/ }),
    );
    fireEvent.change(
      screen.getByRole('combobox', {
        name: /Buscar por código postal, colonia, municipio o estado/,
      }),
      { target: { value: 'Cintalapa' } },
    );

    fireEvent.click(
      await screen.findByRole('option', { name: 'Centro · Cintalapa, Chiapas · 03400' }),
    );
    expect(request.mock.lastCall?.[0]).toContain('q=Cintalapa');
    expect(screen.getByLabelText('Estado')).toHaveValue('Chiapas');
    expect(screen.getByLabelText('Municipio')).toHaveValue('Cintalapa');
    expect(screen.getByLabelText('Colonia')).toHaveValue('Centro');
  });

  it('reflects the active postal area tab and announces catalog errors', async () => {
    const onSelect = vi.fn();
    render(
      <PostalAreaPicker
        layout="filter"
        activeArea={{ kind: 'asentamientoId', id: suggestion.id, label: 'Centro' }}
        onSelect={onSelect}
      />,
    );

    request.mockImplementationOnce(async () => respond({ error: 'down' }, 503));
    fireEvent.click(screen.getByRole('button', { name: 'Buscar por texto' }));
    fireEvent.click(
      screen.getByRole('button', { name: /Escribe CP, colonia, municipio o estado/ }),
    );
    fireEvent.change(
      screen.getByRole('combobox', {
        name: /Buscar por código postal, colonia, municipio o estado/,
      }),
      { target: { value: 'Centro' } },
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(/no pudimos consultar/i);
  });
});
