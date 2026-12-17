import { describe, expect, it } from '@jest/globals';
import {
  assertBulkRepositoryScope,
  historicalPlatformBulkScope,
  infrastructureBulkScope,
  requireBulkExecute,
  requireBulkInfrastructure,
  requireBulkRead,
  tenantBulkScope,
  verifiedTenantBulkScope,
  withBulkScope,
} from '../../repositories/bulk-scope';
import type { TenantContext } from '../../services/tenants/tenant-context.service';

function context(permissions: string[]): Extract<TenantContext, { kind: 'tenant' }> {
  return {
    kind: 'tenant',
    requestId: 'req',
    actorType: 'user',
    userId: '11111111-1111-4111-8111-111111111111',
    membershipId: '22222222-2222-4222-8222-222222222222',
    membershipStatus: 'active',
    tenantId: '33333333-3333-4333-8333-333333333333',
    tenantSlug: 'acme',
    tenantStatus: 'active',
    roles: [],
    permissions,
    operationalModulesEnabled: false,
    capabilities: {
      crm: false,
      tickets: false,
      campaigns: false,
      templates: false,
      messagingRead: false,
      messagingInbound: false,
      messagingOutbound: false,
      messagingMedia: false,
      messagingRealtime: false,
      aiExecution: false,
      workflowsExecution: false,
      externalTools: false,
      providerReconciliation: false,
      humanApproval: false,
      inventory: false,
      catalog: false,
    },
    branding: { primaryColor: '#000000', secondaryColor: '#ffffff' },
  };
}

const WORKSPACE = 'tenant.workspace.read';
const READ = 'tenant.messaging.read';
const SEND = 'tenant.messaging.send';

describe('conversation bulk repository scope', () => {
  it('rejects forged, unbranded and JSON-shaped scopes', () => {
    expect(() => assertBulkRepositoryScope({ kind: 'verified-tenant' })).toThrow(
      'Bulk tenant scope is required',
    );
    expect(() =>
      assertBulkRepositoryScope(JSON.parse(JSON.stringify(verifiedTenantBulkScope('33333333-3333-4333-8333-333333333333', 'x', 'read')))),
    ).toThrow('Bulk tenant scope is required');
    expect(() => assertBulkRepositoryScope(null)).toThrow();
  });

  it('requires an active tenant context and a domain read permission', () => {
    expect(() => tenantBulkScope(context([WORKSPACE]), 'read')).toThrow('Bulk read permission');
    const scope = tenantBulkScope(context([WORKSPACE, READ]), 'read');
    expect(() => requireBulkRead(scope)).not.toThrow();
    expect(() => requireBulkExecute(scope)).toThrow('execute capability');
  });

  it('requires an operation permission for execute', () => {
    expect(() => tenantBulkScope(context([WORKSPACE, READ]), 'execute')).toThrow(
      'Bulk execute permission',
    );
    const scope = tenantBulkScope(context([WORKSPACE, SEND]), 'execute');
    expect(() => requireBulkExecute(scope)).not.toThrow();
  });

  it('merges the tenant filter last so caller filters cannot widen it', () => {
    const scope = verifiedTenantBulkScope(
      '33333333-3333-4333-8333-333333333333',
      'bulk.read',
      'read',
    );
    expect(withBulkScope(scope, { tenantId: 'other', id: 'x' })).toEqual({
      tenantId: '33333333-3333-4333-8333-333333333333',
      id: 'x',
    });
  });

  it('separates the historical partition from tenant scopes', () => {
    const historical = historicalPlatformBulkScope('legacy');
    expect(withBulkScope(historical, { id: 'x' })).toEqual({ id: 'x', tenantId: null });
    expect(() => requireBulkExecute(historical)).toThrow('execute capability');
  });

  it('never lets an infrastructure scope read bulk records', () => {
    const infrastructure = infrastructureBulkScope('claim');
    expect(() => requireBulkInfrastructure(infrastructure)).not.toThrow();
    expect(() => requireBulkRead(infrastructure)).toThrow('Infrastructure scope');
  });

  it('rejects an onboarding context as bulk scope', () => {
    const onboarding = {
      ...context([WORKSPACE, READ]),
      kind: 'onboarding' as const,
      tenantStatus: 'pending' as const,
    };
    expect(() => tenantBulkScope(onboarding, 'read')).toThrow('active tenant context');
  });
});
