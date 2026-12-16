import { describe, expect, it } from '@jest/globals';
import {
  InboundWorkflowEventProducer,
  occurrenceFromReceipt,
  projectInboundEventPayload,
} from '../../services/workflows/inbound-workflow-event.producer';

/**
 * Phase 2.8E.1 - pure producer decisions.
 *
 * The durable and adversarial behaviour lives in the real-PostgreSQL suite;
 * these cases pin the bounded projection and the provider-time normalization.
 */

describe('inbound event payload projection', () => {
  it('carries only the persisted message reference and bounded text', () => {
    const payload = projectInboundEventPayload({ id: 'msg-1', body: 'hola' });
    expect(payload).toEqual({ messageId: 'msg-1', text: 'hola' });
    expect(Object.keys(payload).sort()).toEqual(['messageId', 'text']);
  });

  it('omits an empty body instead of inventing text', () => {
    expect(projectInboundEventPayload({ id: 'msg-2', body: '' })).toEqual({
      messageId: 'msg-2',
    });
  });

  it('omits an oversized body instead of truncating it silently', () => {
    const payload = projectInboundEventPayload({ id: 'msg-3', body: 'x'.repeat(4001) });
    expect(payload).toEqual({ messageId: 'msg-3' });
  });

  it('keeps exactly the limit', () => {
    const payload = projectInboundEventPayload({ id: 'msg-4', body: 'x'.repeat(4000) });
    expect(payload.text).toHaveLength(4000);
  });
});

describe('bounded occurrence time', () => {
  const now = new Date('2026-12-14T12:00:00.000Z');

  it('uses the persisted authenticated receipt time', () => {
    const receivedAt = new Date('2026-12-14T11:30:00.123Z');
    expect(occurrenceFromReceipt(receivedAt, now)).toBe(receivedAt);
  });

  it('never lets a future receipt time jump the wait window', () => {
    const future = new Date('2030-01-01T00:00:00.000Z');
    expect(occurrenceFromReceipt(future, now)).toBe(now);
  });
});

describe('production gate', () => {
  it('is closed by default and writes nothing when closed', async () => {
    const producer = new InboundWorkflowEventProducer(() => false);
    const outcome = await producer.produceFromPersistedMessage({} as never, {
      inboxEventId: '00000000-0000-0000-0000-000000000001',
      messageId: '00000000-0000-0000-0000-000000000002',
    });
    expect(outcome).toEqual({ kind: 'skipped', reason: 'gate_disabled' });
  });
});
