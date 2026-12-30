import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Inventory } from '@/components/inventory/Inventory';
import { commerce } from '@/lib/inventory/api';

vi.mock('@/lib/inventory/api', () => ({ commerce: vi.fn() }));
const product = {
  id: 'p1',
  name: 'Café',
  sku: 'CAFE',
  description: null,
  price: '12.50',
  cost: '3.00',
  stock: 5,
  trackInventory: true,
  customFields: { origen: 'Sur', nested: { a: 1 }, categoria: 'Bebidas' },
};
describe('Inventario', () => {
  beforeEach(() => {
    vi.mocked(commerce).mockReset();
    vi.mocked(commerce).mockImplementation(async (path) =>
      path.includes('movements') ? [] : [product],
    );
  });
  it('busca en el servidor y muestra producto y existencia', async () => {
    render(<Inventory />);
    expect(await screen.findByText('Café')).toBeInTheDocument();
    expect(screen.getByText('5 disponibles')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Buscar productos'), { target: { value: 'Sur' } });
    await waitFor(() =>
      expect(commerce).toHaveBeenCalledWith('/products?q=Sur&limit=100&offset=0'),
    );
  });
  it('crea un servicio sin existencias aunque se hayan capturado antes', async () => {
    render(<Inventory />);
    await screen.findByText('Café');
    fireEvent.click(screen.getByRole('button', { name: 'Agregar producto' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Entrega' } });
    fireEvent.change(within(dialog).getByLabelText('SKU'), { target: { value: 'ENVIO' } });
    fireEvent.change(within(dialog).getByLabelText('Precio'), { target: { value: '20' } });
    fireEvent.change(within(dialog).getByLabelText('Existencia inicial'), {
      target: { value: '10' },
    });
    fireEvent.click(within(dialog).getByLabelText('Controlar existencias'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() =>
      expect(commerce).toHaveBeenCalledWith(
        '/products',
        'POST',
        expect.objectContaining({ name: 'Entrega', stock: 0, trackInventory: false }),
      ),
    );
  });
  it('conserva campos personalizados complejos al editar', async () => {
    render(<Inventory />);
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Más acciones para Café' }), {
      key: 'Enter',
      code: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Editar' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nombre'), { target: { value: 'Café nuevo' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar' }));
    await waitFor(() =>
      expect(commerce).toHaveBeenCalledWith(
        '/products/p1',
        'PATCH',
        expect.objectContaining({
          name: 'Café nuevo',
          customFields: { origen: 'Sur', nested: { a: 1 }, categoria: 'Bebidas' },
        }),
      ),
    );
  });
  it('muestra los campos restantes desde el popover', async () => {
    render(<Inventory />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Ver 1 campo personalizado más de Café' }),
    );
    expect(await screen.findByText('categoria')).toBeInTheDocument();
    expect(screen.getByText('Bebidas')).toBeInTheDocument();
  });
  it('abre la ficha lateral con los movimientos del producto', async () => {
    render(<Inventory />);
    fireEvent.click(await screen.findByRole('button', { name: 'Café' }));
    expect(await screen.findByRole('heading', { name: 'Café' })).toBeInTheDocument();
    expect(screen.getByText('Historial de movimientos')).toBeInTheDocument();
  });
  it('archiva producto solo después de confirmar', async () => {
    render(<Inventory />);
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Más acciones para Café' }), {
      key: 'Enter',
      code: 'Enter',
    });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Archivar producto' }));
    const confirmation = screen.getByRole('alertdialog');
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Archivar producto' }));
    await waitFor(() => expect(commerce).toHaveBeenCalledWith('/products/p1', 'DELETE'));
  });
  it('envía un ajuste y presenta errores del servidor', async () => {
    vi.mocked(commerce).mockImplementation(async (path, method) => {
      if (path.includes('adjust-stock') && method === 'POST')
        throw new Error('Existencias insuficientes');
      return path.includes('movements') ? [] : [product];
    });
    render(<Inventory />);
    fireEvent.click(await screen.findByRole('button', { name: '± Stock' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Cantidad'), { target: { value: '2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Guardar ajuste' }));
    await waitFor(() =>
      expect(commerce).toHaveBeenCalledWith('/products/p1/adjust-stock', 'POST', {
        delta: 2,
        reason: 'restock',
      }),
    );
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Existencias insuficientes');
  });
});
