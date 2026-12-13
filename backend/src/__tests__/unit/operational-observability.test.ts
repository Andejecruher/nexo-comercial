import { describe, expect, it } from '@jest/globals';
import {
  MAX_LABEL_VALUE_LENGTH,
  createOperationalMetrics,
  emitJobLifecycle,
} from '../../utils/operational-observability';

describe('operational observability contract', () => {
  it('drops unknown label keys and never accepts identifiers or PII as labels', () => {
    const lines: Array<Record<string, unknown>> = [];
    const metrics = createOperationalMetrics('test', (_level, event, _correlation, fields) => {
      lines.push({ event, ...fields });
    });
    metrics.increment('bulk.items', {
      operation: 'close_tickets',
      outcome: 'succeeded',
      phone: '+5215555555555',
      tenantId: 'tenant-secret',
      token: 'abc',
    } as never);
    expect(lines[0]).toMatchObject({
      metric: 'bulk.items',
      operation: 'close_tickets',
      outcome: 'succeeded',
    });
    expect(lines[0]).not.toHaveProperty('phone');
    expect(lines[0]).not.toHaveProperty('tenantId');
    expect(lines[0]).not.toHaveProperty('token');
  });

  it('bounds label cardinality by truncating values', () => {
    const lines: Array<Record<string, unknown>> = [];
    const metrics = createOperationalMetrics('test', (_level, _event, _correlation, fields) => {
      lines.push(fields ?? {});
    });
    metrics.observe('job.duration', 123.4567, { jobType: 'x'.repeat(500) });
    expect((lines[0]!.jobType as string).length).toBe(MAX_LABEL_VALUE_LENGTH);
    expect(lines[0]!.valueMs).toBe(123.457);
  });

  it('emits one comparable lifecycle line for a job transition', () => {
    const lines: Array<Record<string, unknown>> = [];
    emitJobLifecycle(
      {
        correlationId: 'bulk:job:item',
        jobId: 'item-1',
        jobType: 'bulk_action',
        tenantId: 'tenant-1',
        operation: 'close_tickets',
        state: 'uncertain',
        attempt: 2,
        durationMs: 45,
        reason: 'lease_lost',
        recovery: 'quarantine',
      },
      (_level, event, correlationId, fields) => {
        lines.push({ event, correlationId, ...fields });
      },
    );
    expect(lines[0]).toMatchObject({
      event: 'job.lifecycle',
      correlationId: 'bulk:job:item',
      jobId: 'item-1',
      jobType: 'bulk_action',
      tenantId: 'tenant-1',
      operation: 'close_tickets',
      state: 'uncertain',
      attempt: 2,
      durationMs: 45,
      reason: 'lease_lost',
      recovery: 'quarantine',
    });
  });
});
