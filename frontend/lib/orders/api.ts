import { apiClient } from '@/lib/shared/api-client';

export type Status = 'draft' | 'pending' | 'paid' | 'shipped' | 'completed' | 'cancelled';
export type Contact = { id: string; name: string; email?: string | null };
export type ContactDetail = Contact & {
  phone?: string | null;
  customFields?: Record<string, unknown>;
};
export type Product = {
  id: string;
  name: string;
  sku: string;
  price: string;
  stock: number;
  trackInventory: boolean;
};
export type OrderBase = {
  id: string;
  status: Status;
  subtotal: string;
  tax: string;
  total: string;
  notes: string | null;
  createdAt: string;
};
export type Order = OrderBase & { contact: Pick<Contact, 'id' | 'name'> };
export type OrderItem = {
  id: string;
  productId: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
};
export type OrderWrite = OrderBase & { items: OrderItem[] };
export type OrderDetail = Order & {
  items: (OrderItem & {
    id: string;
    quantity: number;
    unitPrice: string;
    lineTotal: string;
    product: Pick<Product, 'id' | 'name' | 'sku'>;
  })[];
};
type Envelope<T> = { success: true; data: T };
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response =
    body === undefined
      ? await apiClient.get<Envelope<T>>(`/commerce${path}`)
      : await apiClient.post<Envelope<T>>(`/commerce${path}`, body);
  if (!response.ok) throw new Error(response.message);
  return response.data.data;
}
export const ordersApi = {
  list: (status: string, offset = 0) =>
    request<Order[]>(
      `/orders?limit=100&offset=${offset}${status ? `&status=${encodeURIComponent(status)}` : ''}`,
    ),
  detail: (id: string) => request<OrderDetail>(`/orders/${encodeURIComponent(id)}`),
  contact: (id: string) => request<ContactDetail>(`/contacts/${encodeURIComponent(id)}`),
  contacts: (q: string) => request<Contact[]>(`/contacts?limit=100&q=${encodeURIComponent(q)}`),
  product: (id: string) => request<Product>(`/products/${encodeURIComponent(id)}`),
  products: (q: string) => request<Product[]>(`/products?limit=100&q=${encodeURIComponent(q)}`),
  createContact: (name: string) => request<Contact>('/contacts', { name }),
  create: (body: {
    contactId: string;
    items: { productId: string; quantity: number }[];
    notes?: string;
  }) => request<OrderWrite>('/orders', body),
  cancel: (id: string) => request<OrderWrite>(`/orders/${encodeURIComponent(id)}/cancel`, {}),
};
export function cents(price: string): bigint {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(price);
  if (!match) throw new Error('Importe inválido');
  const fraction = match[2] ?? '';
  const digits = BigInt(match[1] + fraction);
  const scale = Number(match[3] ?? '0') - fraction.length + 2;
  return scale >= 0
    ? digits * BigInt('1' + '0'.repeat(scale))
    : digits / BigInt('1' + '0'.repeat(-scale));
}
export function money(value: bigint): string {
  const whole = value / BigInt(100);
  const fraction = (value % BigInt(100)).toString().padStart(2, '0');
  return `${new Intl.NumberFormat('es-MX').format(whole)}.${fraction}`;
}
