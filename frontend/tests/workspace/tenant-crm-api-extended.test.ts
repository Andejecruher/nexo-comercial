import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assignCrmTag,
  bulkCrmTags,
  deactivateCrmDepartment,
  getCrmContact,
  removeCrmTag,
  updateCrmContact,
  updateCrmTag,
} from '@/lib/shared/tenant-crm-api';

const mockGet = vi.hoisted(() => vi.fn());
const mockPost = vi.hoisted(() => vi.fn());
const mockPatch = vi.hoisted(() => vi.fn());
const mockDelete = vi.hoisted(() => vi.fn());

vi.mock('@/lib/shared/api-client', () => ({
  apiClient: { get: mockGet, post: mockPost, patch: mockPatch, delete: mockDelete },
}));

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockPatch.mockReset();
  mockDelete.mockReset();
});

describe('tenant CRM extended client', () => {
  it('reads and updates a contact inside the tenant path', async () => {
    mockGet.mockResolvedValue({ ok: true, data: { citizen: { id: 'c-1' } } });
    mockPatch.mockResolvedValue({ ok: true, data: { citizen: { id: 'c-1', name: 'Ana' } } });

    const found = await getCrmContact('tenant-a', 'c-1');
    expect(found.id).toBe('c-1');
    expect(mockGet.mock.calls[0][0]).toBe('/tenant/crm/contacts/c-1');
    expect(mockGet.mock.calls[0][1].headers).toEqual({ 'X-Tenant-ID': 'tenant-a' });

    await updateCrmContact('tenant-a', 'c-1', { name: 'Ana' });
    expect(mockPatch.mock.calls[0][0]).toBe('/tenant/crm/contacts/c-1');
    expect(mockPatch.mock.calls[0][1]).toEqual({ name: 'Ana' });
  });

  it('assigns, removes and bulk-assigns tags with the tenant header', async () => {
    mockPost.mockResolvedValue({ ok: true, data: { assigned: true } });
    mockDelete.mockResolvedValue({ ok: true, data: { removed: true } });

    await assignCrmTag('tenant-a', 'c-1', 't-1');
    expect(mockPost.mock.calls[0][0]).toBe('/tenant/crm/contacts/c-1/tags/t-1');
    expect(mockPost.mock.calls[0][2].headers).toEqual({ 'X-Tenant-ID': 'tenant-a' });

    await removeCrmTag('tenant-a', 'c-1', 't-1');
    expect(mockDelete.mock.calls[0][0]).toBe('/tenant/crm/contacts/c-1/tags/t-1');

    await bulkCrmTags('tenant-a', { citizenIds: ['c-1'], tagIds: ['t-1'], operation: 'assign' });
    expect(mockPost.mock.calls[1][0]).toBe('/tenant/crm/contacts/bulk-tags');
  });

  it('updates tags and deactivates departments inside the tenant path', async () => {
    mockPatch.mockResolvedValue({ ok: true, data: { tag: { id: 't-1', name: 'Nuevo' } } });
    mockPost.mockResolvedValue({ ok: true, data: { department: { id: 'd-1' } } });

    await updateCrmTag('tenant-a', 't-1', { name: 'Nuevo' });
    expect(mockPatch.mock.calls[0][0]).toBe('/tenant/crm/tags/t-1');

    await deactivateCrmDepartment('tenant-a', 'd-1');
    expect(mockPost.mock.calls[0][0]).toBe('/tenant/crm/departments/d-1/deactivate');
  });
});
