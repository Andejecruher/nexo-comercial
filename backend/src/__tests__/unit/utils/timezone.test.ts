import { describe, expect, it } from '@jest/globals';
import {
  FALLBACK_TIMEZONE,
  isIanaTimeZone,
  resolveTenantTimeZone,
  resolveTimeZone,
} from '../../../utils/timezone';

describe('timezone utils', () => {
  it('acepta zonas IANA válidas comunes', () => {
    for (const tz of [
      'America/Mexico_City',
      'America/Bogota',
      'America/Lima',
      'America/Argentina/Buenos_Aires',
      'Europe/Madrid',
      'UTC',
    ]) {
      expect(isIanaTimeZone(tz)).toBe(true);
    }
  });

  it('rechaza valores nulos, vacíos o mal formados', () => {
    for (const tz of [undefined, null, '', '  ', 'Mexico City', 'Zona/Inexistente', 42]) {
      expect(isIanaTimeZone(tz)).toBe(false);
    }
  });

  it('resolveTimeZone usa el valor válido y el fallback ante inválidos', () => {
    expect(resolveTimeZone('Europe/Madrid')).toBe('Europe/Madrid');
    expect(resolveTimeZone('Zona/Inexistente')).toBe(FALLBACK_TIMEZONE);
    expect(resolveTimeZone(undefined, 'America/Bogota')).toBe('America/Bogota');
    expect(resolveTimeZone(undefined, 'inválida')).toBe(FALLBACK_TIMEZONE);
  });

  it('resolveTenantTimeZone resuelve desde la fuente y tolera errores', async () => {
    await expect(
      resolveTenantTimeZone({ findTenantTimezone: async () => 'America/Lima' }),
    ).resolves.toBe('America/Lima');
    await expect(resolveTenantTimeZone({ findTenantTimezone: async () => null })).resolves.toBe(
      FALLBACK_TIMEZONE,
    );
    await expect(
      resolveTenantTimeZone({
        findTenantTimezone: async () => {
          throw new Error('db down');
        },
      }),
    ).resolves.toBe(FALLBACK_TIMEZONE);
    await expect(resolveTenantTimeZone(undefined)).resolves.toBe(FALLBACK_TIMEZONE);
    await expect(resolveTenantTimeZone({})).resolves.toBe(FALLBACK_TIMEZONE);
  });
});
