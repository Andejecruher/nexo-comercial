import { describe, expect, it } from 'vitest';
import { hasPlatformAccess } from '@/lib/platform/platform-access';

describe('hasPlatformAccess', () => {
  it('only platform operators reach central administration', () => {
    expect(hasPlatformAccess(['SUPER_ADMIN'])).toBe(true);
    expect(hasPlatformAccess(['SUPER_ADMIN', 'COORDINADOR'])).toBe(true);
  });

  it('tenant and operational roles never grant platform access', () => {
    expect(hasPlatformAccess([])).toBe(false);
    expect(hasPlatformAccess(undefined)).toBe(false);
    expect(hasPlatformAccess(['COORDINADOR', 'OPERADOR_CHAT', 'LIDER'])).toBe(false);
  });
});
