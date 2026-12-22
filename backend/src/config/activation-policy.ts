/**
 * Central, deterministic activation policy for Nexo Comercial background processing.
 *
 * Single source of truth for deciding which responsibilities a given process
 * (entrypoint) may assume based on its effective configuration. Pure: no env
 * reads, no connections, no timers, testable without external services.
 */

export type ActivationEntrypoint = 'api' | 'worker' | 'realtime-relay' | 'relay' | 'scheduler';

export type ActivationBackend = 'polling' | 'cloud_tasks';

export interface ActivationFlags {
  workersEnabled?: boolean;
  disableInternalPolling?: boolean;
  backgroundExecutionBackend?: ActivationBackend;
  BACKGROUND_EXECUTION_BACKEND?: ActivationBackend;

  inboxPollingEnabled?: boolean;
  INBOX_POLLING_ENABLED?: boolean;
  outboxPollingEnabled?: boolean;
  OUTBOX_POLLING_ENABLED?: boolean;

  realtimeDurableEnabled?: boolean;
  REALTIME_DURABLE_ENABLED?: boolean;
  realtimeEmbeddedRelayEnabled?: boolean;
  REALTIME_EMBEDDED_RELAY_ENABLED?: boolean;
  realtimeRelayAvailable?: boolean;
  relayAvailable?: boolean;
  dedicatedRelayPresent?: boolean;
  dedicatedRelayEnabled?: boolean;

  wsEnabled?: boolean;
  WS_ENABLED?: boolean;
  gatewayAvailable?: boolean;

  WORKERS_ENABLED?: boolean;
  DISABLE_INTERNAL_POLLING?: boolean;
}

export interface ActivationInput extends ActivationFlags {
  entrypoint?: ActivationEntrypoint;
  process?: ActivationEntrypoint;
  role?: ActivationEntrypoint;
  processType?: ActivationEntrypoint;
  kind?: ActivationEntrypoint;
  name?: ActivationEntrypoint;
  entryPoint?: ActivationEntrypoint;

  env?: ActivationFlags & Record<string, unknown>;
  config?: ActivationFlags & Record<string, unknown>;
  flags?: ActivationFlags & Record<string, unknown>;
}

export interface ActivationHazard {
  code: string;
  message: string;
}

export interface ActivationPlan {
  entrypoint: ActivationEntrypoint;
  normalizedEntrypoint: 'api' | 'worker' | 'realtime-relay' | 'scheduler';

  internalPolling: boolean;
  internalPollingEnabled: boolean;

  inboxPolling: boolean;
  inboxPollingEnabled: boolean;
  runInboxPolling: boolean;

  outboxPolling: boolean;
  outboxPollingEnabled: boolean;
  runOutboxPolling: boolean;

  exportWorker: boolean;
  exportWorkerEnabled: boolean;
  runExportWorker: boolean;

  campaignWorker: boolean;
  campaignWorkerEnabled: boolean;
  runCampaignWorker: boolean;

  bulkWorker: boolean;
  bulkWorkerEnabled: boolean;
  runBulkWorker: boolean;

  messageMediaPolling: boolean;
  mediaPolling: boolean;
  mediaPollingEnabled: boolean;
  runMessageMediaPolling: boolean;

  deliveryStatusPolling: boolean;
  runDeliveryStatusPolling: boolean;

  exportReconcile: boolean;
  exportReconcileEnabled: boolean;
  runExportReconcile: boolean;

  attendanceReconcile: boolean;
  attendanceReconcileEnabled: boolean;
  runAttendanceReconcile: boolean;
  careModeReconcile: boolean;

  bulkActionsPolling: boolean;
  runBulkActions: boolean;

  startupReconciliation: boolean;
  runStartupReconciliation: boolean;

  embeddedRealtimeRelay: boolean;
  embeddedRelay: boolean;
  realtimeEmbeddedRelay: boolean;
  runEmbeddedRealtimeRelay: boolean;

  webSocketGateway: boolean;
  websocketGateway: boolean;
  wsGateway: boolean;

  apiRealtimeSubscriber: boolean;
  realtimeSubscriber: boolean;
  durableRealtimeSubscriber: boolean;

  pubSubPushRouter: boolean;
  pubsubRouter: boolean;
  pubSubRouter: boolean;

  apiDomainPolling: boolean;

  dedicatedRelay: boolean;
  dedicatedRelayCompatible: boolean;
  dedicatedRelayScanning: boolean;
  relayCompatible: boolean;
  relayScanning: boolean;

  workerTaskHandlers: boolean;
  taskHandlersEnabled: boolean;
  workerHealthServer: boolean;
  healthServer: boolean;

  schedulerRescue: boolean;
  externalScheduler: boolean;

  hazards: ActivationHazard[];
  startupHazards: ActivationHazard[];
  relayHazards: ActivationHazard[];
  duplicateOwners: string[];
  duplicates: string[];
  duplicateOwnersDetected: string[];
  unownedResponsibilities: string[];
  unowned: string[];
  missingOwners: string[];

  owners: Record<string, string>;

  activeResponsibilities: string[];
  responsibilities: string[];
}

function bool(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'y', 'on'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'n', 'off'].includes(normalized)) return false;
  }
  if (typeof value === 'number') return value !== 0;
  return fallback;
}

function str(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  return fallback;
}

function pick(flags: Record<string, unknown> | undefined, camel: string, upper: string, fallback: unknown): unknown {
  if (!flags) return fallback;
  if (flags[camel] !== undefined) return flags[camel];
  if (flags[upper] !== undefined) return flags[upper];
  return fallback;
}

function normalizeInput(...args: unknown[]): { entrypoint: ActivationEntrypoint; flags: Record<string, unknown> } {
  let entrypoint: unknown;
  let raw: Record<string, unknown> = {};

  if (typeof args[0] === 'string') {
    entrypoint = args[0];
    if (args[1] && typeof args[1] === 'object') raw = args[1] as Record<string, unknown>;
  } else if (args[0] && typeof args[0] === 'object') {
    const o = args[0] as Record<string, unknown>;
    entrypoint = o.entrypoint ?? o.process ?? o.role ?? o.processType ?? o.kind ?? o.name ?? o.entryPoint;
    const nested = (o.env ?? o.config ?? o.flags) as Record<string, unknown> | undefined;
    if (nested && typeof nested === 'object') raw = { ...nested, ...o };
    else raw = o;
  }

  if (entrypoint === undefined || entrypoint === null || entrypoint === '') {
    entrypoint = 'worker';
  }

  const ep = String(entrypoint).trim().toLowerCase();
  const normalizedEntrypoint: ActivationEntrypoint =
    ep === 'relay' || ep === 'realtime' ? 'realtime-relay' :
    (['api', 'worker', 'realtime-relay', 'scheduler'].includes(ep) ? (ep as ActivationEntrypoint) : 'worker');

  return { entrypoint: normalizedEntrypoint, flags: raw };
}

function dedicatedRelayHazards(workersEnabled: boolean, realtimeDurableEnabled: boolean): ActivationHazard[] {
  const hazards: ActivationHazard[] = [];
  if (!workersEnabled) {
    hazards.push({ code: 'workers_disabled', message: 'WORKERS_ENABLED=false: el relay dedicado no debe escanear la outbox.' });
  }
  if (!realtimeDurableEnabled) {
    hazards.push({ code: 'realtime_durable_disabled', message: 'REALTIME_DURABLE_ENABLED=false: no hay outbox durable que recuperar.' });
  }
  return hazards;
}

function realtimeStartupHazardsList(flags: {
  role: 'api' | 'worker';
  wsEnabled: boolean;
  realtimeDurableEnabled: boolean;
  inboxPollingEnabled: boolean;
}): ActivationHazard[] {
  if (
    flags.role === 'api' &&
    flags.wsEnabled &&
    !flags.realtimeDurableEnabled &&
    !flags.inboxPollingEnabled
  ) {
    return [
      {
        code: 'legacy_eventbus_bridge_mute',
        message:
          'WS_ENABLED=true con REALTIME_DURABLE_ENABLED=false e INBOX_POLLING_ENABLED=false: ' +
          'el puente legacy eventBus->socket queda mudo.',
      },
    ];
  }
  return [];
}

export function resolveActivationPlan(...args: unknown[]): ActivationPlan {
  const { entrypoint, flags } = normalizeInput(...args);

  const isApi = entrypoint === 'api';
  const isWorker = entrypoint === 'worker';
  const isRelay = entrypoint === 'realtime-relay';
  const isScheduler = entrypoint === 'scheduler';

  const normalizedEntrypoint: ActivationPlan['normalizedEntrypoint'] = isApi
    ? 'api'
    : isWorker
      ? 'worker'
      : isRelay
        ? 'realtime-relay'
        : 'scheduler';

  const workersEnabled = bool(pick(flags, 'workersEnabled', 'WORKERS_ENABLED', true), true);
  const disableInternalPolling = bool(pick(flags, 'disableInternalPolling', 'DISABLE_INTERNAL_POLLING', false), false);
  const backgroundExecutionBackend = str(
    pick(flags, 'backgroundExecutionBackend', 'BACKGROUND_EXECUTION_BACKEND', 'polling'),
    'polling',
  ) as ActivationBackend;

  const inboxPollingFlag = bool(pick(flags, 'inboxPollingEnabled', 'INBOX_POLLING_ENABLED', true), true);
  const outboxPollingFlag = bool(pick(flags, 'outboxPollingEnabled', 'OUTBOX_POLLING_ENABLED', true), true);

  const realtimeDurableEnabled = bool(pick(flags, 'realtimeDurableEnabled', 'REALTIME_DURABLE_ENABLED', true), true);
  const realtimeEmbeddedRelayEnabled = bool(
    pick(flags, 'realtimeEmbeddedRelayEnabled', 'REALTIME_EMBEDDED_RELAY_ENABLED', true),
    true,
  );
  const realtimeRelayAvailable = bool(
    pick(flags, 'realtimeRelayAvailable', 'relayAvailable', true),
    true,
  );
  const dedicatedRelayPresent = bool(pick(flags, 'dedicatedRelayPresent', 'dedicatedRelayEnabled', false), false);

  const wsEnabled = bool(pick(flags, 'wsEnabled', 'WS_ENABLED', isApi), isApi);
  const gatewayAvailable = bool(pick(flags, 'gatewayAvailable', 'GATEWAY_AVAILABLE', wsEnabled), wsEnabled);

  const backendPolling = backgroundExecutionBackend === 'polling';
  const internalPollingEnabled = isWorker && workersEnabled && !disableInternalPolling;

  const inboxPolling = isWorker && internalPollingEnabled && backendPolling && inboxPollingFlag;
  const outboxPolling = isWorker && internalPollingEnabled && backendPolling && outboxPollingFlag;
  const exportWorker = isWorker && internalPollingEnabled && backendPolling;
  const campaignWorker = isWorker && internalPollingEnabled && backendPolling;
  const bulkWorker = isWorker && internalPollingEnabled;
  const messageMediaPolling = isWorker && internalPollingEnabled;
  const deliveryStatusPolling = isWorker && internalPollingEnabled;
  const exportReconcile = isWorker && internalPollingEnabled;
  const attendanceReconcile = isWorker && internalPollingEnabled;
  const bulkActionsPolling = isWorker && internalPollingEnabled;
  const startupReconciliation = isWorker ? internalPollingEnabled : isApi;

  const relayAvailableForEmbedded =
    realtimeRelayAvailable && realtimeDurableEnabled && workersEnabled;
  const embeddedRealtimeRelay =
    isWorker &&
    internalPollingEnabled &&
    backendPolling &&
    realtimeEmbeddedRelayEnabled &&
    relayAvailableForEmbedded;

  const relayHazards = isRelay
    ? dedicatedRelayHazards(workersEnabled, realtimeDurableEnabled)
    : [];
  const dedicatedRelayCompatible = isRelay && relayHazards.length === 0;
  const dedicatedRelay = isRelay;
  const dedicatedRelayScanning = isRelay && dedicatedRelayCompatible;

  const webSocketGateway = isApi && wsEnabled;
  const apiRealtimeSubscriber = isApi && realtimeDurableEnabled && wsEnabled && gatewayAvailable;
  const pubSubPushRouter = isApi;

  const apiDomainPolling = false;

  const startupHazards = realtimeStartupHazardsList({
    role: isApi ? 'api' : 'worker',
    wsEnabled,
    realtimeDurableEnabled,
    inboxPollingEnabled: inboxPollingFlag,
  });

  const hazards = [...relayHazards, ...startupHazards];

  const workerTaskHandlers = isWorker;
  const workerHealthServer = isWorker;

  const schedulerRescue = isScheduler;

  const duplicateOwners: string[] = [];
  const unownedResponsibilities: string[] = [];
  const owners: Record<string, string> = {};

  if (isWorker) {
    if (embeddedRealtimeRelay) owners['realtime-outbox-scan'] = 'worker-embedded-relay';
    else if (dedicatedRelayPresent) owners['realtime-outbox-scan'] = 'dedicated-relay';
    else if (realtimeDurableEnabled && workersEnabled) owners['realtime-outbox-scan'] = 'none';
  } else if (isRelay) {
    if (dedicatedRelayScanning) owners['realtime-outbox-scan'] = 'dedicated-relay';
  } else if (isApi) {
    owners['realtime-outbox-scan'] = 'none';
  }

  if (isWorker && embeddedRealtimeRelay && dedicatedRelayPresent) {
    duplicateOwners.push('realtime-outbox-scan');
  }
  if (isWorker && !embeddedRealtimeRelay && !dedicatedRelayPresent && realtimeDurableEnabled && workersEnabled) {
    unownedResponsibilities.push('realtime-outbox-scan');
  }

  if (isApi && apiDomainPolling) {
    duplicateOwners.push('api-domain-polling');
  }

  const activeResponsibilities: string[] = [];
  if (internalPollingEnabled) activeResponsibilities.push('internal-polling');
  if (inboxPolling) activeResponsibilities.push('inbox-polling');
  if (outboxPolling) activeResponsibilities.push('outbox-polling');
  if (exportWorker) activeResponsibilities.push('export-worker');
  if (campaignWorker) activeResponsibilities.push('campaign-worker');
  if (bulkWorker) activeResponsibilities.push('bulk-worker');
  if (messageMediaPolling) activeResponsibilities.push('message-media-polling');
  if (deliveryStatusPolling) activeResponsibilities.push('delivery-status-polling');
  if (exportReconcile) activeResponsibilities.push('export-reconcile');
  if (attendanceReconcile) activeResponsibilities.push('attendance-reconcile');
  if (bulkActionsPolling) activeResponsibilities.push('bulk-actions-polling');
  if (startupReconciliation) activeResponsibilities.push('startup-reconciliation');
  if (embeddedRealtimeRelay) activeResponsibilities.push('embedded-realtime-relay');
  if (webSocketGateway) activeResponsibilities.push('websocket-gateway');
  if (apiRealtimeSubscriber) activeResponsibilities.push('api-realtime-subscriber');
  if (pubSubPushRouter) activeResponsibilities.push('pubsub-push-router');
  if (dedicatedRelayScanning) activeResponsibilities.push('dedicated-realtime-relay');
  if (workerTaskHandlers) activeResponsibilities.push('worker-task-handlers');
  if (workerHealthServer) activeResponsibilities.push('worker-health-server');
  if (schedulerRescue) activeResponsibilities.push('scheduler-rescue');

  const plan: ActivationPlan = {
    entrypoint,
    normalizedEntrypoint,

    internalPolling: internalPollingEnabled,
    internalPollingEnabled,

    inboxPolling,
    inboxPollingEnabled: inboxPolling,
    runInboxPolling: inboxPolling,

    outboxPolling,
    outboxPollingEnabled: outboxPolling,
    runOutboxPolling: outboxPolling,

    exportWorker,
    exportWorkerEnabled: exportWorker,
    runExportWorker: exportWorker,

    campaignWorker,
    campaignWorkerEnabled: campaignWorker,
    runCampaignWorker: campaignWorker,

    bulkWorker,
    bulkWorkerEnabled: bulkWorker,
    runBulkWorker: bulkWorker,

    messageMediaPolling,
    mediaPolling: messageMediaPolling,
    mediaPollingEnabled: messageMediaPolling,
    runMessageMediaPolling: messageMediaPolling,

    deliveryStatusPolling,
    runDeliveryStatusPolling: deliveryStatusPolling,

    exportReconcile,
    exportReconcileEnabled: exportReconcile,
    runExportReconcile: exportReconcile,

    attendanceReconcile,
    attendanceReconcileEnabled: attendanceReconcile,
    runAttendanceReconcile: attendanceReconcile,
    careModeReconcile: attendanceReconcile,

    bulkActionsPolling,
    runBulkActions: bulkActionsPolling,

    startupReconciliation,
    runStartupReconciliation: startupReconciliation,

    embeddedRealtimeRelay,
    embeddedRelay: embeddedRealtimeRelay,
    realtimeEmbeddedRelay: embeddedRealtimeRelay,
    runEmbeddedRealtimeRelay: embeddedRealtimeRelay,

    webSocketGateway,
    websocketGateway: webSocketGateway,
    wsGateway: webSocketGateway,

    apiRealtimeSubscriber,
    realtimeSubscriber: apiRealtimeSubscriber,
    durableRealtimeSubscriber: apiRealtimeSubscriber,

    pubSubPushRouter,
    pubsubRouter: pubSubPushRouter,
    pubSubRouter: pubSubPushRouter,

    apiDomainPolling,

    dedicatedRelay,
    dedicatedRelayCompatible,
    dedicatedRelayScanning,
    relayCompatible: dedicatedRelayCompatible,
    relayScanning: dedicatedRelayScanning,

    workerTaskHandlers,
    taskHandlersEnabled: workerTaskHandlers,
    workerHealthServer,
    healthServer: workerHealthServer,

    schedulerRescue,
    externalScheduler: schedulerRescue,

    hazards,
    startupHazards,
    relayHazards: relayHazards,
    duplicateOwners,
    duplicates: duplicateOwners,
    duplicateOwnersDetected: duplicateOwners,
    unownedResponsibilities,
    unowned: unownedResponsibilities,
    missingOwners: unownedResponsibilities,

    owners,

    activeResponsibilities,
    responsibilities: activeResponsibilities,
  };

  return plan;
}

export const getActivationPlan = resolveActivationPlan;
export const resolveProcessActivation = resolveActivationPlan;
export const getProcessActivation = resolveActivationPlan;
export const activationPlan = resolveActivationPlan;

export const activationPolicy = {
  resolve: resolveActivationPlan,
  resolveActivationPlan,
  getActivationPlan,
  resolveProcessActivation,
  getProcessActivation,
};

export default resolveActivationPlan;
