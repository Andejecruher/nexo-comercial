import { afterEach, expect, it, vi } from 'vitest';

import { SaasClient } from '@/features/saas/client';

const firstUser = '10000000-0000-4000-8000-000000000004';
const secondUser = '10000000-0000-4000-8000-000000000005';
const firstSession = '20000000-0000-4000-8000-000000000004';
const secondSession = '20000000-0000-4000-8000-000000000005';
const companyA = '30000000-0000-4000-8000-000000000001';
const companyB = '30000000-0000-4000-8000-000000000002';
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const identity = (userId: string, sessionId: string, accessToken: string) => ({
  userId,
  sessionId,
  accessToken,
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

it.each([secondUser, firstUser])(
  'H4 never replays a write after a different session takes over the cookie (%s)',
  async (otherUser) => {
    const replayed: string[] = [];
    let switched = false;
    const transport = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/login')) {
        return json(identity(firstUser, firstSession, 'first'));
      }
      if (url.endsWith('/tenants')) return json([{ id: companyA }]);
      if (url.endsWith('/auth/refresh')) {
        switched = true;
        return json(identity(otherUser, secondSession, 'second'));
      }
      if (switched) {
        replayed.push(new Headers(init?.headers).get('Authorization') ?? '');
        return json({ written: true });
      }
      return json({ error: 'invalid_session' }, 401);
    });
    vi.stubGlobal('fetch', transport);
    const api = new SaasClient();
    await api.login('first@example.test', 'fixture');
    const scope = api.gate.select(companyA);
    await expect(
      api.request('/contacts', { method: 'POST', body: JSON.stringify({ name: 'Scoped' }) }, scope),
    ).rejects.toMatchObject({ code: 'session_changed' });
    expect(replayed).toEqual([]);
    expect(scope?.signal.aborted).toBe(true);
  },
);

it('H4 still permits tenant changes while bound to the same session', async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/login')) {
        return json(identity(firstUser, firstSession, 'first'));
      }
      if (url.endsWith('/tenants')) return json([{ id: companyA }, { id: companyB }]);
      const headers = new Headers(init?.headers);
      requests.push(headers.get('X-Tenant-Id') ?? '');
      return json({ ok: true });
    }),
  );
  const api = new SaasClient();
  await api.login('first@example.test', 'fixture');
  await api.request('/contacts', {}, api.gate.select(companyA));
  await api.request('/contacts', {}, api.gate.select(companyB));
  expect(requests).toEqual([companyA, companyB]);
});

it('H4 drops a late refresh after local logout and keeps the scope invalidated', async () => {
  let finishRefresh: (response: Response) => void = () => {
    throw new Error('Refresh did not start');
  };
  let started: () => void = () => {};
  const refreshStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const writes = vi.fn();
  const transport = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/auth/login')) return json(identity(firstUser, firstSession, 'first'));
    if (url.endsWith('/tenants')) return json([{ id: companyA }]);
    if (url.endsWith('/auth/refresh')) {
      return new Promise<Response>((resolve) => {
        finishRefresh = resolve;
        started();
      });
    }
    if (url.endsWith('/auth/logout/' + firstSession)) {
      expect(new Headers(init?.headers).has('Authorization')).toBe(false);
      return new Response(undefined, { status: 204 });
    }
    writes();
    return json({ error: 'invalid_session' }, 401);
  });
  vi.stubGlobal('fetch', transport);
  const api = new SaasClient();
  await api.login('first@example.test', 'fixture');
  const scope = api.gate.select(companyA);
  const pending = api.request('/contacts', { method: 'POST' }, scope);
  const denied = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await refreshStarted;
  await api.logout();
  finishRefresh(json(identity(firstUser, firstSession, 'old-renewal')));
  await denied;
  expect(writes).toHaveBeenCalledTimes(1);
  expect(scope?.signal.aborted).toBe(true);
});

it('H4 keeps a new login when the old refresh settles late', async () => {
  let settleRefresh: (response: Response) => void = () => {
    throw new Error('Refresh did not start');
  };
  let started: () => void = () => {};
  const refreshStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const authorization: string[] = [];
  const transport = vi.fn(async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (url.endsWith('/auth/login')) {
      return String(init?.body).includes('second@example.test')
        ? json(identity(secondUser, secondSession, 'second'))
        : json(identity(firstUser, firstSession, 'first'));
    }
    if (url.endsWith('/tenants')) return json([{ id: companyA }]);
    if (url.endsWith('/auth/refresh')) {
      return new Promise<Response>((resolve) => {
        settleRefresh = resolve;
        started();
      });
    }
    const bearer = headers.get('Authorization') ?? '';
    authorization.push(bearer);
    return bearer === 'Bearer second'
      ? json({ ok: true })
      : json({ error: 'invalid_session' }, 401);
  });
  vi.stubGlobal('fetch', transport);
  const api = new SaasClient();
  await api.login('first@example.test', 'fixture');
  const pending = api.request('/contacts', {}, api.gate.select(companyA));
  const denied = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await refreshStarted;
  const newLogin = api.login('second@example.test', 'fixture');
  settleRefresh(json(identity(firstUser, firstSession, 'old-renewal')));
  await newLogin;
  await denied;
  await api.request('/contacts', {}, api.gate.select(companyA));
  expect(authorization).toEqual(['Bearer first', 'Bearer second']);
});
