import { describe, expect, it, jest } from '@jest/globals';
import {
  assertMessagingRepositoryScope,
  historicalPlatformMessagingScope,
  tenantMessagingScope,
  verifiedTenantMessagingScope,
} from '../../repositories/messaging-scope';
import { TenantOutboundMessagingGate } from '../../services/tenants/tenant-messaging-availability';
import {
  TenantOutboundMessagingService,
  tenantScopedIdempotencyKey,
} from '../../services/tenants/tenant-outbound-messaging.service';
import type { TenantContext } from '../../services/tenants/tenant-context.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';

type ActiveTenantContext = Extract<TenantContext, { kind: 'tenant' }>;

function context(overrides: Partial<ActiveTenantContext> = {}): ActiveTenantContext {
  return {
    kind: 'tenant',
    requestId: 'request',
    actorType: 'user',
    userId: USER_ID,
    membershipId: '44444444-4444-4444-8444-444444444444',
    membershipStatus: 'active',
    tenantId: TENANT_ID,
    tenantSlug: 'tenant-a',
    roles: [],
    permissions: ['tenant.messaging.read', 'tenant.messaging.send'],
    operationalModulesEnabled: false,
    branding: { primaryColor: '#000000', secondaryColor: '#ffffff' },
    tenantStatus: 'active',
    ...overrides,
  } as ActiveTenantContext;
}

function service(gateEnabled: boolean, prisma: unknown = {}) {
  return new TenantOutboundMessagingService(
    prisma as never,
    { dispatchEvent: jest.fn(async () => undefined) },
    new TenantOutboundMessagingGate(gateEnabled),
  );
}

describe('TenantOutboundMessagingGate', () => {
  it('is disabled by default from server configuration', () => {
    expect(TenantOutboundMessagingGate.fromServerConfig().isEnabled()).toBe(false);
  });

  it('rejects sends while disabled with an explicit code', () => {
    expect(() => new TenantOutboundMessagingGate(false).assertEnabled()).toThrow(
      expect.objectContaining({ statusCode: 403, code: 'TENANT_MESSAGING_SEND_NOT_ENABLED' }),
    );
  });

  it('allows sends only when explicitly enabled', () => {
    expect(() => new TenantOutboundMessagingGate(true).assertEnabled()).not.toThrow();
  });
});

describe('TenantOutboundMessagingService authorization guards', () => {
  it('rejects before touching persistence when the module is disabled', async () => {
    const prisma = { $transaction: jest.fn() };
    await expect(
      service(false, prisma).send({
        context: context(),
        conversationId: CONVERSATION_ID,
        body: 'hello',
        idempotencyKey: 'unit-key-1',
      }),
    ).rejects.toMatchObject({ code: 'TENANT_MESSAGING_SEND_NOT_ENABLED' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a suspended membership', async () => {
    await expect(
      service(true).send({
        context: context({ membershipStatus: 'suspended' as never }),
        conversationId: CONVERSATION_ID,
        body: 'hello',
        idempotencyKey: 'unit-key-2',
      }),
    ).rejects.toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
  });

  it('rejects a non-active tenant', async () => {
    await expect(
      service(true).send({
        context: context({ tenantStatus: 'suspended' as never }),
        conversationId: CONVERSATION_ID,
        body: 'hello',
        idempotencyKey: 'unit-key-3',
      }),
    ).rejects.toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
  });

  it('rejects a context without the send permission', async () => {
    await expect(
      service(true).send({
        context: context({ permissions: ['tenant.messaging.read'] }),
        conversationId: CONVERSATION_ID,
        body: 'hello',
        idempotencyKey: 'unit-key-4',
      }),
    ).rejects.toMatchObject({ code: 'TENANT_ACCESS_DENIED' });
  });

  it('rejects an empty body', async () => {
    await expect(
      service(true).send({
        context: context(),
        conversationId: CONVERSATION_ID,
        body: '   ',
        idempotencyKey: 'unit-key-5',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_MESSAGE_BODY' });
  });

  it('rejects a short idempotency key', async () => {
    await expect(
      service(true).send({
        context: context(),
        conversationId: CONVERSATION_ID,
        body: 'hello',
        idempotencyKey: 'short',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_IDEMPOTENCY_KEY' });
  });
});

describe('messaging scope send capability', () => {
  it('accepts a tenant send scope only with the send permission', () => {
    expect(() => tenantMessagingScope(context(), 'send')).not.toThrow();
    expect(() => tenantMessagingScope(context({ permissions: ['tenant.messaging.read'] }), 'send')).toThrow(
      expect.objectContaining({ code: 'MESSAGING_SCOPE_DENIED' }),
    );
  });

  it('keeps write capability bound to conversations.manage', () => {
    expect(() => tenantMessagingScope(context({ permissions: ['tenant.messaging.read'] }), 'write')).toThrow(
      expect.objectContaining({ code: 'MESSAGING_SCOPE_DENIED' }),
    );
  });

  it('never lets a historical scope originate a send', () => {
    const scope = historicalPlatformMessagingScope('legacy', 'send' as never);
    expect(() => assertMessagingRepositoryScope(scope)).toThrow(
      expect.objectContaining({ code: 'MESSAGING_SCOPE_DENIED' }),
    );
  });

  it('marks a verified worker scope with its persisted tenant', () => {
    const scope = verifiedTenantMessagingScope(TENANT_ID, 'outbox.process', 'send');
    expect(scope.kind).toBe('verified-tenant');
    expect(scope.tenantId).toBe(TENANT_ID);
    expect(scope.access).toBe('send');
  });

  it('scopes idempotency keys by tenant', () => {
    const a = tenantScopedIdempotencyKey(TENANT_ID, 'same-key');
    const b = tenantScopedIdempotencyKey('55555555-5555-4555-8555-555555555555', 'same-key');
    expect(a).not.toBe(b);
    expect(a.startsWith(`tenant:${TENANT_ID}:`)).toBe(true);
  });
});
