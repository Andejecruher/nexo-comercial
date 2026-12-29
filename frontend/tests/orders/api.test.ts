import { describe, expect, it, vi, beforeEach } from 'vitest';
import { apiClient } from '@/lib/shared/api-client';
import { cents, money, ordersApi } from '@/lib/orders/api';

vi.mock('@/lib/shared/api-client', () => ({ apiClient: { get: vi.fn(), post: vi.fn() } }));

describe('Pedidos: contrato comercial', () => {
  beforeEach(() => vi.clearAllMocks());

  it('filtra pedidos y desenvuelve la respuesta', async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      ok: true,
      data: { success: true, data: [{ id: '1' }] },
    });
    await expect(ordersApi.list('pending', 100)).resolves.toEqual([{ id: '1' }]);
    expect(apiClient.get).toHaveBeenCalledWith(
      '/commerce/orders?limit=100&offset=100&status=pending',
    );
  });

  it('envía productos y cantidades sin precios al crear', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      ok: true,
      data: { success: true, data: { id: '1' } },
    });
    const body = { contactId: 'c', items: [{ productId: 'p', quantity: 2 }] };
    await ordersApi.create(body);
    expect(apiClient.post).toHaveBeenCalledWith('/commerce/orders', body);
    await ordersApi.cancel('1');
    expect(apiClient.post).toHaveBeenCalledWith('/commerce/orders/1/cancel', {});
  });

  it('propaga conflictos del servidor', async () => {
    vi.mocked(apiClient.post).mockResolvedValue({
      ok: false,
      status: 409,
      message: 'Stock insuficiente',
    });
    await expect(ordersApi.create({ contactId: 'c', items: [] })).rejects.toThrow(
      'Stock insuficiente',
    );
  });

  it('calcula importes grandes sin perder centavos', () => {
    expect(money(cents('999999999999.99') * BigInt(2147483647))).toBe(
      '2,147,483,646,999,978,525,163.53',
    );
    expect(money(cents('2.14748364699997852516353e+21'))).toBe('2,147,483,646,999,978,525,163.53');
    expect(money(cents('0.1') + cents('0.20'))).toBe('0.30');
  });
});
