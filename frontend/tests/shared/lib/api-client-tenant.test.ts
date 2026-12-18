import { apiClient } from '@/lib/shared/api-client';
import { ACTIVE_TENANT_STORAGE_KEY, TENANT_ERROR_EVENT } from '@/lib/shared/tenant-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = 'user-1';
const TENANT_ID = '11111111-1111-4111-8111-111111111111';

function seedSession(tenantId: string | undefined = TENANT_ID): void {
  localStorage.setItem('vc_access_token', 'synthetic-token');
  localStorage.setItem(
    'vc_user',
    JSON.stringify({
      id: USER_ID,
      email: 'user@example.com',
      fullName: 'User',
      roles: ['OPERADOR_CHAT'],
      isActive: true,
    }),
  );
  if (tenantId) {
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, JSON.stringify({ userId: USER_ID, tenantId }));
  }
}

function headerValue(headers: HeadersInit | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) {
    const match = headers.find(([key]) => key.toLowerCase() === name.toLowerCase());
    return match?.[1];
  }
  return headers[name];
}

function stubFetch(response: Response = new Response(JSON.stringify({ ok: true }))) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('apiClient tenant header', () => {
  beforeEach(() => {
    localStorage.clear();
    seedSession();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends X-Tenant-Id on authenticated requests', async () => {
    const fetchMock = stubFetch();

    await apiClient.get('/conversations');

    expect(headerValue(fetchMock.mock.calls[0]?.[1]?.headers, 'X-Tenant-Id')).toBe(TENANT_ID);
  });

  it('never sends X-Tenant-Id on public requests', async () => {
    const fetchMock = stubFetch();

    await apiClient.post(
      '/auth/login',
      { email: 'user@example.com', password: 'secret' },
      { skipAuth: true },
    );

    expect(headerValue(fetchMock.mock.calls[0]?.[1]?.headers, 'X-Tenant-Id')).toBeUndefined();
  });

  it('honors skipTenant for platform-level endpoints', async () => {
    const fetchMock = stubFetch();

    await apiClient.get('/tenants', { skipTenant: true });

    expect(headerValue(fetchMock.mock.calls[0]?.[1]?.headers, 'X-Tenant-Id')).toBeUndefined();
  });

  it('omits the header when the stored tenant belongs to another user', async () => {
    localStorage.setItem(
      ACTIVE_TENANT_STORAGE_KEY,
      JSON.stringify({ userId: 'someone-else', tenantId: TENANT_ID }),
    );
    const fetchMock = stubFetch();

    await apiClient.get('/conversations');

    expect(headerValue(fetchMock.mock.calls[0]?.[1]?.headers, 'X-Tenant-Id')).toBeUndefined();
  });

  it('surfaces tenant failures as a recoverable event', async () => {
    stubFetch(
      new Response(JSON.stringify({ code: 'TENANT_ACCESS_DENIED', message: 'Sin acceso' }), {
        status: 403,
      }),
    );
    const events: unknown[] = [];
    const listener = (event: Event) => {
      events.push(event instanceof CustomEvent ? event.detail : undefined);
    };
    window.addEventListener(TENANT_ERROR_EVENT, listener);

    const response = await apiClient.get('/conversations');
    window.removeEventListener(TENANT_ERROR_EVENT, listener);

    expect(response).toEqual({ ok: false, status: 403, message: 'Sin acceso' });
    expect(events).toEqual([{ code: 'TENANT_ACCESS_DENIED', message: 'Sin acceso', status: 403 }]);
  });

  it('does not surface non-tenant failures', async () => {
    stubFetch(
      new Response(JSON.stringify({ code: 'FORBIDDEN', message: 'Nope' }), { status: 403 }),
    );
    const events: unknown[] = [];
    const listener = (event: Event) => {
      events.push(event instanceof CustomEvent ? event.detail : undefined);
    };
    window.addEventListener(TENANT_ERROR_EVENT, listener);

    await apiClient.get('/conversations');
    window.removeEventListener(TENANT_ERROR_EVENT, listener);

    expect(events).toHaveLength(0);
  });
});
