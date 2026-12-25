/**
 * Zona horaria por tenant.
 *
 * El tenant guarda su zona IANA en `Tenant.timezone`. Todo consumidor que
 * evalúe horarios de negocio debe resolverla desde ahí y caer al fallback
 * solo si el valor es nulo o no es un identificador IANA válido, para que una
 * zona mal formada nunca rompa en runtime (Intl lanzaría RangeError).
 */
export const FALLBACK_TIMEZONE = 'America/Mexico_City';

const IANA_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

/** True si `value` es un identificador de zona horaria IANA utilizable por Intl. */
export function isIanaTimeZone(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const tz = value.trim();
  if (tz.length === 0 || tz.length > 64 || !IANA_PATTERN.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Devuelve `value` si es una zona IANA válida; en caso contrario el fallback
 * (también validado: si el fallback fuera inválido se usa FALLBACK_TIMEZONE).
 */
export function resolveTimeZone(value: unknown, fallback: string = FALLBACK_TIMEZONE): string {
  if (isIanaTimeZone(value)) return value.trim();
  return isIanaTimeZone(fallback) ? fallback.trim() : FALLBACK_TIMEZONE;
}

/** Fuente mínima para resolver la zona horaria del tenant activo. */
export interface TenantTimezoneSource {
  findTenantTimezone(): Promise<string | null>;
}

/**
 * Resuelve la zona del tenant desde una fuente opcional (repositorio), con
 * fallback seguro ante errores de lectura o valores inválidos.
 */
export async function resolveTenantTimeZone(
  source: Partial<TenantTimezoneSource> | undefined,
  fallback: string = FALLBACK_TIMEZONE,
): Promise<string> {
  if (!source?.findTenantTimezone) return resolveTimeZone(undefined, fallback);
  try {
    return resolveTimeZone(await source.findTenantTimezone(), fallback);
  } catch {
    return resolveTimeZone(undefined, fallback);
  }
}
