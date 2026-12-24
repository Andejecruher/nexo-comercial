import { PostalAddressLookup } from '@/components/shared/catalogs/PostalAddressLookup';
import type { GeoAddressValue } from '@/lib/shared/geo-api';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const estado = { clave: '07', nombre: 'Chiapas' };
const municipio = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  cEstado: '07',
  clave: '017',
  nombre: 'Cintalapa',
};
const colonia = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  nombre: 'Centro',
  codigoPostal: '03400',
  tipoAsentamiento: 'Colonia',
  ciudad: null,
  zona: 'Urbano',
};
const otraColonia = {
  ...colonia,
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  nombre: 'Las Flores',
};
const address = {
  asentamientoId: colonia.id,
  codigoPostal: colonia.codigoPostal,
  estado: estado.nombre,
  municipio: municipio.nombre,
  colonia: colonia.nombre,
};

const apiRoot = '/api/v1/geo';
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const routes = new Map<string, Response>();

function respond(path: string, data: unknown, status = 200) {
  routes.set(`${apiRoot}${path}`, new Response(JSON.stringify(data), { status }));
}

function requestedPaths() {
  return request.mock.calls.map(([url]) => new URL(url).pathname);
}

function renderLookup(
  props: Pick<
    React.ComponentProps<typeof PostalAddressLookup>,
    'defaultCp' | 'disabled' | 'error' | 'required' | 'layout' | 'onEdit'
  > = {},
) {
  const onChange = vi.fn();

  function Harness() {
    const [value, setValue] = useState<GeoAddressValue | null>(null);
    return (
      <PostalAddressLookup
        {...props}
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    );
  }

  render(<Harness />);
  return onChange;
}

beforeEach(() => {
  routes.clear();
  request.mockReset();
  request.mockImplementation(async (url) => {
    const path = new URL(url).pathname;
    const response = routes.get(path);
    if (!response) throw new Error(`Unexpected request: ${url}`);
    return response.clone();
  });
  vi.stubGlobal('fetch', request);
});

afterEach(() => vi.unstubAllGlobals());

describe('PostalAddressLookup', () => {
  it('only looks up five numeric digits and selects the sole colony', async () => {
    respond('/cp/03400', { estado, municipio, asentamientos: [colonia] });
    const onChange = renderLookup({ required: true });
    const input = screen.getByLabelText('Código postal');

    expect(input).toBeRequired();
    fireEvent.change(input, { target: { value: '034a0' } });
    expect(request).not.toHaveBeenCalled();
    expect(input).toHaveValue('0340');
    fireEvent.change(input, { target: { value: '03400' } });

    expect(await screen.findByDisplayValue('Centro')).toBeInTheDocument();
    expect(screen.getByLabelText('Estado')).toHaveValue('Chiapas');
    expect(screen.getByLabelText('Estado')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Municipio')).toHaveValue('Cintalapa');
    expect(screen.getByLabelText('Municipio')).toHaveAttribute('readonly');
    expect(onChange).toHaveBeenLastCalledWith(address);
    expect(requestedPaths()).toEqual([`${apiRoot}/cp/03400`]);
  });

  it('autofills location but leaves the colony unselected when several match', async () => {
    respond('/cp/03400', { estado, municipio, asentamientos: [colonia, otraColonia] });
    const onChange = renderLookup({ defaultCp: '03400' });

    const trigger = await screen.findByRole('button', { name: /Colonia.*Selecciona/ });
    expect(screen.getByLabelText('Código postal')).toHaveValue('03400');
    expect(onChange).toHaveBeenLastCalledWith({ ...address, asentamientoId: null, colonia: '' });
    fireEvent.click(trigger);
    expect(await screen.findByRole('option', { name: 'Centro' })).toBeInTheDocument();
    const search = screen.getByRole('combobox', { name: 'Buscar colonia' });
    fireEvent.change(search, {
      target: { value: 'Flores' },
    });
    const option = await screen.findByRole('option', { name: 'Las Flores' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(option).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(onChange).toHaveBeenLastCalledWith({
      ...address,
      asentamientoId: otraColonia.id,
      colonia: otraColonia.nombre,
    });
    expect(trigger).toHaveTextContent('Las Flores');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(requestedPaths()).toEqual([`${apiRoot}/cp/03400`]);
  });

  it('uses compact filter labels without removing search by colony', async () => {
    respond('/estados', [estado]);
    renderLookup({ layout: 'filter' });

    expect(screen.getByLabelText('CP')).toBeInTheDocument();
    expect(screen.getByLabelText('Estado')).toBeInTheDocument();
    expect(screen.getByLabelText('Municipio')).toBeInTheDocument();
    expect(screen.getByLabelText('Colonia')).toBeInTheDocument();
    expect(screen.queryByText('No sé mi código postal')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Buscar por colonia' }));
    expect(await screen.findByRole('option', { name: 'Chiapas' })).toBeInTheDocument();
    expect(screen.getByLabelText('CP')).toHaveAttribute('readonly');
  });

  it('does not mark a saved postal code as edited when the catalog hydrates it', async () => {
    respond('/cp/03400', { estado, municipio, asentamientos: [colonia] });
    const onEdit = vi.fn();
    renderLookup({ defaultCp: '03400', onEdit });

    expect(await screen.findByDisplayValue('Centro')).toBeInTheDocument();
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Código postal'), { target: { value: '' } });
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it('shows an unknown postal code and lets the user enter a colony without a catalog ID', async () => {
    respond('/cp/00000', { error: 'Postal code not found' }, 404);
    const onChange = renderLookup();
    fireEvent.change(screen.getByLabelText('Código postal'), { target: { value: '00000' } });

    expect(await screen.findByText(/no encontramos el código postal/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Escribir colonia' }));
    const input = screen.getByLabelText('Colonia');
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'Mi colonia' } });
    expect(onChange).toHaveBeenLastCalledWith({
      asentamientoId: null,
      codigoPostal: '00000',
      estado: '',
      municipio: '',
      colonia: 'Mi colonia',
    });
  });

  it('searches for colonies within the chosen state and municipality and fills their postal code', async () => {
    respond('/estados', [estado]);
    respond('/estados/07/municipios', [municipio]);
    const result = { ...colonia, cEstado: estado.clave, municipioId: municipio.id };
    respond('/asentamientos', [result]);
    const onChange = renderLookup();

    fireEvent.click(screen.getByRole('button', { name: 'No sé mi código postal' }));
    expect(screen.getByLabelText('Municipio')).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Colonia/ })).toBeDisabled();
    await screen.findByRole('option', { name: 'Chiapas' });
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: estado.clave } });
    await screen.findByRole('option', { name: 'Cintalapa' });
    fireEvent.change(screen.getByLabelText('Municipio'), { target: { value: municipio.id } });
    fireEvent.click(screen.getByRole('button', { name: /^Colonia/ }));
    expect(await screen.findByRole('option', { name: /Centro/ })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Buscar colonia' }), {
      target: { value: 'Centro & Sur' },
    });
    expect(screen.queryByRole('option', { name: /Centro/ })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('option', { name: /Centro/ }));
    expect(screen.getByLabelText('Código postal')).toHaveValue('03400');
    expect(onChange).toHaveBeenLastCalledWith(address);
    expect(requestedPaths()).toEqual([
      `${apiRoot}/estados`,
      `${apiRoot}/estados/07/municipios`,
      `${apiRoot}/asentamientos`,
      `${apiRoot}/asentamientos`,
    ]);
    const [url, init] = request.mock.lastCall ?? [];
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toMatchObject({
      cEstado: '07',
      municipioId: municipio.id,
      search: 'Centro & Sur',
    });
    expect(init?.headers).not.toHaveProperty('Authorization');
    expect(init?.headers).not.toHaveProperty('X-Tenant-Id');
  });

  it('disables editing and announces a provided validation error', () => {
    renderLookup({ defaultCp: '03400', disabled: true, error: 'Revisa el código postal' });

    const input = screen.getByLabelText('Código postal');
    expect(input).toBeDisabled();
    expect(input).toBeInvalid();
    expect(input).toHaveAccessibleDescription('Revisa el código postal');
    expect(screen.getByRole('alert')).toHaveTextContent('Revisa el código postal');
    expect(screen.getByRole('button', { name: 'No sé mi código postal' })).toBeDisabled();
    expect(request).not.toHaveBeenCalled();
  });

  it('shows a lookup error without treating a service failure as an unknown postal code', async () => {
    respond('/cp/03400', { error: 'Unavailable' }, 503);
    renderLookup({ defaultCp: '03400' });

    expect(await screen.findByRole('alert')).toHaveTextContent(/no pudimos consultar/i);
    expect(screen.queryByRole('button', { name: 'Escribir colonia' })).not.toBeInTheDocument();
  });
});
