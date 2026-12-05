import { createPilotTelemetry } from '../../saas/whatsapp-events/pilot-telemetry';

it('separates admission failures, worker failures and progress from polling', () => {
  const meter = createPilotTelemetry();
  meter.recordAdmission('lock_timeout');
  meter.recordAdmission('checkout_timeout');
  meter.recordAdmission('committed');
  meter.recordStage('batches', 'completed', 'poll');
  meter.recordStage('batches', 'idle', 'poll');
  meter.recordStage('dispatch', 'unknown', 'broker');
  meter.recordStage('media', 'failure', 'poll');

  expect(meter.snapshot()).toEqual({
    admission: { lock_timeout: 1, checkout_timeout: 1, committed: 1 },
    stages: { 'batches:completed': 1, 'batches:idle': 1, 'dispatch:unknown': 1, 'media:failure': 1 },
    progressFromPoll: { batches: 1 },
  });
});

it('never exposes arbitrary labels or an earlier snapshots mutable state', () => {
  const meter = createPilotTelemetry();
  meter.recordStage('dispatch', 'synthetic-private-detail', 'manual');
  const snapshot = meter.snapshot();
  meter.recordStage('dispatch', 'blocked', 'poll');
  meter.recordStage('dispatch', 'recipient_denied', 'manual');

  expect(snapshot.stages).toEqual({ 'dispatch:other': 1 });
  expect(meter.snapshot().stages).toEqual({
    'dispatch:other': 1,
    'dispatch:blocked': 1,
    'dispatch:recipient_denied': 1,
  });
  expect(JSON.stringify(meter.snapshot())).not.toContain('synthetic-private-detail');
});
