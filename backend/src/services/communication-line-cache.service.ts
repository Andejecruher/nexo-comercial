/* eslint-disable @typescript-eslint/no-explicit-any */
import type { PrismaClient } from '@prisma/client';
import { env } from '../config/env.config';
import { decrypt } from '../utils/crypto';

type CachedCommunicationLine = Record<string, unknown> & {
  whatsappAppSecret?: string | null; // desencriptado
  whatsappAccessToken?: string | null; // desencriptado
  whatsappPhoneNumberId?: string | null;
};

const DEFAULT_TTL_MS = Number(env.WHATSAPP_SECRET_CACHE_TTL_MS ?? '60_000');

type CacheEntry = { value: CachedCommunicationLine | null; expiresAt: number };
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CachedCommunicationLine | null>>();

function makeKey(opts: {
  lineId?: string;
  id?: string;
  externalIdentifier?: string;
  tenantId?: string | null;
}) {
  // The owner constraint is part of the key: a historical lookup can never be
  // served a tenant line (or the reverse) from a cache entry.
  const owner = Object.prototype.hasOwnProperty.call(opts, 'tenantId')
    ? opts.tenantId ?? 'historical'
    : 'any';
  if (opts.lineId) return `line:${opts.lineId}@${owner}`;
  if (opts.id) return `id:${opts.id}@${owner}`;
  if (opts.externalIdentifier) return `ext:${opts.externalIdentifier}@${owner}`;
  throw new Error('lineId, id or externalIdentifier required');
}

function decryptOrRaw(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) {
    return null;
  }

  try {
    return decrypt(value);
  } catch {
    // Compatibilidad con datos legacy en texto plano.
    return value;
  }
}

export async function getCommunicationLineCached(
  prisma: PrismaClient,
  opts: {
    lineId?: string;
    id?: string;
    externalIdentifier?: string;
    /** Owner constraint: null = historical partition, UUID = tenant, absent = unconstrained. */
    tenantId?: string | null;
    ttlMs?: number;
    /**
     * Security-sensitive callers (tenant sends, media downloads, HMAC
     * verification) must observe line deactivation and credential rotation
     * immediately. When true the cached entry is never served; the row is read
     * from PostgreSQL and the cache is refreshed with that authoritative value.
     */
    bypassCache?: boolean;
  },
): Promise<CachedCommunicationLine | null> {
  const key = makeKey(opts);
  const now = Date.now();

  const entry = cache.get(key);
  if (!opts.bypassCache && entry && entry.expiresAt > now) return entry.value;
  if (inflight.has(key)) return inflight.get(key)!;

  const p = (async () => {
    const ownerFilter = Object.prototype.hasOwnProperty.call(opts, 'tenantId')
      ? { tenantId: opts.tenantId }
      : {};
    const where = opts.lineId
      ? { id: opts.lineId, ...ownerFilter }
      : opts.id
        ? { whatsappPhoneNumberId: opts.id, ...ownerFilter }
        : { externalIdentifier: opts.externalIdentifier, ...ownerFilter };

    const line = (await (prisma.communicationLine as any).findFirst({
      where,
      select: {
        id: true,
        channel: true,
        externalIdentifier: true,
        phoneNumber: true,
        provider: true,
        displayName: true,
        isActive: true,
        isDefault: true,
        aiEnabled: true,
        agentId: true,
        aiAgentId: true,
        metadata: true,
        createdAt: true,
        updatedAt: true,
        tenantId: true,
        whatsappAppSecret: true,
        whatsappAccessToken: true,
        whatsappBusinessAccountId: true,
        whatsappAppId: true,
        whatsappPhoneNumberId: true,
      },
    })) as Record<string, unknown> | null;

    const ttl = opts.ttlMs ?? DEFAULT_TTL_MS;

    if (!line) {
      cache.set(key, { value: null, expiresAt: Date.now() + ttl });
      return null;
    }

    // desencriptar solo aquí; no loguear valores en claro
    const accessToken = decryptOrRaw(line['whatsappAccessToken']);
    const appSecret = decryptOrRaw(line['whatsappAppSecret']);

    const cached: CachedCommunicationLine = {
      ...line,
      whatsappAppSecret: appSecret,
      whatsappAccessToken: accessToken,
    };

    const expiresAt = Date.now() + ttl;
    cache.set(key, { value: cached, expiresAt });

    const owner = Object.prototype.hasOwnProperty.call(opts, 'tenantId')
      ? opts.tenantId ?? 'historical'
      : 'any';
    const lineId = typeof cached.id === 'string' ? cached.id : undefined;
    if (lineId) {
      cache.set(`line:${lineId}@${owner}`, { value: cached, expiresAt });
    }

    const externalIdentifier =
      typeof cached.externalIdentifier === 'string' ? cached.externalIdentifier : undefined;
    if (externalIdentifier) {
      cache.set(`ext:${externalIdentifier}@${owner}`, { value: cached, expiresAt });
    }

    const phoneNumberId =
      typeof cached.whatsappPhoneNumberId === 'string' ? cached.whatsappPhoneNumberId : undefined;
    if (phoneNumberId) {
      cache.set(`id:${phoneNumberId}@${owner}`, { value: cached, expiresAt });
    }

    return cached;
  })();

  inflight.set(key, p);
  try {
    return await p;
  } finally {
    inflight.delete(key);
  }
}

export function setCommunicationLineCache(
  opts: { lineId?: string; id?: string; externalIdentifier?: string },
  value: CachedCommunicationLine,
  ttlMs?: number,
): void {
  const key = makeKey(opts);
  cache.set(key, { value, expiresAt: Date.now() + (ttlMs ?? DEFAULT_TTL_MS) });
}

/**
 * Drops every alias that resolves to the given line id. The cache stores the
 * same line under `line:<id>`, `ext:<externalIdentifier>` and
 * `id:<phoneNumberId>`, so deleting only `line:<id>` leaves the other two
 * serving stale credentials.
 */
export function invalidateCommunicationLineCacheById(id: string): void {
  for (const [key, entry] of cache) {
    const value = entry.value;
    if (key === `line:${id}` || (value && value.id === id)) cache.delete(key);
  }
  inflight.clear();
}

export function invalidateCommunicationLineCacheByExternalIdentifier(ext: string): void {
  // Aliases are owner-suffixed (`ext:<id>@<owner>`), so every owner variant
  // must be dropped, not only the unconstrained key.
  const prefix = `ext:${ext}@`;
  let lineId: string | undefined;
  for (const [key, entry] of cache) {
    if (key === `ext:${ext}` || key.startsWith(prefix)) {
      if (typeof entry.value?.id === 'string') lineId = entry.value.id;
      cache.delete(key);
    }
  }
  if (lineId) invalidateCommunicationLineCacheById(lineId);
}

/** Test/ops helper: drops the whole in-process cache. */
export function clearCommunicationLineCache(): void {
  cache.clear();
  inflight.clear();
}
