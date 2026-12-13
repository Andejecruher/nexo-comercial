import type { TenantContext } from '../../services/tenants/tenant-context.service';
import {
  TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_READ_PERMISSION_SLUG,
  requireCampaignExecute,
  requireCampaignRead,
  requireCampaignWrite,
  tenantCampaignScope,
} from '../../repositories/campaign-scope';

const tenantId = '00000000-0000-4000-8000-00000000000a';

function context(permissions: string[]) {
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
  } as unknown as TenantContext;
}

describe('campaign execute scope', () => {
  it('requires the dedicated execute permission', () => {
    expect(() =>
      tenantCampaignScope(context([TENANT_CAMPAIGNS_READ_PERMISSION_SLUG]), 'execute'),
    ).toThrow(/execute permission/i);
    expect(() =>
      tenantCampaignScope(context([TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG]), 'execute'),
    ).toThrow(/execute permission/i);
    const execute = tenantCampaignScope(
      context([TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG]),
      'execute',
    );
    expect(() => requireCampaignExecute(execute)).not.toThrow();
  });

  it('never lets an execute scope read or write campaign records', () => {
    const execute = tenantCampaignScope(
      context([TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG]),
      'execute',
    );
    expect(() => requireCampaignRead(execute)).toThrow(/read access is required/i);
    expect(() => requireCampaignWrite(execute)).toThrow(/write scope/i);
  });

  it('never lets read or manage become execute', () => {
    const read = tenantCampaignScope(context([TENANT_CAMPAIGNS_READ_PERMISSION_SLUG]), 'read');
    const manage = tenantCampaignScope(
      context([TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG]),
      'write',
    );
    expect(() => requireCampaignExecute(read)).toThrow(/execute scope/i);
    expect(() => requireCampaignExecute(manage)).toThrow(/execute scope/i);
  });
});
