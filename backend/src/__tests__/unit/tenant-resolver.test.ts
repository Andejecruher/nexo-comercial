import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  getCurrentTenantId,
  isSystemContext,
  TenantSecurityError,
} from '../../database/tenant-context';
import {
  resolveTenantByCommunicationLine,
  resolveTenantForRequest,
  type TenantResolverClient,
} from '../../services/tenants/tenant-resolver.service';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';

type AsyncMock = (...args: unknown[]) => Promise<unknown>;

function makeClient() {
  const findFirst = jest.fn<AsyncMock>();
  const findMany = jest.fn<AsyncMock>();
  const findTenant = jest.fn<AsyncMock>();
  const findLine = jest.fn<AsyncMock>();
  const client = {
    tenantMembership: { findFirst, findMany },
    tenant: { findUnique: findTenant },
    communicationLine: { findUnique: findLine },
  } as unknown as TenantResolverClient;
  return { client, findFirst, findMany, findTenant, findLine };
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(TenantSecurityError);
  await promise.catch((err: TenantSecurityError) => {
    expect(err.code).toBe(code);
  });
}

describe('tenant resolver', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('resolves header tenant when the user has an active membership, inside system context', async () => {
    const { client, findFirst } = makeClient();
    findFirst.mockImplementation(async () => {
      expect(isSystemContext()).toBe(true);
      expect(getCurrentTenantId()).toBeNull();
      return { id: 'membership-1' };
    });

    await expect(
      resolveTenantForRequest(client, { userId: USER, headerTenantId: T1 }),
    ).resolves.toEqual({ tenantId: T1, source: 'header' });
    expect(findFirst).toHaveBeenCalledWith({
      where: { tenantId: T1, userId: USER, status: 'active' },
      select: { id: true },
    });
  });

  it('denies an explicit tenant without active membership', async () => {
    const { client, findFirst } = makeClient();
    findFirst.mockResolvedValue(null);
    await expectCode(
      resolveTenantForRequest(client, { userId: USER, headerTenantId: T2 }),
      'TENANT_ACCESS_DENIED',
    );
  });

  it('rejects conflicting header and token claim', async () => {
    const { client } = makeClient();
    await expectCode(
      resolveTenantForRequest(client, {
        userId: USER,
        headerTenantId: T1,
        claimTenantId: T2,
      }),
      'TENANT_CONTEXT_CONFLICT',
    );
  });

  it('rejects malformed tenant ids', async () => {
    const { client } = makeClient();
    await expectCode(
      resolveTenantForRequest(client, { userId: USER, headerTenantId: 'not-a-uuid' }),
      'TENANT_INVALID',
    );
  });

  it('uses the signed claim when valid and no header is present', async () => {
    const { client, findFirst } = makeClient();
    findFirst.mockResolvedValue({ id: 'membership-1' });
    await expect(
      resolveTenantForRequest(client, { userId: USER, claimTenantId: T1 }),
    ).resolves.toEqual({ tenantId: T1, source: 'claim' });
  });

  it('resolves a single active membership automatically', async () => {
    const { client, findMany } = makeClient();
    findMany.mockResolvedValue([{ tenantId: T2 }]);
    await expect(resolveTenantForRequest(client, { userId: USER })).resolves.toEqual({
      tenantId: T2,
      source: 'membership',
    });
  });

  it('requires an explicit header when multiple memberships are active', async () => {
    const { client, findMany } = makeClient();
    findMany.mockResolvedValue([{ tenantId: T1 }, { tenantId: T2 }]);
    await expectCode(resolveTenantForRequest(client, { userId: USER }), 'TENANT_AMBIGUOUS');
  });

  it('fails closed with TENANT_REQUIRED when no membership and fallback disabled', async () => {
    const { client, findMany } = makeClient();
    findMany.mockResolvedValue([]);
    await expectCode(
      resolveTenantForRequest(client, { userId: USER }, { allowDefaultTenantFallback: false }),
      'TENANT_REQUIRED',
    );
  });

  it('allows transitional default tenant fallback only when enabled', async () => {
    const { client, findMany, findTenant } = makeClient();
    findMany.mockResolvedValue([]);
    findTenant.mockResolvedValue({ id: T2, status: 'active' });

    await expect(
      resolveTenantForRequest(
        client,
        { userId: USER },
        { allowDefaultTenantFallback: true, defaultTenantSlug: 'default' },
      ),
    ).resolves.toEqual({ tenantId: T2, source: 'default-fallback' });
    expect(findTenant).toHaveBeenCalledWith({
      where: { slug: 'default' },
      select: { id: true, status: true },
    });
  });

  it('rejects fallback when the default tenant is missing or inactive', async () => {
    const { client, findMany, findTenant } = makeClient();
    findMany.mockResolvedValue([]);
    findTenant.mockResolvedValue({ id: T2, status: 'suspended' });
    await expectCode(
      resolveTenantForRequest(client, { userId: USER }, { allowDefaultTenantFallback: true }),
      'TENANT_REQUIRED',
    );
  });

  it('resolves tenant by communication line using system context before runWithTenant', async () => {
    const { client, findLine } = makeClient();
    findLine.mockImplementation(async () => {
      expect(isSystemContext()).toBe(true);
      expect(getCurrentTenantId()).toBeNull();
      return { tenantId: T1 };
    });

    await expect(resolveTenantByCommunicationLine(client, 'whatsapp', ' 123456789 ')).resolves.toBe(
      T1,
    );
    expect(findLine).toHaveBeenCalledWith({
      where: {
        channel_externalIdentifier: {
          channel: 'whatsapp',
          externalIdentifier: '123456789',
        },
      },
      select: { tenantId: true },
    });
  });

  it('returns null for unknown or empty communication lines without querying', async () => {
    const { client, findLine } = makeClient();
    findLine.mockResolvedValue(null);
    await expect(
      resolveTenantByCommunicationLine(client, 'whatsapp', '123456789'),
    ).resolves.toBeNull();
    findLine.mockClear();
    await expect(resolveTenantByCommunicationLine(client, 'whatsapp', '   ')).resolves.toBeNull();
    expect(findLine).not.toHaveBeenCalled();
  });
});
