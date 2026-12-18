/* eslint-disable @typescript-eslint/no-explicit-any */
import type { PrismaClient } from '@prisma/client';
import { env } from '../config/env.config';
import { getCurrentTenantId } from '../database/tenant-context';
import { decrypt } from '../utils/crypto';

type CachedCommunicationLine = Record<string, unknown> & {
  tenantId?: string | null;
  whatsappAppSecret?: string | null; // desencriptado
  whatsappAccessToken?: string | null; // desencriptado
  whatsappPhoneNumberId?: string | null;
};

const DEFAULT_TTL_MS = Number(env.WHATSAPP_SECRET_CACHE_TTL_MS ?? '60_000');

/**
 * `tenantId` es el contexto en el que se obtuvo la entrada:
 * - `null`: consulta de sistema (`runAsSystem`). Es reutilizable por cualquiera,
 *   porque los identificadores de línea son únicos (externalIdentifier es
 *   único global y `id` es la PK).
 * - string: consulta hecha dentro de un tenant. Solo se reutiliza en ese mismo
 *   tenant, para no servir credenciales de una línea a otro tenant.
 */
type CacheEntry = {
  value: CachedCommunicationLine | null;
  tenantId: string | null;
  expiresAt: number;
};
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CachedCommunicationLine | null>>();

/** Una entrada solo es válida si no expiró y no cruza el tenant activo. */
function isUsable(entry: CacheEntry | undefined, activeTenantId: string | null): boolean {
  if (!entry || entry.expiresAt <= Date.now()) return false;
  // Entrada obtenida dentro de un tenant: nunca se comparte con otro.
  if (entry.tenantId !== null && entry.tenantId !== activeTenantId) return false;
  // Aunque se haya obtenido en modo sistema, una entrada de otra línea no debe
  // entregarse a un tenant distinto (p. ej. una clave `id:` ambigua).
  const valueTenant = entry.value?.tenantId;
  if (
    activeTenantId !== null &&
    typeof valueTenant === 'string' &&
    valueTenant !== activeTenantId
  ) {
    return false;
  }
  return true;
}

/** Clave de deduplicación de consultas concurrentes: no mezcla contextos. */
function inflightKey(key: string, activeTenantId: string | null): string {
  return `${activeTenantId ?? 'system'}|${key}`;
}

function makeKey(opts: { lineId?: string; id?: string; externalIdentifier?: string }) {
  if (opts.lineId) return `line:${opts.lineId}`;
  if (opts.id) return `id:${opts.id}`;
  if (opts.externalIdentifier) return `ext:${opts.externalIdentifier}`;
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
  opts: { lineId?: string; id?: string; externalIdentifier?: string; ttlMs?: number },
): Promise<CachedCommunicationLine | null> {
  const key = makeKey(opts);
  const activeTenantId = getCurrentTenantId();

  const entry = cache.get(key);
  if (isUsable(entry, activeTenantId)) return entry!.value;
  const pendingKey = inflightKey(key, activeTenantId);
  if (inflight.has(pendingKey)) return inflight.get(pendingKey)!;

  const p = (async () => {
    const where = opts.lineId
      ? { id: opts.lineId }
      : opts.id
        ? { whatsappPhoneNumberId: opts.id }
        : { externalIdentifier: opts.externalIdentifier };

    const line = (await (prisma.communicationLine as any).findFirst({
      where,
      select: {
        id: true,
        tenantId: true,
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
        whatsappAppSecret: true,
        whatsappAccessToken: true,
        whatsappBusinessAccountId: true,
        whatsappAppId: true,
        whatsappPhoneNumberId: true,
      },
    })) as Record<string, unknown> | null;

    const ttl = opts.ttlMs ?? DEFAULT_TTL_MS;

    if (!line) {
      cache.set(key, { value: null, tenantId: activeTenantId, expiresAt: Date.now() + ttl });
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
    cache.set(key, { value: cached, tenantId: activeTenantId, expiresAt });

    const lineId = typeof cached.id === 'string' ? cached.id : undefined;
    if (lineId) {
      cache.set(`line:${lineId}`, { value: cached, tenantId: activeTenantId, expiresAt });
    }

    const externalIdentifier =
      typeof cached.externalIdentifier === 'string' ? cached.externalIdentifier : undefined;
    if (externalIdentifier) {
      cache.set(`ext:${externalIdentifier}`, {
        value: cached,
        tenantId: activeTenantId,
        expiresAt,
      });
    }

    const phoneNumberId =
      typeof cached.whatsappPhoneNumberId === 'string' ? cached.whatsappPhoneNumberId : undefined;
    if (phoneNumberId) {
      cache.set(`id:${phoneNumberId}`, { value: cached, tenantId: activeTenantId, expiresAt });
    }

    return cached;
  })();

  inflight.set(pendingKey, p);
  try {
    return await p;
  } finally {
    inflight.delete(pendingKey);
  }
}

export function setCommunicationLineCache(
  opts: { lineId?: string; id?: string; externalIdentifier?: string },
  value: CachedCommunicationLine,
  ttlMs?: number,
): void {
  const key = makeKey(opts);
  cache.set(key, {
    value,
    tenantId: getCurrentTenantId(),
    expiresAt: Date.now() + (ttlMs ?? DEFAULT_TTL_MS),
  });
}

export function invalidateCommunicationLineCacheById(id: string): void {
  cache.delete(`line:${id}`);
  cache.delete(`id:${id}`);
}

export function invalidateCommunicationLineCacheByExternalIdentifier(ext: string): void {
  cache.delete(`ext:${ext}`);
}
