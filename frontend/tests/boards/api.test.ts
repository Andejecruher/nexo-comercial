import { describe, expect, it, vi } from 'vitest';
import { boardsApi, operators, requiredMissing, type Column } from '@/lib/boards/api';
import { apiClient } from '@/lib/shared/api-client';
vi.mock('@/lib/shared/api-client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
const column = (type: Column['type'], id: string, isRequired = true): Column => ({
  id,
  name: id,
  type,
  isRequired,
  position: 0,
  config: {},
});
describe('tableros', () => {
  it('valida obligatorios sin rechazar false ni cero', () => {
    expect(
      requiredMissing([column('boolean', 'a'), column('number', 'b'), column('text', 'c')], {
        a: false,
        b: 0,
        c: '',
      }),
    ).toEqual(['c']);
  });
  it('ofrece operadores apropiados al tipo', () => {
    expect(operators('text')).toContain('contains');
    expect(operators('date')).toContain('gte');
    expect(operators('status')).toEqual(['eq', 'neq']);
  });
  it('envía filtros y solicita relaciones expandidas', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      ok: true,
      data: { success: true, data: { items: [], total: 0 } },
    });
    await boardsApi.search(
      'board',
      'consulta',
      [{ column_id: 'column', operator: 'eq', value: false }],
      50,
    );
    expect(apiClient.post).toHaveBeenCalledWith('/commerce/boards/board/items/search', {
      q: 'consulta',
      filters: [{ column_id: 'column', operator: 'eq', value: false }],
      offset: 50,
      limit: 50,
      expand_relations: true,
    });
  });
  it('crea tableros con icono mediante el endpoint actual', async () => {
    const board = { id: 'board-1', name: 'Ventas', description: 'Pipeline', icon: 'briefcase' };
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      ok: true,
      data: { success: true, data: board },
    });

    await expect(boardsApi.create('Ventas', 'Pipeline', 'briefcase')).resolves.toEqual(board);
    expect(apiClient.post).toHaveBeenCalledWith('/commerce/boards', {
      name: 'Ventas',
      description: 'Pipeline',
      icon: 'briefcase',
    });
  });
  it('actualiza columnas y conserva el orden enviado al endpoint existente', async () => {
    vi.mocked(apiClient.patch)
      .mockResolvedValueOnce({
        ok: true,
        data: {
          success: true,
          data: {
            ...column('status', 'col-status'),
            name: 'Estado',
            config: { options: [{ label: 'Pendiente', color: '#711b2c' }] },
          },
        },
      })
      .mockResolvedValueOnce({ ok: true, data: { success: true, data: [] } });

    await boardsApi.updateColumn('board-1', 'col-status', {
      name: 'Estado',
      type: 'status',
      config: { options: [{ label: 'Pendiente', color: '#711b2c' }] },
      isRequired: true,
    });
    await boardsApi.reorderColumns('board-1', ['col-status', 'col-title']);

    expect(apiClient.patch).toHaveBeenNthCalledWith(
      1,
      '/commerce/boards/board-1/columns/col-status',
      {
        name: 'Estado',
        type: 'status',
        config: { options: [{ label: 'Pendiente', color: '#711b2c' }] },
        isRequired: true,
      },
    );
    expect(apiClient.patch).toHaveBeenNthCalledWith(2, '/commerce/boards/board-1/columns/reorder', {
      columnIds: ['col-status', 'col-title'],
    });
  });
  it('propaga errores del servidor', async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      ok: false,
      status: 400,
      message: 'Error de validación',
    });
    await expect(boardsApi.list()).rejects.toThrow('Error de validación');
  });
});
