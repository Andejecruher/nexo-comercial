import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canManageCatalog,
  canPublishCatalog,
  canReadCatalog,
  isCatalogAvailable,
  listCatalogItems,
  setCatalogVariants,
  transitionCatalogItem,
  updateCatalogImage,
  uploadCatalogImage,
} from '@/lib/shared/tenant-catalog-api';

const mockGet = vi.hoisted(() => vi.fn());
const mockPost = vi.hoisted(() => vi.fn());
const mockPut = vi.hoisted(() => vi.fn());
const mockPatch = vi.hoisted(() => vi.fn());
const mockDelete = vi.hoisted(() => vi.fn());

vi.mock('@/lib/shared/api-client', () => ({
  apiClient: { get: mockGet, post: mockPost, put: mockPut, patch: mockPatch, delete: mockDelete },
}));

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockPut.mockReset();
  mockPatch.mockReset();
  mockDelete.mockReset();
});

const capabilities = {
  crm: false,
  tickets: false,
  campaigns: false,
  templates: false,
  messagingRead: false,
  messagingInbound: false,
  messagingOutbound: false,
  messagingMedia: false,
  messagingRealtime: false,
  aiExecution: false,
  inventory: false,
  catalog: true,
} as const;

describe('tenant catalog client', () => {
  it('gates on the catalog capability and specific permissions', () => {
    expect(isCatalogAvailable(capabilities)).toBe(true);
    expect(isCatalogAvailable({ ...capabilities, catalog: false })).toBe(false);
    expect(canReadCatalog({ permissions: ['tenant.catalog.read'] })).toBe(true);
    expect(canManageCatalog({ permissions: ['tenant.catalog.read'] })).toBe(false);
    expect(canPublishCatalog({ permissions: ['tenant.catalog.manage'] })).toBe(false);
    expect(
      canPublishCatalog({
        permissions: ['tenant.catalog.read', 'tenant.catalog.manage', 'tenant.catalog.publish'],
      }),
    ).toBe(true);
  });

  it('forwards the selected tenant header and filters on list', async () => {
    mockGet.mockResolvedValue({ ok: true, data: { items: [], meta: { total: 0 } } });
    await listCatalogItems('tenant-a', { status: 'draft', search: 'agua', page: 2, limit: 10 });
    expect(mockGet).toHaveBeenCalledWith(
      '/tenant/catalog/items?status=draft&search=agua&page=2&limit=10',
      { headers: { 'X-Tenant-ID': 'tenant-a' }, signal: undefined },
    );
  });

  it('sends prices as exact strings and never converts to float', async () => {
    mockPut.mockResolvedValue({ ok: true, data: { id: 'item-1' } });
    await setCatalogVariants('tenant-a', 'item-1', [
      { variantId: 'variant-1', priceMinor: '129900', isPublished: true },
      { variantId: 'variant-2', priceMinor: null },
    ]);
    expect(mockPut).toHaveBeenCalledWith(
      '/tenant/catalog/items/item-1/variants',
      {
        variants: [
          { variantId: 'variant-1', priceMinor: '129900', isPublished: true },
          { variantId: 'variant-2', priceMinor: null },
        ],
      },
      { headers: { 'X-Tenant-ID': 'tenant-a' } },
    );
  });

  it('uses dedicated publish/unpublish/archive transitions', async () => {
    mockPost.mockResolvedValue({ ok: true, data: { id: 'item-1' } });
    await transitionCatalogItem('tenant-a', 'item-1', 'publish');
    await transitionCatalogItem('tenant-a', 'item-1', 'unpublish');
    await transitionCatalogItem('tenant-a', 'item-1', 'archive');
    expect(mockPost.mock.calls.map((call) => call[0])).toEqual([
      '/tenant/catalog/items/item-1/publish',
      '/tenant/catalog/items/item-1/unpublish',
      '/tenant/catalog/items/item-1/archive',
    ]);
  });

  it('uploads images as multipart form data with the tenant header', async () => {
    mockPost.mockResolvedValue({ ok: true, data: { id: 'image-1' } });
    const file = new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' });
    await uploadCatalogImage('tenant-a', 'item-1', file);
    const [path, body, options] = mockPost.mock.calls[0] as [
      string,
      FormData,
      { headers: Record<string, string> },
    ];
    expect(path).toBe('/tenant/catalog/items/item-1/images');
    expect(body).toBeInstanceOf(FormData);
    expect((body.get('image') as File).name).toBe('photo.png');
    expect(options.headers).toEqual({ 'X-Tenant-ID': 'tenant-a' });
  });

  it('updates image order and primary flag through the tenant-scoped route', async () => {
    mockPatch.mockResolvedValue({ ok: true, data: { id: 'image-1' } });
    await updateCatalogImage('tenant-a', 'item-1', 'image-1', { isPrimary: true, sortOrder: 0 });
    expect(mockPatch).toHaveBeenCalledWith(
      '/tenant/catalog/items/item-1/images/image-1',
      { isPrimary: true, sortOrder: 0 },
      { headers: { 'X-Tenant-ID': 'tenant-a' } },
    );
  });
});
