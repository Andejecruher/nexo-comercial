import { describe, expect, it, vi } from 'vitest';
import { boardsApi, type BoardApiError, requiredMissing, type Column } from '@/lib/boards/api';
import { apiClient } from '@/lib/shared/api-client';
vi.mock('@/lib/shared/api-client', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    getBlob: vi.fn(),
    postBlob: vi.fn(),
  },
}));
const column = (type: Column['type'], key: string): Column => ({
  id: key,
  key,
  name: key,
  type,
  isRequired: true,
  isConfidential: false,
  position: 0,
  config: {},
});
describe('API de tableros', () => {
  it('valida por key sin rechazar false ni cero', () =>
    expect(
      requiredMissing([column('boolean', 'a'), column('number', 'b'), column('string', 'c')], {
        a: false,
        b: 0,
        c: '',
      }),
    ).toEqual(['c']));
  it('envía consulta y señal de cancelación', async () => {
    const signal = new AbortController().signal;
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      ok: true,
      data: { success: true, data: { items: [], total: 0, included: {} } },
    });
    await boardsApi.search('b', { q: 'prueba', page: 1, pageSize: 20 }, signal);
    expect(apiClient.post).toHaveBeenCalledWith(
      '/commerce/boards/b/items/search',
      { q: 'prueba', page: 1, pageSize: 20 },
      { signal },
    );
  });
  it('conserva el código HTTP de conflictos', async () => {
    vi.mocked(apiClient.patch).mockResolvedValueOnce({
      ok: false,
      status: 409,
      message: 'La vista cambió en otra sesión',
    });
    await expect(boardsApi.updateView('b', 'v', { expectedRevision: 1 })).rejects.toMatchObject({
      status: 409,
      message: 'La vista cambió en otra sesión',
    } satisfies Partial<BoardApiError>);
  });
  it('envía revisión y operación al desvincular', async () => {
    vi.mocked(apiClient.delete).mockResolvedValueOnce({
      ok: true,
      data: { success: true, data: { revision: 2 } },
    });
    await boardsApi.removeFile('b', 'i', 'c', 'f', 1, 'unlink');
    expect(apiClient.delete).toHaveBeenCalledWith('/commerce/boards/b/items/i/files/c/f', {
      body: { expectedRevision: 1, operation: 'unlink' },
    });
  });
});
