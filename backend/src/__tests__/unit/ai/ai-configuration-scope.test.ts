import { describe, expect, it } from '@jest/globals';
import type { TenantContext } from '../../../services/tenants/tenant-context.service';
import {
  aiConfigurationOwnerFilter,
  assertAiConfigurationScope,
  platformCatalogAiConfigurationScope,
  platformHistoricalAiConfigurationScope,
  tenantAiConfigurationScope,
  withAiConfigurationOwner,
} from '../../../repositories/ai-configuration-scope';

const TENANT_A = '00000000-0000-4000-8000-00000000000a';
const TENANT_B = '00000000-0000-4000-8000-00000000000b';

function context(overrides: Partial<Record<string, unknown>> = {}): TenantContext {
  return {
    kind: 'tenant',
    requestId: 'req-1',
    actorType: 'user',
    userId: 'user-1',
    membershipId: 'membership-1',
    membershipStatus: 'active',
    tenantId: TENANT_A,
    tenantSlug: 'tenant-a',
    tenantStatus: 'active',
    roles: [],
    permissions: ['tenant.ai.configuration.read'],
    operationalModulesEnabled: false,
    capabilities: {} as never,
    branding: { primaryColor: '#000000', secondaryColor: '#ffffff' },
    ...overrides,
  } as TenantContext;
}

describe('AiConfigurationRepositoryScope', () => {
  it('01. rejects a missing scope', () => {
    expect(() => assertAiConfigurationScope(undefined)).toThrow(/scope is required/i);
  });

  it('02. rejects a forged plain object', () => {
    expect(() =>
      assertAiConfigurationScope({ kind: 'tenant', tenantId: TENANT_A, access: 'write' }),
    ).toThrow(/scope is required/i);
  });

  it('03. rejects a tenant context without the configuration permission', () => {
    expect(() =>
      tenantAiConfigurationScope(context({ permissions: ['tenant.workspace.read'] }), 'read'),
    ).toThrow(/permission denied/);
  });

  it('04. read permission cannot write; manage implies read', () => {
    const read = tenantAiConfigurationScope(context(), 'read');
    expect(read.access).toBe('read');
    expect(() => tenantAiConfigurationScope(context(), 'write')).toThrow(/permission denied/);
    const manage = tenantAiConfigurationScope(
      context({ permissions: ['tenant.ai.configuration.manage'] }),
      'read',
    );
    expect(manage.access).toBe('read');
  });

  it('05. suspended membership or tenant is rejected', () => {
    expect(() =>
      tenantAiConfigurationScope(context({ membershipStatus: 'suspended' }), 'read'),
    ).toThrow(/Workspace access denied/);
    expect(() =>
      tenantAiConfigurationScope(context({ tenantStatus: 'suspended' }), 'read'),
    ).toThrow(/Workspace access denied/);
  });

  it('06. owner filter is authoritative and merged last', () => {
    const scope = tenantAiConfigurationScope(context(), 'read');
    const where = withAiConfigurationOwner(scope, {
      tenantId: TENANT_B,
      ownerScope: 'platform_historical',
      isActive: true,
    });
    expect(where).toEqual({
      isActive: true,
      ownerScope: 'tenant',
      tenantId: TENANT_A,
    });
    expect(aiConfigurationOwnerFilter(scope)).toEqual({
      ownerScope: 'tenant',
      tenantId: TENANT_A,
    });
  });

  it('07. historical and catalogue scopes never carry a tenant', () => {
    expect(aiConfigurationOwnerFilter(platformHistoricalAiConfigurationScope('test', 'read'))).toEqual(
      { ownerScope: 'platform_historical', tenantId: null },
    );
    expect(aiConfigurationOwnerFilter(platformCatalogAiConfigurationScope('test', 'read'))).toEqual(
      { ownerScope: 'platform_catalog', tenantId: null },
    );
  });

  it('08. historical scope requires an operation and valid access', () => {
    expect(() => platformHistoricalAiConfigurationScope('  ', 'read')).toThrow(/required/);
    expect(() =>
      platformHistoricalAiConfigurationScope('test', 'admin' as never),
    ).toThrow(/access/);
  });
});
