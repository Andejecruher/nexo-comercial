import { describe, expect, it } from '@jest/globals';
import { resolveActivationPlan } from '../../config/activation-policy';

describe('activation policy — defaults', () => {
  it('worker with no flags uses compatible autonomous defaults', () => {
    const plan = resolveActivationPlan('worker');
    expect(plan.internalPolling).toBe(true);
    expect(plan.embeddedRealtimeRelay).toBe(true);
    expect(plan.inboxPolling).toBe(true);
    expect(plan.outboxPolling).toBe(true);
    expect(plan.duplicateOwners).toEqual([]);
    expect(plan.unownedResponsibilities).toEqual([]);
  });

  it('api with no flags has no domain pollers', () => {
    const plan = resolveActivationPlan('api');
    expect(plan.internalPolling).toBe(false);
    expect(plan.inboxPolling).toBe(false);
    expect(plan.outboxPolling).toBe(false);
    expect(plan.exportWorker).toBe(false);
    expect(plan.campaignWorker).toBe(false);
    expect(plan.bulkWorker).toBe(false);
    expect(plan.messageMediaPolling).toBe(false);
    expect(plan.deliveryStatusPolling).toBe(false);
    expect(plan.embeddedRealtimeRelay).toBe(false);
    expect(plan.apiDomainPolling).toBe(false);
  });
});

describe('activation policy — worker docker with dedicated relay', () => {
  const dockerWorker = {
    WORKERS_ENABLED: true,
    DISABLE_INTERNAL_POLLING: false,
    BACKGROUND_EXECUTION_BACKEND: 'polling',
    REALTIME_EMBEDDED_RELAY_ENABLED: false,
    dedicatedRelayPresent: true,
  };

  it('disables the embedded relay when a dedicated relay is present', () => {
    const plan = resolveActivationPlan('worker', dockerWorker);
    expect(plan.embeddedRealtimeRelay).toBe(false);
    expect(plan.internalPolling).toBe(true);
    expect(plan.duplicateOwners).toEqual([]);
  });

  it('keeps domain pollers active in docker worker', () => {
    const plan = resolveActivationPlan('worker', dockerWorker);
    expect(plan.inboxPolling).toBe(true);
    expect(plan.outboxPolling).toBe(true);
    expect(plan.bulkWorker).toBe(true);
  });
});

describe('activation policy — autonomous worker', () => {
  it('keeps the embedded relay active by default', () => {
    const plan = resolveActivationPlan('worker', {
      WORKERS_ENABLED: true,
      DISABLE_INTERNAL_POLLING: false,
      BACKGROUND_EXECUTION_BACKEND: 'polling',
    });
    expect(plan.embeddedRealtimeRelay).toBe(true);
    expect(plan.internalPolling).toBe(true);
  });
});

describe('activation policy — worker GCP request-driven', () => {
  it('disables all internal polling when DISABLE_INTERNAL_POLLING=true', () => {
    const plan = resolveActivationPlan('worker', {
      WORKERS_ENABLED: true,
      DISABLE_INTERNAL_POLLING: true,
      BACKGROUND_EXECUTION_BACKEND: 'cloud_tasks',
    });
    expect(plan.internalPolling).toBe(false);
    expect(plan.inboxPolling).toBe(false);
    expect(plan.outboxPolling).toBe(false);
    expect(plan.exportWorker).toBe(false);
    expect(plan.campaignWorker).toBe(false);
    expect(plan.bulkWorker).toBe(false);
    expect(plan.messageMediaPolling).toBe(false);
    expect(plan.deliveryStatusPolling).toBe(false);
    expect(plan.exportReconcile).toBe(false);
    expect(plan.attendanceReconcile).toBe(false);
    expect(plan.bulkActionsPolling).toBe(false);
    expect(plan.startupReconciliation).toBe(false);
    expect(plan.embeddedRealtimeRelay).toBe(false);
    expect(plan.workerTaskHandlers).toBe(true);
    expect(plan.workerHealthServer).toBe(true);
  });

  it('documents that cloud_tasks alone keeps internal reconcile timers until DISABLE_INTERNAL_POLLING=true', () => {
    const plan = resolveActivationPlan('worker', {
      WORKERS_ENABLED: true,
      DISABLE_INTERNAL_POLLING: false,
      BACKGROUND_EXECUTION_BACKEND: 'cloud_tasks',
    });
    expect(plan.inboxPolling).toBe(false);
    expect(plan.outboxPolling).toBe(false);
    expect(plan.exportWorker).toBe(false);
    expect(plan.campaignWorker).toBe(false);
    expect(plan.embeddedRealtimeRelay).toBe(false);
    expect(plan.bulkWorker).toBe(true);
    expect(plan.exportReconcile).toBe(true);
  });
});

describe('activation policy — api', () => {
  it('api under docker config has no processing responsibilities', () => {
    const plan = resolveActivationPlan('api', {
      WORKERS_ENABLED: false,
      WS_ENABLED: true,
      REALTIME_DURABLE_ENABLED: true,
    });
    expect(plan.internalPolling).toBe(false);
    expect(plan.apiDomainPolling).toBe(false);
    expect(plan.embeddedRealtimeRelay).toBe(false);
    expect(plan.workerTaskHandlers).toBe(false);
  });

  it('api enables websocket gateway and realtime subscriber when durable', () => {
    const plan = resolveActivationPlan('api', {
      WS_ENABLED: true,
      REALTIME_DURABLE_ENABLED: true,
    });
    expect(plan.webSocketGateway).toBe(true);
    expect(plan.apiRealtimeSubscriber).toBe(true);
    expect(plan.pubSubPushRouter).toBe(true);
  });

  it('api disables realtime subscriber when durable is off', () => {
    const plan = resolveActivationPlan('api', {
      WS_ENABLED: true,
      REALTIME_DURABLE_ENABLED: false,
    });
    expect(plan.apiRealtimeSubscriber).toBe(false);
  });
});

describe('activation policy — dedicated relay', () => {
  it('accepts compatible flags', () => {
    const plan = resolveActivationPlan('realtime-relay', {
      WORKERS_ENABLED: true,
      REALTIME_DURABLE_ENABLED: true,
    });
    expect(plan.dedicatedRelayCompatible).toBe(true);
    expect(plan.dedicatedRelayScanning).toBe(true);
    expect(plan.hazards).toEqual([]);
  });

  it('rejects incompatible flags with hazards', () => {
    const plan = resolveActivationPlan('realtime-relay', {
      WORKERS_ENABLED: false,
      REALTIME_DURABLE_ENABLED: true,
    });
    expect(plan.dedicatedRelayCompatible).toBe(false);
    expect(plan.dedicatedRelayScanning).toBe(false);
    expect(plan.hazards.map((h) => h.code)).toContain('workers_disabled');
  });

  it('flags both hazards when both flags are off', () => {
    const plan = resolveActivationPlan('realtime-relay', {
      WORKERS_ENABLED: false,
      REALTIME_DURABLE_ENABLED: false,
    });
    expect(plan.hazards.map((h) => h.code)).toEqual([
      'workers_disabled',
      'realtime_durable_disabled',
    ]);
  });
});

describe('activation policy — ambiguous / incompatible combos', () => {
  it('flags legacy mute hazard on api', () => {
    const plan = resolveActivationPlan('api', {
      WS_ENABLED: true,
      REALTIME_DURABLE_ENABLED: false,
      INBOX_POLLING_ENABLED: false,
    });
    expect(plan.startupHazards.map((h) => h.code)).toContain('legacy_eventbus_bridge_mute');
  });

  it('detects duplicate realtime owner when embedded and dedicated both present', () => {
    const plan = resolveActivationPlan('worker', {
      WORKERS_ENABLED: true,
      DISABLE_INTERNAL_POLLING: false,
      BACKGROUND_EXECUTION_BACKEND: 'polling',
      REALTIME_EMBEDDED_RELAY_ENABLED: true,
      dedicatedRelayPresent: true,
    });
    expect(plan.embeddedRealtimeRelay).toBe(true);
    expect(plan.duplicateOwners).toContain('realtime-outbox-scan');
  });

  it('detects unowned realtime scan when no owner exists', () => {
    const plan = resolveActivationPlan('worker', {
      WORKERS_ENABLED: true,
      DISABLE_INTERNAL_POLLING: false,
      BACKGROUND_EXECUTION_BACKEND: 'polling',
      REALTIME_EMBEDDED_RELAY_ENABLED: false,
      dedicatedRelayPresent: false,
      REALTIME_DURABLE_ENABLED: true,
    });
    expect(plan.unownedResponsibilities).toContain('realtime-outbox-scan');
  });
});

describe('activation policy — scheduler', () => {
  it('exposes scheduler rescue only for scheduler entrypoint', () => {
    const plan = resolveActivationPlan('scheduler');
    expect(plan.schedulerRescue).toBe(true);
    expect(resolveActivationPlan('worker').schedulerRescue).toBe(false);
  });
});

describe('activation policy — input flexibility', () => {
  it('accepts positional (entrypoint, flags)', () => {
    const plan = resolveActivationPlan('worker', { WORKERS_ENABLED: false });
    expect(plan.internalPolling).toBe(false);
  });

  it('accepts object with process field', () => {
    const plan = resolveActivationPlan({ process: 'api', WS_ENABLED: true });
    expect(plan.webSocketGateway).toBe(true);
  });

  it('accepts nested env object', () => {
    const plan = resolveActivationPlan({ entrypoint: 'worker', env: { DISABLE_INTERNAL_POLLING: true } });
    expect(plan.internalPolling).toBe(false);
  });

  it('parses string booleans', () => {
    const plan = resolveActivationPlan('worker', { WORKERS_ENABLED: 'false' });
    expect(plan.internalPolling).toBe(false);
  });
});
