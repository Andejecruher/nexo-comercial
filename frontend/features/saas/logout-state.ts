// These browser records are selectors and local access gates, never revocation credentials.
export const logoutStatePrefix = 'nexo-saas.logout.';
export const logoutStateChannel = 'nexo-saas-logout';
const fallbackPrefix = 'nexo_saas_pending_';
const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tombstoneLifetime = 24 * 60 * 60 * 1000;
const fallbackLifetimeSeconds = 16 * 24 * 60 * 60;
type LogoutState = 'pending' | 'closed';

export function validLogoutSession(id: string): boolean {
  return sessionIdPattern.test(id);
}

function fallbackMarkers(): { id: string; state: LogoutState }[] {
  try {
    return document.cookie.split(';').flatMap((field) => {
      const [name, value] = field.trim().split('=');
      if (!name?.startsWith(fallbackPrefix) || (value !== 'pending' && value !== 'closed'))
        return [];
      const id = name.slice(fallbackPrefix.length);
      return validLogoutSession(id) ? [{ id, state: value }] : [];
    });
  } catch {
    return [];
  }
}

function writeFallback(id: string, state: LogoutState, remove = false): void {
  try {
    const seconds = remove
      ? 0
      : state === 'pending'
        ? fallbackLifetimeSeconds
        : tombstoneLifetime / 1000;
    // This host-only cookie holds just the selector. The server never trusts it.
    document.cookie =
      fallbackPrefix +
      id +
      '=' +
      state +
      '; Path=/; SameSite=Strict; Max-Age=' +
      seconds +
      (location.protocol === 'https:' ? '; Secure' : '');
  } catch {
    // The originating tab still blocks access and can retry from memory.
  }
}

export function readLogoutState(id: string): LogoutState | undefined {
  let pending = false;
  try {
    const key = logoutStatePrefix + id;
    const value = localStorage.getItem(key);
    pending = value === 'pending';
    if (value?.startsWith('closed:')) {
      if (Number(value.slice(7)) > Date.now()) return 'closed';
      localStorage.removeItem(key);
    }
  } catch {
    // Consult the separate pending journal when local storage is unavailable.
  }
  return (
    fallbackMarkers().find((marker) => marker.id === id)?.state ?? (pending ? 'pending' : undefined)
  );
}

export function pendingLogoutSession(): string | undefined {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(logoutStatePrefix)) continue;
      const id = key.slice(logoutStatePrefix.length);
      if (validLogoutSession(id) && readLogoutState(id) === 'pending') return id;
    }
  } catch {
    // Do not make storage availability an authorization decision.
  }
  return fallbackMarkers().find(
    ({ id, state }) => state === 'pending' && readLogoutState(id) === 'pending',
  )?.id;
}

export function writeLogoutState(id: string, state: LogoutState): void {
  try {
    localStorage.setItem(
      logoutStatePrefix + id,
      state === 'pending' ? state : 'closed:' + String(Date.now() + tombstoneLifetime),
    );
  } catch {
    writeFallback(id, state);
    return;
  }
  if (state === 'closed' && fallbackMarkers().some((marker) => marker.id === id))
    writeFallback(id, state, true);
}

export function notifyLogoutStateChanged(): void {
  try {
    const channel = new BroadcastChannel(logoutStateChannel);
    channel.postMessage('changed');
    channel.close();
  } catch {
    // Storage/focus events and request guards still read the journal.
  }
}

export function supportsLogoutPersistence(): boolean {
  if (typeof window === 'undefined') return true;
  const key = logoutStatePrefix + 'storage-check';
  try {
    localStorage.setItem(key, '1');
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
