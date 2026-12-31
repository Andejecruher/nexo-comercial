import { expect, it, vi, afterEach } from 'vitest';
import { apiClient } from '@/lib/shared/api-client';
import { authStorage } from '@/lib/shared/auth-storage';
import * as tenant from '@/lib/shared/tenant-storage';

afterEach(() => vi.unstubAllGlobals());
it('envía bytes con autenticación y tenant sin serializarlos', async () => {
  vi.spyOn(authStorage, 'getAccessToken').mockReturnValue('token');
  vi.spyOn(authStorage, 'getUser').mockReturnValue({ id: 'u' } as ReturnType<
    typeof authStorage.getUser
  >);
  vi.spyOn(tenant, 'resolveActiveTenantId').mockReturnValue('tenant');
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 201 }));
  vi.stubGlobal('fetch', fetchMock);
  const file = new File(['bytes'], 'nota.txt', { type: 'text/plain' });
  await apiClient.post('/upload', file, { headers: { 'Content-Type': 'text/plain' } });
  const init = fetchMock.mock.calls[0][1];
  expect(init.body).toBe(file);
  expect(init.headers).toMatchObject({
    Authorization: 'Bearer token',
    'X-Tenant-Id': 'tenant',
    'Content-Type': 'text/plain',
  });
});
it('recibe descarga binaria de un POST autenticado', async () => {
  vi.spyOn(authStorage, 'getAccessToken').mockReturnValue('token');
  const fetchMock = vi.fn().mockResolvedValue(new Response('csv', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const result = await apiClient.postBlob('/export', { q: 'a' });
  expect(result.ok && result.data).toBeInstanceOf(Blob);
  expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer token');
  expect(fetchMock.mock.calls[0][1].body).toBe('{"q":"a"}');
});
