import { afterEach, expect, it, vi } from 'vitest';

import { SaasClient } from '@/features/saas/client';
import { logoutStatePrefix } from '@/features/saas/logout-state';

const original = '20000000-0000-4000-8000-000000000004';
const independent = '20000000-0000-4000-8000-000000000005';
const user = '10000000-0000-4000-8000-000000000004';
const companyA = '30000000-0000-4000-8000-000000000001';
const companyB = '30000000-0000-4000-8000-000000000002';
const logoutPath = '/auth/logout/' + original;
const credential = 'test-only-access';
const session = (id: string, accessToken: string) =>
  Response.json({ sessionId: id, accessToken, userId: user });
const success = () => new Response(undefined, { status: 204 });

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stubSession(revoke: (init?: RequestInit) => Promise<Response>) {
  const transport = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/auth/login') || url.endsWith('/auth/refresh'))
      return session(original, credential);
    if (url.endsWith('/tenants')) return Response.json([{ id: companyA }]);
    if (url.endsWith(logoutPath)) return revoke(init);
    throw new Error('Unexpected fixture request: ' + url);
  });
  vi.stubGlobal('fetch', transport);
  return transport;
}

it('confirming the first logout invalidates private state and does not send another request', async () => {
  const revoke = vi.fn(async () => success());
  stubSession(revoke);
  const api = new SaasClient();
  await api.restore();
  const scope = api.gate.select(companyA);
  await api.logout();
  await api.logout();
  expect(api.observeLogout()).toBe(false);
  expect(scope?.signal.aborted).toBe(true);
  expect(revoke).toHaveBeenCalledTimes(1);
});

it.each([500, 503, 200])(
  'after response %s, retry really calls revocation with the original id and no access credential',
  async (status) => {
    const revoke = vi
      .fn<(init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(undefined, { status }))
      .mockImplementationOnce(async () => success());
    const transport = stubSession(revoke);
    const api = new SaasClient();
    await api.restore();
    const scope = api.gate.select(companyA);
    await expect(api.logout()).rejects.toMatchObject({ code: 'logout_failed', status });
    expect(api.observeLogout()).toBe(true);
    expect(scope?.signal.aborted).toBe(true);
    expect(localStorage.getItem(logoutStatePrefix + original)).toBe('pending');
    expect(JSON.stringify(localStorage)).not.toContain(credential);
    expect(JSON.stringify(sessionStorage)).not.toContain(credential);
    await expect(api.request('/contacts', {}, scope)).rejects.toMatchObject({
      code: 'logout_pending',
    });
    await expect(api.login('new@example.test', 'fixture')).rejects.toMatchObject({
      code: 'logout_pending',
    });
    await api.logout();
    expect(api.observeLogout()).toBe(false);
    expect(transport.mock.calls.filter(([url]) => url.endsWith(logoutPath))).toHaveLength(2);
    for (const [init] of revoke.mock.calls)
      expect(new Headers(init?.headers).has('Authorization')).toBe(false);
  },
);

it('retains retry on repeated server and transport errors, including after reload', async () => {
  const revoke = vi
    .fn<(init?: RequestInit) => Promise<Response>>()
    .mockRejectedValueOnce(new TypeError('Fixture offline'))
    .mockResolvedValueOnce(new Response(undefined, { status: 500 }))
    .mockImplementationOnce(async () => success());
  const transport = stubSession(revoke);
  const old = new SaasClient();
  await old.restore();
  await expect(old.logout()).rejects.toThrow('Fixture offline');
  await expect(old.logout()).rejects.toMatchObject({ status: 500 });
  const reopened = new SaasClient();
  await expect(reopened.restore()).rejects.toMatchObject({ code: 'logout_pending' });
  expect(transport.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'))).toHaveLength(1);
  await reopened.logout();
  expect(revoke).toHaveBeenCalledTimes(3);
  expect(reopened.observeLogout()).toBe(false);
});

it('does not restore after reopening if writing the original pending selector to local storage failed', async () => {
  const revoke = vi
    .fn<(init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(new Response(undefined, { status: 500 }))
    .mockImplementationOnce(async () => success());
  const transport = stubSession(revoke);
  const old = new SaasClient();
  await old.restore();
  const put = Storage.prototype.setItem;
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === logoutStatePrefix + original)
      throw new DOMException('Fixture store full', 'QuotaExceededError');
    put.call(this, key, value);
  });
  try {
    await expect(old.logout()).rejects.toMatchObject({ status: 500 });
  } finally {
    write.mockRestore();
  }
  expect(localStorage.getItem(logoutStatePrefix + original)).toBeNull();
  const reopened = new SaasClient();
  await expect(reopened.restore()).rejects.toMatchObject({ code: 'logout_pending' });
  expect(transport.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'))).toHaveLength(1);
  await reopened.logout();
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(reopened.observeLogout()).toBe(false);
});

it('unknown remote outcome on timeout is not acknowledged locally', async () => {
  vi.useFakeTimers();
  const revoke = vi
    .fn<(init?: RequestInit) => Promise<Response>>()
    .mockImplementationOnce(
      (init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Timeout', 'AbortError')),
          );
        }),
    )
    .mockImplementationOnce(async () => success());
  stubSession(revoke);
  const api = new SaasClient();
  await api.restore();
  const logout = expect(api.logout()).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(10_000);
  await logout;
  expect(api.observeLogout()).toBe(true);
  await api.logout();
  expect(revoke).toHaveBeenCalledTimes(2);
});

it('deduplicates concurrent local retries and accepts an idempotent 204', async () => {
  let settle: (value: Response) => void = () => {
    throw new Error('No revocation started');
  };
  const revoke = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        settle = resolve;
      }),
  );
  stubSession(revoke);
  const api = new SaasClient();
  await api.restore();
  const first = api.logout();
  const second = api.logout();
  expect(revoke).toHaveBeenCalledTimes(1);
  settle(success());
  await Promise.all([first, second]);
  expect(api.observeLogout()).toBe(false);
});

it('two tabs sharing one session block their tenant scopes without restoring company data', async () => {
  const revoke = vi
    .fn<(init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(new Response(undefined, { status: 500 }))
    .mockImplementationOnce(async () => success());
  const transport = stubSession(revoke);
  const first = new SaasClient();
  const onInvalid = vi.fn();
  const second = new SaasClient(onInvalid);
  await first.restore();
  await second.restore();
  const scopeA = first.gate.select(companyA);
  const scopeB = second.gate.select(companyB);
  await expect(first.logout()).rejects.toMatchObject({ status: 500 });
  expect(second.observeLogout()).toBe(true);
  expect(onInvalid).toHaveBeenCalledWith(true);
  await expect(second.request('/contacts', {}, scopeB)).rejects.toMatchObject({
    code: 'logout_pending',
  });
  expect(scopeA?.signal.aborted).toBe(true);
  expect(scopeB?.signal.aborted).toBe(true);
  expect(transport.mock.calls.filter(([url]) => url.endsWith('/contacts'))).toHaveLength(0);
  await second.logout();
  expect(revoke).toHaveBeenCalledTimes(2);
});

it('a logout response cannot change the identity or tenant of an independent signed-in tab', async () => {
  let settle: (value: Response) => void = () => {
    throw new Error('No revocation started');
  };
  const accounts: string[] = [];
  const transport = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/auth/refresh')) return session(original, credential);
    if (url.endsWith('/auth/login')) return session(independent, 'independent-credential');
    if (url.endsWith('/tenants')) return Response.json([{ id: companyB }]);
    if (url.endsWith(logoutPath))
      return new Promise<Response>((resolve) => {
        settle = resolve;
      });
    if (url.endsWith('/contacts')) {
      accounts.push(new Headers(init?.headers).get('Authorization') ?? '');
      return Response.json([]);
    }
    throw new Error('Unexpected fixture request');
  });
  vi.stubGlobal('fetch', transport);
  const old = new SaasClient();
  const current = new SaasClient();
  await old.restore();
  const signIn = current.login('other@example.test', 'fixture');
  const pending = old.logout();
  await signIn;
  const scope = current.gate.select(companyB);
  settle(success());
  await pending;
  await current.request('/contacts', {}, scope);
  expect(accounts).toEqual(['Bearer independent-credential']);
  expect(scope?.signal.aborted).toBe(false);
});

it('does not resume a late refresh or resend the old tenant request after failed logout', async () => {
  let release: (value: Response) => void = () => {
    throw new Error('No refresh started');
  };
  let announce: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    announce = resolve;
  });
  const writes = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/auth/login')) return session(original, credential);
      if (url.endsWith('/tenants')) return Response.json([{ id: companyA }]);
      if (url.endsWith('/auth/refresh'))
        return new Promise<Response>((resolve) => {
          release = resolve;
          announce();
        });
      if (url.endsWith(logoutPath)) return new Response(undefined, { status: 500 });
      writes();
      return new Response(undefined, { status: 401 });
    }),
  );
  const api = new SaasClient();
  await api.login('same@example.test', 'fixture');
  const scope = api.gate.select(companyA);
  const failed = expect(api.request('/contacts', { method: 'POST' }, scope)).rejects.toMatchObject({
    name: 'AbortError',
  });
  await started;
  await expect(api.logout()).rejects.toMatchObject({ status: 500 });
  release(session(original, 'late-fixture'));
  await failed;
  expect(writes).toHaveBeenCalledTimes(1);
  expect(api.observeLogout()).toBe(true);
});
