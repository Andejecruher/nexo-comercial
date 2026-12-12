import type { TenantContext } from '../../services/tenants/tenant-context.service';
import {
  TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_READ_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG,
  assertCampaignRepositoryScope,
  campaignScopeTenantId,
  historicalPlatformCampaignScope,
  infrastructureCampaignScope,
  isPrivateCampaignScope,
  requireCampaignRead,
  requireCampaignWrite,
  requireInfrastructureCampaignScope,
  tenantCampaignScope,
  verifiedTenantCampaignScope,
  withCampaignScope,
} from '../../repositories/campaign-scope';

const tenantId = '00000000-0000-4000-8000-00000000000a';
const otherTenantId = '00000000-0000-4000-8000-00000000000b';

function context(permissions: string[], overrides: Partial<Record<string, unknown>> = {}) {
  return {
    kind: 'tenant',
    requestId: 'test',
    actorType: 'user',
    userId: '00000000-0000-4000-8000-0000000000aa',
    membershipId: '00000000-0000-4000-8000-0000000000bb',
    membershipStatus: 'active',
    tenantId,
    tenantSlug: 'tenant-a',
    tenantStatus: 'active',
    roles: [],
    permissions,
    operationalModulesEnabled: false,
    capabilities: {},
    branding: { primaryColor: '#000', secondaryColor: '#fff' },
    ...overrides,
  } as unknown as TenantContext;
}

describe('CampaignRepositoryScope', () => {
  it('rejects an absent or forged plain object', () => {
    expect(() => assertCampaignRepositoryScope(undefined)).toThrow(/scope is required/i);
    expect(() => assertCampaignRepositoryScope({ kind: 'tenant', tenantId })).toThrow(
      /scope is required/i,
    );
    expect(() =>
      requireCampaignRead({ kind: 'platform-historical', operation: 'forged', access: 'read' } as never),
    ).toThrow(/scope is required/i);
  });

  it('rejects an altered or malformed branded scope', () => {
    const historical = historicalPlatformCampaignScope('test');
    expect(() =>
      assertCampaignRepositoryScope({ ...historical, kind: 'tenant' } as never),
    ).toThrow(/scope is required/i);
    expect(() => verifiedTenantCampaignScope('not-a-uuid', 'test', 'read')).toThrow(
      /scope is required/i,
    );
    expect(() => verifiedTenantCampaignScope(tenantId, '   ', 'read')).toThrow(
      /scope is required/i,
    );
    expect(() => verifiedTenantCampaignScope(tenantId, 'test', 'admin' as never)).toThrow(
      /denied/i,
    );
  });

  it('is immutable and cannot be widened after construction', () => {
    const scope = verifiedTenantCampaignScope(tenantId, 'test', 'read');
    expect(Object.isFrozen(scope)).toBe(true);
    expect(() => {
      (scope as { tenantId: string }).tenantId = otherTenantId;
    }).toThrow();
    expect(campaignScopeTenantId(scope)).toBe(tenantId);
  });

  it('separates read from write', () => {
    const read = verifiedTenantCampaignScope(tenantId, 'test', 'read');
    expect(() => requireCampaignRead(read)).not.toThrow();
    expect(() => requireCampaignWrite(read)).toThrow(/write scope/i);
    const write = verifiedTenantCampaignScope(tenantId, 'test', 'write');
    expect(() => requireCampaignRead(write)).not.toThrow();
    expect(() => requireCampaignWrite(write)).not.toThrow();
  });

  it('never lets infrastructure access campaign records', () => {
    const infrastructure = infrastructureCampaignScope('routing');
    expect(() => requireInfrastructureCampaignScope(infrastructure)).not.toThrow();
    expect(() => requireCampaignRead(infrastructure)).toThrow(/cannot access/i);
    expect(() => campaignScopeTenantId(infrastructure)).toThrow(/cannot access/i);
  });

  it('keeps the historical partition explicit, with no fallback to a tenant', () => {
    const historical = historicalPlatformCampaignScope('legacy');
    expect(campaignScopeTenantId(historical)).toBeNull();
    expect(isPrivateCampaignScope(historical)).toBe(false);
    expect(withCampaignScope(historical, { tenantId: tenantId, id: 'x' })).toEqual({
      tenantId: null,
      id: 'x',
    });
  });

  it('requires the reserved 2.6E permission for tenant scope and never grants it implicitly', () => {
    expect(() => tenantCampaignScope(context([]), 'read')).toThrow(/permission/i);
    expect(() =>
      tenantCampaignScope(context([TENANT_CAMPAIGNS_READ_PERMISSION_SLUG]), 'write'),
    ).toThrow(/manage permission/i);
    const read = tenantCampaignScope(context([TENANT_CAMPAIGNS_READ_PERMISSION_SLUG]), 'read');
    expect(campaignScopeTenantId(read)).toBe(tenantId);
    const write = tenantCampaignScope(context([TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG]), 'write');
    expect(campaignScopeTenantId(write)).toBe(tenantId);
  });

  it('never lets execute substitute for read or manage', () => {
    const executeOnly = context([TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG]);
    expect(() => tenantCampaignScope(executeOnly, 'read')).toThrow(/permission/i);
    expect(() => tenantCampaignScope(executeOnly, 'write')).toThrow(/permission/i);
    // Execute is catalogued but has no scope access of its own.
    const manage = tenantCampaignScope(
      context([TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG]),
      'read',
    );
    expect(campaignScopeTenantId(manage)).toBe(tenantId);
  });

  it('denies tenant scope for inactive membership or tenant', () => {
    expect(() =>
      tenantCampaignScope(
        context([TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG], { membershipStatus: 'suspended' }),
        'read',
      ),
    ).toThrow(/membership is not active/i);
    expect(() =>
      tenantCampaignScope(
        context([TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG], { tenantStatus: 'suspended' }),
        'read',
      ),
    ).toThrow(/tenant is not active/i);
  });

  it('merges the scope tenant last so caller filters cannot override it', () => {
    const scope = verifiedTenantCampaignScope(tenantId, 'test', 'read');
    expect(withCampaignScope(scope, { tenantId: otherTenantId, id: 'campaign' })).toEqual({
      tenantId,
      id: 'campaign',
    });
  });
});
