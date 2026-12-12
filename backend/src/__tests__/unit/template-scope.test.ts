import type { TenantContext } from '../../services/tenants/tenant-context.service';
import {
  TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG,
  TENANT_TEMPLATES_READ_PERMISSION_SLUG,
  assertTemplateRepositoryScope,
  templateScopeTenantId,
  historicalPlatformTemplateScope,
  infrastructureTemplateScope,
  isPrivateTemplateScope,
  requireTemplateRead,
  requireTemplateWrite,
  requireInfrastructureTemplateScope,
  tenantTemplateScope,
  verifiedTenantTemplateScope,
  withTemplateScope,
} from '../../repositories/template-scope';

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

describe('TemplateRepositoryScope', () => {
  it('rejects an absent or forged plain object', () => {
    expect(() => assertTemplateRepositoryScope(undefined)).toThrow(/scope is required/i);
    expect(() => assertTemplateRepositoryScope({ kind: 'tenant', tenantId })).toThrow(
      /scope is required/i,
    );
    expect(() =>
      requireTemplateRead({ kind: 'platform-historical', operation: 'forged', access: 'read' } as never),
    ).toThrow(/scope is required/i);
  });

  it('rejects an altered or malformed branded scope', () => {
    const historical = historicalPlatformTemplateScope('test');
    expect(() =>
      assertTemplateRepositoryScope({ ...historical, kind: 'tenant' } as never),
    ).toThrow(/scope is required/i);
    expect(() => verifiedTenantTemplateScope('not-a-uuid', 'test', 'read')).toThrow(
      /scope is required/i,
    );
    expect(() => verifiedTenantTemplateScope(tenantId, '   ', 'read')).toThrow(
      /scope is required/i,
    );
    expect(() => verifiedTenantTemplateScope(tenantId, 'test', 'admin' as never)).toThrow(
      /denied/i,
    );
  });

  it('is immutable and cannot be widened after construction', () => {
    const scope = verifiedTenantTemplateScope(tenantId, 'test', 'read');
    expect(Object.isFrozen(scope)).toBe(true);
    expect(() => {
      (scope as { tenantId: string }).tenantId = otherTenantId;
    }).toThrow();
    expect(templateScopeTenantId(scope)).toBe(tenantId);
  });

  it('separates read from write', () => {
    const read = verifiedTenantTemplateScope(tenantId, 'test', 'read');
    expect(() => requireTemplateRead(read)).not.toThrow();
    expect(() => requireTemplateWrite(read)).toThrow(/write scope/i);
    const write = verifiedTenantTemplateScope(tenantId, 'test', 'write');
    expect(() => requireTemplateRead(write)).not.toThrow();
    expect(() => requireTemplateWrite(write)).not.toThrow();
  });

  it('never lets infrastructure access template records', () => {
    const infrastructure = infrastructureTemplateScope('routing');
    expect(() => requireInfrastructureTemplateScope(infrastructure)).not.toThrow();
    expect(() => requireTemplateRead(infrastructure)).toThrow(/cannot access/i);
    expect(() => templateScopeTenantId(infrastructure)).toThrow(/cannot access/i);
  });

  it('keeps the historical partition explicit, with no fallback to a tenant', () => {
    const historical = historicalPlatformTemplateScope('legacy');
    expect(templateScopeTenantId(historical)).toBeNull();
    expect(isPrivateTemplateScope(historical)).toBe(false);
    expect(withTemplateScope(historical, { tenantId: tenantId, id: 'x' })).toEqual({
      tenantId: null,
      id: 'x',
    });
  });

  it('requires the reserved 2.6E permission for tenant scope and never grants it implicitly', () => {
    expect(() => tenantTemplateScope(context([]), 'read')).toThrow(/permission/i);
    expect(() =>
      tenantTemplateScope(context([TENANT_TEMPLATES_READ_PERMISSION_SLUG]), 'write'),
    ).toThrow(/manage permission/i);
    const read = tenantTemplateScope(context([TENANT_TEMPLATES_READ_PERMISSION_SLUG]), 'read');
    expect(templateScopeTenantId(read)).toBe(tenantId);
    const write = tenantTemplateScope(context([TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG]), 'write');
    expect(templateScopeTenantId(write)).toBe(tenantId);
  });

  it('denies tenant scope for inactive membership or tenant', () => {
    expect(() =>
      tenantTemplateScope(
        context([TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG], { membershipStatus: 'suspended' }),
        'read',
      ),
    ).toThrow(/membership is not active/i);
    expect(() =>
      tenantTemplateScope(
        context([TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG], { tenantStatus: 'suspended' }),
        'read',
      ),
    ).toThrow(/tenant is not active/i);
  });

  it('merges the scope tenant last so caller filters cannot override it', () => {
    const scope = verifiedTenantTemplateScope(tenantId, 'test', 'read');
    expect(withTemplateScope(scope, { tenantId: otherTenantId, id: 'template' })).toEqual({
      tenantId,
      id: 'template',
    });
  });
});
