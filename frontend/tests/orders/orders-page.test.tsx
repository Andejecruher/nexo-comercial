import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OrdersPage } from '@/components/orders/orders-page';
import { OrderContactDialog } from '@/components/orders/OrderContactDialog';
import { ordersApi } from '@/lib/orders/api';
import type * as OrdersModule from '@/lib/orders/api';
import type * as TenantModule from '@/hooks/shared/useTenant';

vi.mock('@/hooks/shared/useTenant', async (importOriginal) => {
  const actual = await importOriginal<typeof TenantModule>();
  return {
    ...actual,
    useOptionalTenant: () => ({ activeTenant: { tenant: { id: 'tenant-1' } } }),
  };
});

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
      contact: vi.fn(),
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

  it('abre el detalle de pedido con productos y estado reales', async () => {
    const order = {
      id: 'order-12345678',
      status: 'pending' as const,
      subtotal: '10.25',
      tax: '0.00',
      total: '10.25',
      notes: 'Entregar por la tarde',
      createdAt: '2026-10-01T12:00:00.000Z',
      contact: { id: 'contact-1', name: 'Ana Ruiz' },
    };
    vi.mocked(ordersApi.list).mockResolvedValue([order]);
    vi.mocked(ordersApi.detail).mockResolvedValue({
      ...order,
      items: [
        {
          id: 'line-1',
          productId: 'product-1',
          quantity: 1,
          unitPrice: '10.25',
          lineTotal: '10.25',
          product: { id: 'product-1', name: 'Caja térmica', sku: 'CT-1' },
        },
      ],
    });

    render(<OrdersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ver detalle' }));

    expect(await screen.findByText('Caja térmica')).toBeInTheDocument();
    expect(screen.getByText('Entregar por la tarde')).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByText('Pendiente')).toBeInTheDocument();
  });

  it('muestra contacto y ofrece copiar el teléfono y abrir WhatsApp', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    vi.mocked(ordersApi.contact).mockResolvedValue({
      id: 'contact-1',
      name: 'Ana Ruiz',
      phone: '+52 33 1234 5678',
      email: 'ana@example.com',
      customFields: { empresa: 'Nexo' },
    });

    render(<OrderContactDialog contactId="contact-1" open onOpenChange={vi.fn()} />);

    expect(await screen.findByText('ana@example.com')).toBeInTheDocument();
    expect(screen.getByText('Nexo')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /WhatsApp/ })).toHaveAttribute(
      'href',
      'https://wa.me/523312345678',
    );
    fireEvent.click(screen.getByRole('button', { name: /Copiar teléfono/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('+52 33 1234 5678'));
    expect(screen.getByRole('status')).toHaveTextContent('Teléfono copiado');
  });
});
