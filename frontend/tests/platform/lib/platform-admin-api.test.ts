import { describe, expect, it } from 'vitest';
import {
  membershipSchema,
  platformSummarySchema,
  providerCredentialSchema,
} from '@/lib/platform/platform-admin-api';

describe('platform admin contract schemas', () => {
  it('membership rows carry owner flag and roles without credentials', () => {
    const parsed = membershipSchema.parse({
      id: 'm1',
      tenantId: 't1',
      userId: 'u1',
      status: 'active',
      joinedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      isOwner: true,
      user: {
        id: 'u1',
        email: 'owner@example.test',
        fullName: 'Owner',
        isActive: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      roles: [{ id: 'r1', slug: 'owner', name: 'Owner' }],
      invitation: null,
    });
    expect(parsed.isOwner).toBe(true);
    expect(parsed.roles[0]?.slug).toBe('owner');
  });

  it('provider credential schema never surfaces secret references', () => {
    const parsed = providerCredentialSchema.parse({
      id: 'c1',
      ownerScope: 'platform',
      tenantId: null,
      lineId: null,
      providerId: 'openai',
      purpose: 'llm',
      credentialKind: 'api_key',
      revision: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      latestVersion: {
        version: 1,
        state: 'active',
        activatedAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      externalReference: 'fake://secret/do-not-leak',
    } as never);
    expect(JSON.stringify(parsed)).not.toContain('do-not-leak');
    expect('externalReference' in parsed).toBe(false);
  });

  it('summary schema separates usage by unit', () => {
    const parsed = platformSummarySchema.parse({
      tenants: { total: 2, pending: 0, active: 2, inactive: 0, suspended: 0 },
      users: 3,
      activeMemberships: 2,
      capabilities: [{ capability: 'crm', enabledTenants: 2 }],
      usageByUnit: [
        { unit: 'input_tokens', consumed: '10', reserved: '0', uncertain: '0', overage: '0' },
        { unit: 'document_pages', consumed: '4', reserved: '0', uncertain: '0', overage: '0' },
      ],
      incidents: { suspendedTenants: 0, pendingTenants: 0 },
      recentTenants: [],
      recentAudit: [],
    });
    expect(parsed.usageByUnit).toHaveLength(2);
    expect(parsed.tenants.total).toBe(2);
  });
});
