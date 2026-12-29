import { apiClient } from '@/lib/shared/api-client';

export type Product = {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  price: string;
  cost: string;
  stock: number;
  trackInventory: boolean;
  customFields: Record<string, unknown>;
};
export type Movement = {
  id: string;
  delta: number;
  reason: string;
  notes: string | null;
  createdAt: string;
};
type Envelope<T> = { success: true; data: T };
export async function commerce<T>(
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
  body?: unknown,
): Promise<T> {
  const url = `/commerce${path}`;
  const result =
    method === 'GET'
      ? await apiClient.get<Envelope<T>>(url)
      : method === 'POST'
        ? await apiClient.post<Envelope<T>>(url, body)
        : method === 'PATCH'
          ? await apiClient.patch<Envelope<T>>(url, body)
          : await apiClient.delete<Envelope<T>>(url);
  if (!result.ok) throw new Error(result.message);
  return result.data.data;
}
