import { beforeEach, describe, expect, it } from '@jest/globals';
import { clearCommunicationLineCache } from '../../../services/communication-line-cache.service';
import { WhatsAppLineConfigResolver } from '../../../services/whatsapp/whatsapp-line-config.resolver';

/**
 * Phase 2.8F.1 validation gate - line resolution fallback.
 *
 * Reproduces the 2.8F.0 finding directly: private context must require an
 * explicit tenant and must never be redirected to a default, historical or
 * foreign line. All identifiers and credentials are synthetic.
 */

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const LINE_A1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LINE_A2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const LINE_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const LINE_DEFAULT_A = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const LINE_DEFAULT_HISTORICAL = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

interface Row {
  id: string;
  tenantId: string | null;
  externalIdentifier: string;
  whatsappPhoneNumberId: string;
  whatsappAccessToken: string;
  whatsappAppSecret: string;
  whatsappBusinessAccountId: string;
  whatsappAppId: string;
  isActive: boolean;
  isDefault: boolean;
  channel: 'whatsapp';
  displayName: string;
  createdAt: Date;
}

function row(input: Partial<Row> & { id: string }): Row {
  return {
    tenantId: null,
    externalIdentifier: `ext-${input.id}`,
    whatsappPhoneNumberId: `phone-${input.id}`,
    whatsappAccessToken: `token-${input.id}`,
    whatsappAppSecret: `secret-${input.id}`,
    whatsappBusinessAccountId: 'waba-1',
    whatsappAppId: 'app-1',
    isActive: true,
    isDefault: false,
    channel: 'whatsapp',
    displayName: input.id,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...input,
  };
}

function fakePrisma(rows: Row[]) {
  const calls: Array<Record<string, unknown>> = [];
  const findFirst = jest.fn(async (args: { where: Record<string, unknown> }) => {
    const where = args.where;
    calls.push(where);
    const match = rows.find((candidate) => {
      if (where.id !== undefined && candidate.id !== where.id) return false;
      if (
        where.externalIdentifier !== undefined &&
        candidate.externalIdentifier !== where.externalIdentifier
      )
        return false;
      if (
        Object.prototype.hasOwnProperty.call(where, 'tenantId') &&
        candidate.tenantId !== where.tenantId
      )
        return false;
      if (where.channel !== undefined && candidate.channel !== where.channel) return false;
      if (where.isActive !== undefined && candidate.isActive !== where.isActive) return false;
      if (where.isDefault !== undefined && candidate.isDefault !== where.isDefault) return false;
      return true;
    });
    return match ? { ...match } : null;
  });
  return { prisma: { communicationLine: { findFirst } } as never, findFirst, calls };
}

function baseRows(): Row[] {
  return [
    row({ id: LINE_A1, tenantId: TENANT_A }),
    row({ id: LINE_A2, tenantId: TENANT_A }),
    row({ id: LINE_B, tenantId: TENANT_B }),
    // A's default is the oldest so an unconstrained lookup also selects it;
    // that makes the cache-key assertion meaningful.
    row({ id: LINE_DEFAULT_A, tenantId: TENANT_A, isDefault: true, createdAt: new Date('2023-01-01') }),
    row({ id: LINE_DEFAULT_HISTORICAL, tenantId: null, isDefault: true, createdAt: new Date('2024-01-01') }),
  ];
}

beforeEach(() => clearCommunicationLineCache());

describe('line resolution private-context boundary', () => {
  it('resolves an explicitly owned line', async () => {
    const { prisma } = fakePrisma(baseRows());
    const config = await new WhatsAppLineConfigResolver(prisma).resolve({
      lineId: LINE_A1,
      tenantId: TENANT_A,
      requireTenantOwnership: true,
      allowDefault: false,
    });
    expect(config.lineId).toBe(LINE_A1);
    expect(config.tenantId).toBe(TENANT_A);
  });

  it('rejects a private context without an explicit tenant', async () => {
    const { prisma } = fakePrisma(baseRows());
    await expect(
      new WhatsAppLineConfigResolver(prisma).resolve({
        lineId: LINE_A1,
        requireTenantOwnership: true,
        allowDefault: false,
      }),
    ).rejects.toThrow(/explicit tenant owner/);
  });

  it('never resolves a foreign line and never falls back to a default', async () => {
    const { prisma } = fakePrisma(baseRows());
    await expect(
      new WhatsAppLineConfigResolver(prisma).resolve({
        lineId: LINE_B,
        tenantId: TENANT_A,
        requireTenantOwnership: true,
        allowDefault: true,
      }),
    ).rejects.toThrow(/No communication line resolved/);
  });

  it('never falls back to a default for an unknown explicit line', async () => {
    const { prisma } = fakePrisma(baseRows());
    await expect(
      new WhatsAppLineConfigResolver(prisma).resolve({
        lineId: '99999999-9999-4999-8999-999999999999',
        tenantId: TENANT_A,
        requireTenantOwnership: true,
        allowDefault: true,
      }),
    ).rejects.toThrow(/No communication line resolved/);
  });

  it('uses only the tenant default when the owner is explicit and default is allowed', async () => {
    const { prisma } = fakePrisma(baseRows());
    const config = await new WhatsAppLineConfigResolver(prisma).resolve({
      tenantId: TENANT_A,
      requireTenantOwnership: true,
      allowDefault: true,
    });
    expect(config.lineId).toBe(LINE_DEFAULT_A);
    expect(config.tenantId).toBe(TENANT_A);
  });

  it('fails closed when default is not allowed', async () => {
    const { prisma } = fakePrisma(baseRows());
    await expect(
      new WhatsAppLineConfigResolver(prisma).resolve({
        tenantId: TENANT_A,
        requireTenantOwnership: true,
        allowDefault: false,
      }),
    ).rejects.toThrow(/No communication line resolved/);
  });

  it('rejects an inactive line', async () => {
    const rows = baseRows().map((candidate) =>
      candidate.id === LINE_A1 ? { ...candidate, isActive: false } : candidate,
    );
    const { prisma } = fakePrisma(rows);
    await expect(
      new WhatsAppLineConfigResolver(prisma).resolve({
        lineId: LINE_A1,
        tenantId: TENANT_A,
        requireTenantOwnership: true,
        allowDefault: false,
      }),
    ).rejects.toThrow(/inactive/);
  });

  it('rejects a foreign external identifier instead of resolving it', async () => {
    const rows = baseRows();
    const { prisma } = fakePrisma(rows);
    const lineB = rows.find((candidate) => candidate.id === LINE_B)!;
    await expect(
      new WhatsAppLineConfigResolver(prisma).resolve({
        lineExternalIdentifier: lineB.externalIdentifier,
        tenantId: TENANT_A,
        requireTenantOwnership: true,
        allowDefault: false,
      }),
    ).rejects.toThrow(/No communication line resolved/);
  });

  it('does not reuse a tenant default cache entry for an unconstrained lookup', async () => {
    const rows = baseRows();
    const { prisma } = fakePrisma(rows);
    const resolver = new WhatsAppLineConfigResolver(prisma);

    const scoped = await resolver.resolve({
      tenantId: TENANT_A,
      requireTenantOwnership: true,
      allowDefault: true,
    });
    expect(scoped.lineId).toBe(LINE_DEFAULT_A);
    expect(scoped.accessToken).toBe(`token-${LINE_DEFAULT_A}`);

    // Rotate the credential behind the same line. An owner-agnostic cache
    // entry would still return the old token.
    const index = rows.findIndex((candidate) => candidate.id === LINE_DEFAULT_A);
    rows[index] = { ...rows[index], whatsappAccessToken: 'rotated-token' };

    const unscoped = await resolver.resolve({ allowDefault: true });
    expect(unscoped.lineId).toBe(LINE_DEFAULT_A);
    expect(unscoped.accessToken).toBe('rotated-token');
  });
});
