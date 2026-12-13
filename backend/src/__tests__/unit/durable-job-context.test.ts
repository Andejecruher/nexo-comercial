import { describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import {
  assertDurableJobContext,
  createHistoricalJobContext,
  createInfrastructureJobContext,
  createProviderJobContext,
  createUserJobContext,
  parseDurableJobContext,
  toPersistedJobContext,
  type DurableJobContext,
} from '../../services/jobs/durable-job-context';

const ids = {
  jobId: randomUUID(),
  correlationId: randomUUID(),
  resourceId: randomUUID(),
  tenantId: randomUUID(),
  actorId: randomUUID(),
  membershipId: randomUUID(),
  lineId: randomUUID(),
};
const authorizedAt = '2026-12-12T00:00:00.000Z';

function userInput() {
  return {
    kind: 'user' as const,
    jobId: ids.jobId,
    jobType: 'bulk_action',
    correlationId: ids.correlationId,
    authorizedAt,
    resourceId: ids.resourceId,
    ownerTenantId: ids.tenantId,
    actorUserId: ids.actorId,
    membershipId: ids.membershipId,
    operation: 'send_message',
  };
}

describe('durable job context', () => {
  it('builds a frozen, branded user context', () => {
    const context = createUserJobContext(userInput());
    expect(context.kind).toBe('user');
    expect(Object.isFrozen(context)).toBe(true);
    expect(() => assertDurableJobContext(context)).not.toThrow();
    expect(toPersistedJobContext(context)).not.toHaveProperty('kind', undefined);
  });

  it('rejects a missing context', () => {
    expect(() => assertDurableJobContext(undefined)).toThrow('not built by a factory');
    expect(() => assertDurableJobContext({})).toThrow('not built by a factory');
  });

  it('rejects a forged plain object with a valid shape', () => {
    const forged = userInput() as unknown as DurableJobContext;
    expect(() => assertDurableJobContext(forged)).toThrow('not built by a factory');
  });

  it('rejects a context altered after construction', () => {
    const context = createUserJobContext(userInput());
    const altered = { ...context, ownerTenantId: randomUUID() };
    expect(() => assertDurableJobContext(altered)).toThrow('not built by a factory');
  });

  it('reconstructs from untrusted JSON only through validation', () => {
    const persisted = toPersistedJobContext(createUserJobContext(userInput()));
    const reconstructed = parseDurableJobContext(JSON.parse(JSON.stringify(persisted)));
    expect(reconstructed.kind).toBe('user');
    expect(() => parseDurableJobContext({ ...persisted, ownerTenantId: 'not-a-uuid' })).toThrow();
    expect(() => parseDurableJobContext({ ...persisted, extra: 'field' })).toThrow();
  });

  it('rejects a foreign tenant or membership shape', () => {
    expect(() =>
      createUserJobContext({ ...userInput(), ownerTenantId: 'tenant-a' as never }),
    ).toThrow();
    expect(() => createUserJobContext({ ...userInput(), membershipId: 'm-1' as never })).toThrow();
  });

  it('requires a verified line shape for provider contexts', () => {
    const provider = createProviderJobContext({
      kind: 'provider',
      jobId: ids.jobId,
      jobType: 'inbox_event',
      correlationId: ids.correlationId,
      authorizedAt,
      ownerTenantId: ids.tenantId,
      communicationLineId: ids.lineId,
      providerIdentity: 'wa-phone-id',
      eventType: 'message',
    });
    expect(provider.kind).toBe('provider');
    expect(() =>
      createProviderJobContext({
        ...provider,
        ownerTenantId: null,
        communicationLineId: ids.lineId,
      } as never),
    ).not.toThrow();
  });

  it('does not let infrastructure execute a commercial operation', () => {
    expect(() =>
      createInfrastructureJobContext({
        kind: 'infrastructure',
        jobId: ids.jobId,
        jobType: 'outbox',
        correlationId: ids.correlationId,
        authorizedAt,
        ownerTenantId: null,
        operation: 'send_whatsapp' as never,
      }),
    ).toThrow('Unknown infrastructure operation');
    const claim = createInfrastructureJobContext({
      kind: 'infrastructure',
      jobId: ids.jobId,
      jobType: 'outbox',
      correlationId: ids.correlationId,
      authorizedAt,
      ownerTenantId: null,
      operation: 'claim_job',
    });
    expect(claim.ownerTenantId).toBeNull();
  });

  it('keeps historical scope explicit and tenant-free', () => {
    const historical = createHistoricalJobContext({
      kind: 'historical',
      jobId: ids.jobId,
      jobType: 'bulk_action',
      correlationId: ids.correlationId,
      authorizedAt,
      ownerTenantId: null,
      scope: 'platform_historical',
    });
    expect(historical.ownerTenantId).toBeNull();
    expect(() => createHistoricalJobContext({ ...historical, scope: 'tenant' } as never)).toThrow();
  });

  it('has no default historical context', () => {
    expect(() => parseDurableJobContext({ jobId: ids.jobId })).toThrow();
  });
});
