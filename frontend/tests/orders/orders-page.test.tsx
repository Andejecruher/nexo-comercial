import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OrdersPage } from '@/components/orders/orders-page';
import { ordersApi } from '@/lib/orders/api';
import type * as OrdersModule from '@/lib/orders/api';

vi.mock('@/lib/orders/api', async (importOriginal) => {
  const actual = await importOriginal<typeof OrdersModule>();
  return {
    ...actual,
    ordersApi: {
      list: vi.fn(),
      contacts: vi.fn(),
      products: vi.fn(),
      create: vi.fn(),
      createContact: vi.fn(),
      detail: vi.fn(),
      cancel: vi.fn(),
      product: vi.fn(),
    },
  };
});

describe('Pedidos', () => {
  it('crea un pedido con contacto, producto y cantidad válida', async () => {
    vi.mocked(ordersApi.list).mockResolvedValue([]);
    vi.mocked(ordersApi.contacts).mockResolvedValue([{ id: 'c', name: 'Ana' }]);
    vi.mocked(ordersApi.products).mockResolvedValue([
      { id: 'p', name: 'Caja', sku: 'C1', price: '10.25', stock: 3, trackInventory: true },
    ]);
    vi.mocked(ordersApi.create).mockResolvedValue(
      {} as Awaited<ReturnType<typeof ordersApi.create>>,
    );
    render(<OrdersPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo pedido' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ana' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Agregar' }));
    const quantity = screen.getByLabelText('Cantidad');
    fireEvent.change(quantity, { target: { value: '4' } });
    expect(screen.getByRole('button', { name: 'Crear pedido' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('cantidad entera disponible');
    fireEvent.change(quantity, { target: { value: '2' } });
    expect(screen.getByText('Total estimado: 20.50')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Crear pedido' }));
    await waitFor(() =>
      expect(ordersApi.create).toHaveBeenCalledWith({
        contactId: 'c',
        items: [{ productId: 'p', quantity: 2 }],
      }),
    );
  });
});
