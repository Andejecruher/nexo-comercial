import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  AuthorizationInvalidationMessage,
  parseAuthorizationInvalidation,
} from '../../../services/authorization/authorization-invalidation.contracts';
import {
  AuthorizationInvalidationConsumer,
  AuthorizationInvalidationPoller,
  type AuthorizationInvalidationHandler,
} from '../../../services/authorization/authorization-invalidation.consumer';
import {
  AuthorizationDirtyTracker,
  AuthorizationDirtyTrackerHandler,
  CommunicationLineInvalidationHandler,
} from '../../../services/authorization/authorization-invalidation.handlers';
import {
  clearCommunicationLineCache,
  getCommunicationLineCached,
} from '../../../services/communication-line-cache.service';
import type { PrismaService } from '../../../services/prisma.service';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const TENANT = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';

function message(
  overrides: Partial<AuthorizationInvalidationMessage> = {},
): AuthorizationInvalidationMessage {
  return {
    eventId: EVENT_ID,
    kind: 'authorization.invalidated',
    subject: 'session',
    subjectId: 'session-1',
    correlationId: 'corr-1',
    occurredAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('authorization invalidation contract', () => {
  it('accepts the closed message shape', () => {
    expect(parseAuthorizationInvalidation(message({ tenantId: TENANT }))).not.toBeNull();
  });

  it('rejects unknown fields such as credentials or effective permissions', () => {
    expect(
      parseAuthorizationInvalidation({ ...message(), jwt: 'secret', permissions: ['*'] }),
    ).toBeNull();
  });

  it('rejects an unknown subject and an unbounded subject id', () => {
    expect(parseAuthorizationInvalidation(message({ subject: 'everything' as never }))).toBeNull();
    expect(
      parseAuthorizationInvalidation(message({ subjectId: 'x'.repeat(256) })),
    ).toBeNull();
  });
});

describe('authorization invalidation consumer', () => {
  function handler(
    name: string,
    fn: (m: AuthorizationInvalidationMessage) => Promise<void> = async () => undefined,
  ) {
    return { name, handle: jest.fn(fn) } satisfies AuthorizationInvalidationHandler;
  }

  it('processes a duplicate event once but never drops a distinct one', async () => {
    const h = handler('h');
    const consumer = new AuthorizationInvalidationConsumer([h]);

    expect(await consumer.handle(message())).toBe('processed');
    expect(await consumer.handle(message())).toBe('duplicate');
    expect(await consumer.handle(message({ eventId: '44444444-4444-4444-8444-444444444444' }))).toBe(
      'processed',
    );
    expect(h.handle).toHaveBeenCalledTimes(2);
  });

  it('does not remember a failed event, so a retry runs it again', async () => {
    let attempts = 0;
    const h = handler('flaky', async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('temporary');
    });
    const consumer = new AuthorizationInvalidationConsumer([h]);

    await expect(consumer.handle(message())).rejects.toThrow('temporary');
    expect(await consumer.handle(message())).toBe('processed');
    expect(h.handle).toHaveBeenCalledTimes(2);
  });

  it('discards an invalid payload without calling any handler', async () => {
    const h = handler('h');
    const consumer = new AuthorizationInvalidationConsumer([h]);
    expect(await consumer.handle({ ...message(), subject: 'unknown' })).toBe('invalid');
    expect(h.handle).not.toHaveBeenCalled();
  });

  it('an out-of-order stale event re-reads current state and never restores authorization', async () => {
    // Domain state, authoritative in "PostgreSQL".
    const state = { revoked: false };
    const observed: boolean[] = [];
    const revalidate = handler('revalidate', async () => {
      // The handler never applies the event payload; it reads the row.
      const current = { ...state };
      observed.push(current.revoked);
    });
    const consumer = new AuthorizationInvalidationConsumer([revalidate]);

    state.revoked = true;
    await consumer.handle(
      message({ subject: 'membership', subjectId: 'm-1', tenantId: TENANT }),
    );
    // A late "older" event (different id) arrives after the revocation.
    await consumer.handle(
      message({
        eventId: '55555555-5555-4555-8555-555555555555',
        subject: 'membership',
        subjectId: 'm-1',
        tenantId: TENANT,
      }),
    );

    expect(observed).toEqual([true, true]);
    expect(state.revoked).toBe(true);
  });
});

describe('authorization invalidation poller', () => {
  type Row = ReturnType<typeof row>;
  function row(sequence: bigint, id = `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`) {
    return {
      id,
      sequence,
      subject: 'session' as const,
      subjectId: 'session-1',
      tenantId: null,
      reason: 'session.revoked',
      correlationId: 'corr-1',
      occurredAt: new Date('2026-01-01T00:00:00.000Z'),
    };
  }

  function fakePrisma(rows: Row[]) {
    const findFirst = jest.fn(async () => {
      const head = [...rows].sort((a, b) => Number(b.sequence - a.sequence))[0];
      return head ? { sequence: head.sequence } : null;
    });
    const findMany = jest.fn(async (args: { where: { sequence: { gt: bigint } } }) =>
      rows.filter((candidate) => candidate.sequence > args.where.sequence.gt),
    );
    return {
      prisma: {
        authorizationInvalidationEvent: { findFirst, findMany },
      } as unknown as PrismaService,
      findMany,
    };
  }

  it('starts at the head and consumes only newer committed events', async () => {
    const rows = [row(1n), row(2n)];
    const { prisma } = fakePrisma(rows);
    const handler = { name: 'h', handle: jest.fn(async () => undefined) };
    const poller = new AuthorizationInvalidationPoller(
      prisma,
      new AuthorizationInvalidationConsumer([handler]),
      { intervalMs: 60_000 },
    );
    await poller.start();
    expect(await poller.pollOnce()).toBe(0);

    rows.push(row(3n));
    expect(await poller.pollOnce()).toBe(1);
    expect(handler.handle).toHaveBeenCalledTimes(1);
    // Duplicate Pub/Sub delivery of the same event is deduped in the consumer.
    rows.push(row(3n));
    expect(await poller.pollOnce()).toBe(0);
    poller.stop();
  });

  it('leaves the cursor so a failing event is retried', async () => {
    const rows = [row(1n)];
    const { prisma } = fakePrisma(rows);
    let fail = true;
    const handler = {
      name: 'h',
      handle: jest.fn(async () => {
        if (fail) throw new Error('db_down');
      }),
    };
    const poller = new AuthorizationInvalidationPoller(
      prisma,
      new AuthorizationInvalidationConsumer([handler]),
      { intervalMs: 60_000 },
    );
    await poller.start();
    rows.push(row(2n));
    await expect(poller.pollOnce()).rejects.toThrow('db_down');

    fail = false;
    expect(await poller.pollOnce()).toBe(1);
    poller.stop();
  });

  it('captura el rechazo del poll periódico sin tumbar el proceso', async () => {
    jest.useFakeTimers();
    try {
      const { prisma } = fakePrisma([]);
      const poller = new AuthorizationInvalidationPoller(
        prisma,
        new AuthorizationInvalidationConsumer([]),
        { intervalMs: 10 },
      );
      await poller.start();
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      jest.spyOn(poller, 'pollOnce').mockRejectedValueOnce(new Error('db_down'));

      jest.advanceTimersByTime(10);
      await Promise.resolve();
      await Promise.resolve();

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('db_down'));
      poller.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('authorization invalidation handlers', () => {
  beforeEach(() => clearCommunicationLineCache());

  it('drops every alias of a line on a line or credential invalidation', async () => {
    const findFirst = jest.fn(async () => ({
      id: LINE,
      channel: 'whatsapp',
      externalIdentifier: 'wa-1',
      whatsappPhoneNumberId: 'pn-1',
      whatsappAccessToken: 'fake-token',
      whatsappAppSecret: 'fake-secret',
      isActive: true,
    }));
    const prisma = { communicationLine: { findFirst } } as never;

    await getCommunicationLineCached(prisma, { lineId: LINE });
    await getCommunicationLineCached(prisma, { externalIdentifier: 'wa-1' });
    expect(findFirst).toHaveBeenCalledTimes(1);

    await new CommunicationLineInvalidationHandler().handle(
      message({ subject: 'credential', subjectId: LINE }),
    );

    await getCommunicationLineCached(prisma, { externalIdentifier: 'wa-1' });
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it('marks the affected line dirty for cache-bypassing reads', async () => {
    const tracker = new AuthorizationDirtyTracker();
    await new AuthorizationDirtyTrackerHandler(tracker).handle(
      message({ subject: 'line', subjectId: LINE, tenantId: TENANT }),
    );
    expect(tracker.shouldBypassLineCache(LINE)).toBe(true);
    expect(tracker.isDirty(`tenant:${TENANT}`)).toBe(true);
    expect(tracker.shouldBypassLineCache('another-line')).toBe(false);
  });
});
