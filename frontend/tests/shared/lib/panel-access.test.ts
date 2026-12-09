import { hasPanelAccess, isOwnerAccount } from '@/lib/shared/panel-access';
import { describe, expect, it } from 'vitest';

describe('panel access policy', () => {
  it('grants access only to panel roles', () => {
    expect(hasPanelAccess(['SUPER_ADMIN'])).toBe(true);
    expect(hasPanelAccess(['COORDINADOR', 'CAPTURISTA'])).toBe(true);
    expect(hasPanelAccess(['OPERADOR_CHAT'])).toBe(true);
    expect(hasPanelAccess(['LIDER'])).toBe(true);
    expect(hasPanelAccess([])).toBe(false);
    expect(hasPanelAccess(undefined)).toBe(false);
    expect(hasPanelAccess(['UNKNOWN_ROLE'])).toBe(false);
  });

  it('treats authenticated users without panel roles as Owners', () => {
    expect(isOwnerAccount({ roles: [] })).toBe(true);
    expect(isOwnerAccount(undefined)).toBe(false);
    expect(isOwnerAccount({ roles: ['LIDER'] })).toBe(false);
  });
});
