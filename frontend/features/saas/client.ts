import {
  notifyLogoutStateChanged,
  pendingLogoutSession,
  readLogoutState,
  supportsLogoutPersistence,
  validLogoutSession,
  writeLogoutState,
} from './logout-state';

export interface TenantSummary {
  id: string;
  name: string;
  slug: string;
}

export interface TenantDetails extends TenantSummary {
  permissions: string[];
  modules: { slug: string; contracted: boolean; available: boolean }[];
}

export interface Branding {
  appName: string;
  shortName: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  fontFamily: string;
  defaultTheme: string;
  hideNexoBrand: boolean;
  supportLabel?: string;
  supportEmail?: string;
  supportUrl?: string;
  version: string;
  assetKinds: string[];
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export interface Contact {
  id: string;
  name: string;
  phone: string;
  email?: string;
  tags: Tag[];
}

export interface Page<T> {
  items: T[];
  nextCursor?: string;
  total?: number;
}

export class SaasRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export type TenantScope = Readonly<{ tenantId: string; epoch: number; signal: AbortSignal }>;

export class TenantRequestGate {
  #controller = new AbortController();
  #epoch = 0;
  #scope?: TenantScope;

  select(tenantId?: string): TenantScope | undefined {
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#epoch++;
    this.#scope = tenantId
      ? Object.freeze({ tenantId, epoch: this.#epoch, signal: this.#controller.signal })
      : undefined;
    return this.#scope;
  }

  assertCurrent(scope: TenantScope) {
    if (scope.signal.aborted || this.#scope !== scope)
      throw new DOMException('Tenant changed', 'AbortError');
  }
}

const origin = process.env.NEXT_PUBLIC_SAAS_API_ORIGIN ?? '';
export const saasUrl = (path: string) => origin.replace(/\/$/, '') + '/api/saas' + path;
type AuthResult = Readonly<{ accessToken: string; userId: string; sessionId: string }>;

function readSession(value: unknown): AuthResult {
  if (
    typeof value !== 'object' ||
    !value ||
    !('accessToken' in value) ||
    typeof value.accessToken !== 'string' ||
    !value.accessToken ||
    !('userId' in value) ||
    typeof value.userId !== 'string' ||
    !value.userId ||
    !('sessionId' in value) ||
    typeof value.sessionId !== 'string' ||
    !validLogoutSession(value.sessionId)
  ) {
    throw new SaasRequestError(401, 'session_changed');
  }
  return { accessToken: value.accessToken, userId: value.userId, sessionId: value.sessionId };
}

export class SaasClient {
  readonly gate = new TenantRequestGate();
  #session?: AuthResult;
  #authVersion = 0;
  #refreshing?: { version: number; pending: Promise<void> };
  #cookieOperation?: Promise<void>;
  #pendingLogout?: string;
  #revoking?: Promise<void>;

  constructor(private readonly onInvalidSession?: (logoutPending: boolean) => void) {}

  #assertAuthVersion(version: number) {
    if (version !== this.#authVersion) throw new DOMException('Session changed', 'AbortError');
  }

  #resetSession(notify = false) {
    this.#session = undefined;
    this.gate.select();
    this.#authVersion++;
    if (notify) this.onInvalidSession?.(this.#pendingLogout !== undefined);
    return this.#authVersion;
  }

  observeLogout(): boolean {
    if (this.#session) this.#invalidateClosedSession(this.#session.sessionId);
    if (!this.#session) {
      if (this.#pendingLogout && readLogoutState(this.#pendingLogout) === 'closed')
        this.#pendingLogout = undefined;
      this.#pendingLogout ??= pendingLogoutSession();
    }
    return this.#pendingLogout !== undefined;
  }

  #invalidateClosedSession(id: string): boolean {
    const state = readLogoutState(id);
    if (!state) return false;
    if (state === 'pending') this.#pendingLogout = id;
    this.#resetSession(true);
    return true;
  }

  #requireNoPendingLogout(): void {
    if (this.observeLogout()) throw new SaasRequestError(409, 'logout_pending');
  }

  // Cookie-writing operations are also serialized within a tab when Web Locks is unavailable.
  #withCookieLock<T>(work: () => Promise<T>): Promise<T> {
    const start = () => {
      const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
      return locks ? locks.request('nexo-saas-refresh', () => work()) : work();
    };
    const pending = this.#cookieOperation ? this.#cookieOperation.then(start) : start();
    this.#cookieOperation = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  async #send(path: string, init: RequestInit, scope?: TenantScope, bearer?: string) {
    init.signal?.throwIfAborted();
    if (scope) this.gate.assertCurrent(scope);
    const headers = new Headers(init.headers);
    if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    headers.delete('Authorization');
    if (bearer) headers.set('Authorization', 'Bearer ' + bearer);
    if (scope) headers.set('X-Tenant-Id', scope.tenantId);

    const response = await fetch(saasUrl(path), {
      ...init,
      headers,
      credentials: path.startsWith('/auth/') ? 'include' : 'omit',
      cache: 'no-store',
      signal:
        scope && init.signal
          ? AbortSignal.any([scope.signal, init.signal])
          : (scope?.signal ?? init.signal),
    });
    if (scope) this.gate.assertCurrent(scope);
    return response;
  }

  async #unwrap<T>(response: Response): Promise<T> {
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      throw new SaasRequestError(response.status, body.error ?? 'request_failed');
    }
    return response.json() as Promise<T>;
  }

  async #refresh(allowInitialRestore = false) {
    this.#requireNoPendingLogout();
    const version = this.#authVersion;
    const expected = this.#session;
    if (!expected && !(allowInitialRestore && version === 0))
      throw new SaasRequestError(401, 'session_changed');
    if (this.#refreshing?.version === version) return this.#refreshing.pending;

    const pending = this.#withCookieLock(async () => {
      this.#assertAuthVersion(version);
      this.#requireNoPendingLogout();
      try {
        const response = await this.#send(
          '/auth/refresh',
          { method: 'POST' },
          undefined,
          expected?.accessToken,
        );
        const received = readSession(await this.#unwrap<unknown>(response));
        this.#assertAuthVersion(version);
        if (
          expected &&
          (expected.userId !== received.userId || expected.sessionId !== received.sessionId)
        )
          throw new SaasRequestError(401, 'session_changed');
        if (this.#invalidateClosedSession(received.sessionId))
          throw new DOMException('Session closing', 'AbortError');
        this.#session = received;
      } catch (error) {
        this.#assertAuthVersion(version);
        if (expected && error instanceof SaasRequestError && error.status === 401) {
          this.#resetSession(true);
          throw new SaasRequestError(401, 'session_changed');
        }
        throw error;
      }
    });
    const flight = { version, pending };
    this.#refreshing = flight;
    try {
      await pending;
    } finally {
      if (this.#refreshing === flight) this.#refreshing = undefined;
    }
  }

  async restore() {
    this.#requireNoPendingLogout();
    if (!supportsLogoutPersistence()) throw new SaasRequestError(409, 'logout_storage_unavailable');
    await this.#refresh(true);
    return this.request<TenantSummary[]>('/tenants');
  }

  async login(email: string, password: string) {
    this.#requireNoPendingLogout();
    const version = this.#resetSession();
    await this.#withCookieLock(async () => {
      this.#assertAuthVersion(version);
      const response = await this.#send('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      const result = readSession(await this.#unwrap<unknown>(response));
      this.#assertAuthVersion(version);
      if (this.#invalidateClosedSession(result.sessionId))
        throw new DOMException('Session closing', 'AbortError');
      this.#session = result;
    });
    this.#assertAuthVersion(version);
    return this.request<TenantSummary[]>('/tenants');
  }

  async logout(): Promise<void> {
    if (this.#revoking) return this.#revoking;
    this.observeLogout();
    const id = this.#pendingLogout ?? this.#session?.sessionId;
    if (!id) return;
    this.#pendingLogout = id;
    writeLogoutState(id, 'pending');
    this.#resetSession();
    notifyLogoutStateChanged();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    const attempt = (async () => {
      const response = await this.#send('/auth/logout/' + id, {
        method: 'POST',
        signal: controller.signal,
      });
      if (controller.signal.aborted || response.status !== 204) {
        throw new SaasRequestError(response.status, 'logout_failed');
      }
      writeLogoutState(id, 'closed');
      if (this.#pendingLogout === id) this.#pendingLogout = undefined;
      notifyLogoutStateChanged();
    })();
    this.#revoking = attempt;
    try {
      await attempt;
    } finally {
      clearTimeout(timeout);
      if (this.#revoking === attempt) this.#revoking = undefined;
    }
  }

  async request<T>(path: string, init: RequestInit = {}, scope?: TenantScope): Promise<T> {
    this.#requireNoPendingLogout();
    const authVersion = this.#authVersion;
    const originalToken = this.#session?.accessToken;
    let response = await this.#send(path, init, scope, originalToken);
    if (response.status === 401) {
      init.signal?.throwIfAborted();
      this.#requireNoPendingLogout();
      this.#assertAuthVersion(authVersion);
      if (!this.#session || this.#session.accessToken === originalToken) await this.#refresh();
      this.#assertAuthVersion(authVersion);
      if (scope) this.gate.assertCurrent(scope);
      response = await this.#send(path, init, scope, this.#session?.accessToken);
    }
    const value = response.status === 204 ? undefined : await this.#unwrap<T>(response);
    init.signal?.throwIfAborted();
    this.#requireNoPendingLogout();
    if (scope) this.gate.assertCurrent(scope);
    this.#assertAuthVersion(authVersion);
    return value as T;
  }

  watchSimulatedConversation(
    scope: TenantScope,
    lineId: string,
    conversationId: string,
    changed: (revoked: boolean) => void,
  ) {
    return this.#watchSimulatedScope(scope, lineId, conversationId, changed);
  }

  watchSimulatedLine(scope: TenantScope, lineId: string, changed: (revoked: boolean) => void) {
    return this.#watchSimulatedScope(scope, lineId, undefined, changed);
  }

  #watchSimulatedScope(
    scope: TenantScope,
    lineId: string,
    conversationId: string | undefined,
    changed: (revoked: boolean) => void,
  ) {
    let closed = false;
    let disconnect: (() => void) | undefined;
    const stop = () => {
      closed = true;
      scope.signal.removeEventListener('abort', stop);
      disconnect?.();
    };
    const current = () => {
      if (closed || scope.signal.aborted || this.observeLogout()) return false;
      try {
        this.gate.assertCurrent(scope);
      } catch {
        return false;
      }
      return this.#session !== undefined;
    };
    scope.signal.addEventListener('abort', stop, { once: true });
    void import('socket.io-client')
      .then(({ io }) => {
        if (!current()) return;
        const selection = {
          tenantId: scope.tenantId.toLowerCase(),
          lineId: lineId.toLowerCase(),
          ...(conversationId ? { conversationId: conversationId.toLowerCase() } : {}),
        };
        const socket = io(origin || undefined, {
          autoConnect: false,
          path: '/api/saas/whatsapp/realtime',
          transports: ['websocket'],
          auth: (done) => done({ accessToken: current() ? this.#session?.accessToken : undefined }),
        });
        disconnect = () => socket.disconnect();
        let recovering = false;
        let recovered = false;
        async function recover(client: SaasClient) {
          if (!current() || recovering) return;
          if (recovered) {
            changed(true);
            stop();
            return;
          }
          recovered = true;
          recovering = true;
          try {
            await client.#refresh();
            if (current()) socket.connect();
          } catch {
            if (current()) changed(true);
            stop();
          } finally {
            recovering = false;
          }
        }
        socket.on('connect', () => {
          if (!current()) return stop();
          recovered = false;
          const subscribe =
            conversationId === undefined ? 'whatsapp:subscribe-line' : 'whatsapp:subscribe';
          socket
            .timeout(2500)
            .emit(subscribe, selection, (error: unknown, result?: { ok: boolean }) => {
              if (!current()) return;
              const denied = Boolean(error || !result?.ok);
              changed(denied);
              if (denied && conversationId === undefined) stop();
            });
        });
        const signal = conversationId === undefined ? 'whatsapp:line-changed' : 'whatsapp:changed';
        socket.on(signal, (event: typeof selection) => {
          if (
            current() &&
            event?.tenantId === selection.tenantId &&
            event.lineId === selection.lineId &&
            event.conversationId === selection.conversationId
          )
            changed(false);
        });
        socket.on('whatsapp:subscription-ended', () => {
          if (current()) changed(true);
          stop();
        });
        socket.on('connect_error', () => {
          void recover(this);
        });
        socket.on('disconnect', (reason) => {
          if (!current()) return;
          if (conversationId === undefined) {
            changed(true);
            stop();
          } else if (reason === 'io server disconnect') {
            void recover(this);
          }
        });
        socket.connect();
      })
      .catch(() => {
        if (current()) changed(true);
        stop();
      });
    return stop;
  }

  async simulatedAttachment(path: string, scope: TenantScope, signal: AbortSignal) {
    this.#requireNoPendingLogout();
    const authVersion = this.#authVersion;
    const response = await this.#send(path, { signal }, scope, this.#session?.accessToken);
    if (!response.ok) throw new SaasRequestError(response.status, 'attachment_unavailable');
    const file = await response.blob();
    this.#requireNoPendingLogout();
    this.gate.assertCurrent(scope);
    this.#assertAuthVersion(authVersion);
    signal.throwIfAborted();
    return file;
  }

  async asset(kind: string, scope: TenantScope) {
    this.#requireNoPendingLogout();
    const response = await this.#send(
      '/tenant/branding/assets/' + encodeURIComponent(kind),
      {},
      scope,
      this.#session?.accessToken,
    );
    if (!response.ok) throw new SaasRequestError(response.status, 'asset_unavailable');
    const blob = await response.blob();
    this.#requireNoPendingLogout();
    this.gate.assertCurrent(scope);
    return blob;
  }
}

export async function fetchPublicBranding(
  slug: string,
  signal: AbortSignal,
): Promise<Branding | undefined> {
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)) return undefined;
  const response = await fetch(saasUrl('/public/branding/' + encodeURIComponent(slug)), { signal });
  return response.ok ? (response.json() as Promise<Branding>) : undefined;
}
