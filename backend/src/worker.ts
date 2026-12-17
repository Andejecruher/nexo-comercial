import {
  DELIVERY_STATUS_CRON_RECONCILE_BATCH_SIZE,
  DeliveryStatusService,
} from './services/whatsapp/delivery-status.service';
import {
  MEDIA_CRON_RECONCILE_BATCH_SIZE,
  MessageMediaService,
} from './services/media/message-media.service';
import { TicketRepository } from './repositories/ticket.repository';
import { BULK_CRON_CHUNK_SIZE, BulkActionWorker } from './services/bulk/bulk-action-worker.service';
import { ConversationsService } from './services/conversations.service';
import { MessageService } from './services/message.service';
import { MessageRepository } from './repositories/message.repository';
import { historicalPlatformMessagingScope } from './repositories/messaging-scope';
import { historicalPlatformTicketScope } from './repositories/ticket-scope';
import {
  DepartmentRepository,
  HistoricalDepartmentSource,
} from './repositories/department.repository';
import { TicketService } from './services/tickets/ticket.service';
import { ConversationStateMachine } from './services/orchestrator/conversation-state-machine';
import { CampaignWorkerService } from './services/campaigns/campaign-worker.service';
import { BulkActionQueue } from './services/bulk/bulk-action-queue.service';
import { TenantBulkActionService } from './services/bulk/tenant-bulk-action.service';
import { TenantOutboundMessagingService } from './services/tenants/tenant-outbound-messaging.service';
import { TenantOutboundMessagingGate } from './services/tenants/tenant-messaging-availability';
import { OutboxAdmissionService } from './services/events/outbox-admission.service';
import { logLlmSdkReadiness } from './ai/health/llm-sdk.readiness';
import { env } from './config/env.config';
import { InboxProcessorService } from './services/events/inbox-processor.service';
import { InboxEventRetentionService } from './services/events/inbox-event-retention.service';
import { OutboxProcessorService } from './services/events/outbox-processor.service';
import { CampaignExecutionGuard } from './services/campaigns/campaign-execution.guard';
import { ExportProcessorService } from './services/exports/export-processor.service';
import { EXPORT_RECONCILE_BATCH_SIZE } from './services/exports/export-job.service';
import { PostgresRateLimiter } from './services/postgres-rate-limiter.service';
import {
  DistributedRateLimiter,
  outboundMessagePolicy,
} from './services/rate-limit/distributed-rate-limiter.service';
import { RateLimitMaintenanceService } from './services/rate-limit/rate-limit-maintenance.service';
import { OperationalRetentionService } from './services/retention/operational-retention.service';
import { DistributedSemaphore } from './services/concurrency/distributed-semaphore.service';
import { TenantCapabilityService } from './services/tenants/tenant-capability.service';
import { PrismaService } from './services/prisma.service';
import { ConversationRepository } from './repositories/conversation.repository';
import { RealtimeNotifier } from './services/realtime/realtime-notifier.service';
import { createRealtimeMetrics } from './services/realtime/realtime-observability.service';
import { PubSubRealtimeTransport } from './services/realtime/pubsub-realtime-transport.service';
import { createPubSubClient } from './services/realtime/pubsub.util';
import { createWorkerRealtimeRelay } from './services/realtime/realtime-runtime.factory';
import { reconcilePendingBackgroundTasks } from './services/tasks/background-task-reconciler.service';
import { createBackgroundTaskDispatcher } from './services/tasks/cloud-tasks-dispatcher.service';
import { WhatsAppLineConfigResolver } from './services/whatsapp/whatsapp-line-config.resolver';
import { WhatsAppProvider } from './services/whatsapp/whatsapp.provider';
import { createStructuredLogger } from './utils/structured-logger';
import { createWorkerApp } from './worker-app';
import { createAuthorizationInvalidationRuntime } from './services/authorization/authorization-invalidation.runtime';
import { AuthorizationDirtyTracker } from './services/authorization/authorization-invalidation.handlers';
import { PubSubAuthorizationInvalidationTransport } from './services/authorization/authorization-invalidation.pubsub';
import { AiExecutionAuthorization } from './ai/security/ai-execution-authorization';
import { ProviderFactory } from './ai/providers/provider.factory';
import { AiExecutionWorker } from './services/ai/ai-execution-worker';
import { WorkflowExecutionRepository } from './services/workflows/workflow-execution.repository';
import { WorkflowExecutionRunner } from './services/workflows/workflow-execution.runner';
import { WorkflowEffectRuntime } from './services/workflows/workflow-effect.runtime';
import { WorkflowConsumerRuntime } from './services/workflows/workflow-consumer-runtime';
import { DocumentProcessingWorker } from './services/documents/document-processing.worker';
import { DocumentProcessingRepository } from './services/documents/document-processing.repository';
import { AttachmentDocumentSourceReader } from './services/documents/document-source.reader';
import {
  UnavailableDocumentOcrAdapter,
  UnavailableNativePdfExtractor,
} from './services/documents/document-extraction.adapters';
import { DocumentSandboxSupervisor } from './services/documents/sandbox/document-sandbox.supervisor';
import { SandboxedNativePdfExtractor } from './services/documents/sandbox/sandboxed-native-pdf.extractor';
import { SandboxedDocumentOcrAdapter } from './services/documents/sandbox/sandboxed-document-ocr.adapter';
import { DocumentBudgetGuard } from './services/documents/document-budget.guard';
import { ResourceBudgetService } from './services/budgets/resource-budget.service';
import { BoundedGcsDocumentSourceStorage } from './services/documents/document-source.storage';
import { StructuredExtractionWorker } from './services/extraction/structured-extraction.worker';
import { StructuredExtractionRepository } from './services/extraction/structured-extraction.repository';
import { DEFAULT_EXTRACTION_SCHEMA_REGISTRY } from './services/extraction/extraction-schema.registry';
import { UnavailableStructuredExtractionProvider } from './services/extraction/extraction-provider.adapters';
import { QuotationService } from './services/quotations/quotation.service';
import { QuotationRepository } from './services/quotations/quotation.repository';
import { FakeQuotationAdapter } from './services/quotations/quotation-adapter.fake';
import { QUOTATION_LIMITS } from './services/quotations/quotation.contract';

const prisma = new PrismaService();
const log = createStructuredLogger('worker');

/** Umbral de alerta: un handoff a departamento no debe seguir con IA activa 5 min después. */
const STUCK_DEPARTMENT_HANDOFF_THRESHOLD_MS = 5 * 60_000;

async function startWorker(): Promise<void> {
  await prisma.connect();

  await logLlmSdkReadiness();

  const taskDispatcher = createBackgroundTaskDispatcher();
  const campaignProcessor = new CampaignWorkerService(prisma, taskDispatcher);
  let stopCampaignWorker: (() => void) | undefined;
  // Shared by the line resolver and the invalidation runtime: a distributed
  // event marks the line dirty in this process before the next read.
  const authorizationDirtyTracker = new AuthorizationDirtyTracker();
  const whatsappLineConfigResolver = new WhatsAppLineConfigResolver(prisma, authorizationDirtyTracker);
  const rateLimiter = new PostgresRateLimiter(prisma);
  // Un único catálogo de políticas para todos los consumidores del proceso.
  // Las claves de dimensión se derivan de recursos persistidos en cada call
  // site; el limitador no conoce payloads.
  const rateLimitPolicies = [
    outboundMessagePolicy({
      linePerSecond: env.OUTBOUND_LINE_RATE_PER_SECOND,
      burst: env.OUTBOUND_LINE_BURST,
      tenantPerSecond: env.OUTBOUND_TENANT_RATE_PER_SECOND,
      tenantBurst: env.OUTBOUND_TENANT_BURST,
    }),
  ];
  const distributedRateLimiter = new DistributedRateLimiter(prisma, rateLimitPolicies);
  const distributedSemaphore = new DistributedSemaphore(prisma, {
    globalCapacity: env.OUTBOUND_CONCURRENCY_GLOBAL,
    tenantCapacity: env.OUTBOUND_CONCURRENCY_TENANT,
    lineCapacity: env.OUTBOUND_CONCURRENCY_LINE,
    leaseSeconds: env.OUTBOUND_CONCURRENCY_LEASE_SECONDS,
  });
  const rateLimitMaintenance = new RateLimitMaintenanceService(prisma, rateLimitPolicies, {
    counterRetentionHours: env.RATE_LIMIT_COUNTER_RETENTION_HOURS,
    bucketRetentionHours: env.RATE_LIMIT_BUCKET_RETENTION_HOURS,
    batchSize: env.RATE_LIMIT_PRUNE_BATCH_SIZE,
  });
  const operationalRetention = new OperationalRetentionService(prisma);
  const exportProcessor = new ExportProcessorService(prisma);
  const whatsappProvider = new WhatsAppProvider(rateLimiter, whatsappLineConfigResolver);

  const realtimeMetrics = createRealtimeMetrics('worker');
  const realtimeTransport = env.REALTIME_DURABLE_ENABLED
    ? new PubSubRealtimeTransport(
        createPubSubClient({ projectId: env.GCP_PROJECT_ID || undefined }),
      )
    : undefined;
  const realtimeNotifier = new RealtimeNotifier(realtimeTransport, env.REALTIME_DURABLE_ENABLED, {
    metrics: realtimeMetrics,
    prisma,
    immediate: env.REALTIME_IMMEDIATE_PUBLISH_ENABLED,
  });

  const tenantCapabilities = new TenantCapabilityService(prisma);

  // Phase 2.7E: workers receive every invalidation through their own
  // PostgreSQL catch-up; Pub/Sub only accelerates it. The dirty tracker makes
  // subsequent line reads bypass the process cache. The Pub/Sub transport is
  // only wired when the durable realtime gate is on (Phase 5 §5), so a local
  // worker without ADC never initializes the cloud client.
  const invalidationRuntime = createAuthorizationInvalidationRuntime({
    prisma,
    capabilities: tenantCapabilities,
    dirtyTracker: authorizationDirtyTracker,
    ...(env.REALTIME_DURABLE_ENABLED
      ? {
          transport: new PubSubAuthorizationInvalidationTransport(
            createPubSubClient({ projectId: env.GCP_PROJECT_ID || undefined }),
          ),
        }
      : {}),
  });
  await invalidationRuntime.start();
  const invalidationRelayInterval = setInterval(() => {
    void invalidationRuntime.relay?.runCycle().catch(() => {
      log('warn', 'worker.authorization_invalidation_relay_failed');
    });
  }, 5_000);
  invalidationRelayInterval.unref();
  const campaignGuard = new CampaignExecutionGuard(prisma, {
    provider: whatsappProvider,
    capabilities: tenantCapabilities,
    outboundEnabled: () => env.TENANT_OUTBOUND_MESSAGING_ENABLED,
    distributedRateLimiter,
  });
  const outboxProcessor = new OutboxProcessorService(prisma, whatsappProvider, taskDispatcher, {
    pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
    realtimeNotifier,
    tenantCapabilities,
    campaignGuard,
    distributedRateLimiter,
    distributedSemaphore,
  });
  const messageMediaService = new MessageMediaService(
    prisma,
    whatsappProvider,
    realtimeNotifier,
    undefined,
    undefined,
    tenantCapabilities,
  );
  const deliveryStatusService = new DeliveryStatusService(
    prisma,
    new MessageRepository(prisma, historicalPlatformMessagingScope('worker.delivery', 'write')),
    realtimeNotifier,
  );
  const internalPollingEnabled = env.WORKERS_ENABLED && !env.DISABLE_INTERNAL_POLLING;
  const stopMessageMedia = internalPollingEnabled ? messageMediaService.start() : undefined;
  const stopDeliveryStatuses = internalPollingEnabled ? deliveryStatusService.start() : undefined;

  // ── Private workflow/AI consumers (Phase 2.8D.5.1) ────────────────────────
  // Wired behind the existing default-off gates. A declared flag without an
  // actually constructed consumer is never treated as infrastructure.
  const aiWorkerGate =
    env.AI_EXECUTION_WORKER_ENABLED && env.TENANT_PRIVATE_AI_EXECUTION_ENABLED;
  const workflowRunnerGate =
    env.WORKFLOW_EXECUTION_WORKER_ENABLED && env.TENANT_WORKFLOW_EXECUTION_ENABLED;
  if (env.AI_EXECUTION_WORKER_ENABLED && !env.TENANT_PRIVATE_AI_EXECUTION_ENABLED) {
    log('warn', 'worker.ai_execution_worker_declared_without_gate');
  }
  if (env.WORKFLOW_EXECUTION_WORKER_ENABLED && !env.TENANT_WORKFLOW_EXECUTION_ENABLED) {
    log('warn', 'worker.workflow_runner_declared_without_gate');
  }
  const aiWorker = aiWorkerGate
    ? new AiExecutionWorker({
        prisma,
        authorization: new AiExecutionAuthorization(prisma, realtimeNotifier),
        providerFactory: new ProviderFactory(),
        workerId: `worker-${process.pid}`,
      })
    : undefined;
  const workflowRunner = workflowRunnerGate
    ? new WorkflowExecutionRunner(new WorkflowExecutionRepository(prisma, {}, true), {
        workerId: `worker-${process.pid}`,
        effectRuntime: new WorkflowEffectRuntime({
          prisma,
          authorization: new AiExecutionAuthorization(prisma, realtimeNotifier),
          aiConsumerAvailable: () => aiWorker !== undefined && internalPollingEnabled,
        }),
      })
    : undefined;
  // Private document processing (Phase 2.8E.3). The durable orchestration is
  // real; no PDF parser or OCR engine is authorized, so the adapters are the
  // honest `unavailable` implementations. Enabling the worker cannot turn them
  // into a fake extractor: jobs settle as blocked with an explicit reason.
  const documentWorkerGate =
    env.DOCUMENT_PROCESSING_WORKER_ENABLED && env.TENANT_DOCUMENT_PROCESSING_ENABLED;
  if (env.DOCUMENT_PROCESSING_WORKER_ENABLED && !env.TENANT_DOCUMENT_PROCESSING_ENABLED) {
    log('warn', 'worker.document_worker_declared_without_gate');
  }
  // Native PDF parsing is real only when the sandbox flag is on. Even then the
  // worker refuses to parse without a durable budget hold, and an unavailable
  // sandbox keeps the `unavailable` adapter instead of a plain child process.
  // Local OCR has its own default-off gate: installing Tesseract never enables
  // it, and the OCR hold is separate from the native one.
  const documentSandboxEnabled =
    env.DOCUMENT_NATIVE_PDF_SANDBOX_ENABLED && env.TENANT_DOCUMENT_PROCESSING_ENABLED;
  const documentOcrEnabled =
    env.DOCUMENT_LOCAL_OCR_ENABLED && env.TENANT_DOCUMENT_PROCESSING_ENABLED;
  const documentSandbox =
    documentSandboxEnabled || documentOcrEnabled ? new DocumentSandboxSupervisor() : undefined;
  const documentBudgetGuard = documentSandbox
    ? new DocumentBudgetGuard(new ResourceBudgetService(prisma))
    : undefined;
  const documentWorker = documentWorkerGate
    ? new DocumentProcessingWorker({
        prisma,
        reader: new AttachmentDocumentSourceReader(
          prisma,
          new BoundedGcsDocumentSourceStorage(),
        ),
        nativeExtractor:
          documentSandbox && documentSandboxEnabled
            ? new SandboxedNativePdfExtractor(documentSandbox)
            : new UnavailableNativePdfExtractor(),
        ocrAdapter:
          documentSandbox && documentOcrEnabled
            ? new SandboxedDocumentOcrAdapter(documentSandbox)
            : new UnavailableDocumentOcrAdapter(),
        ...(documentBudgetGuard ? { budget: documentBudgetGuard } : {}),
        capabilities: tenantCapabilities,
        gate: () => env.TENANT_DOCUMENT_PROCESSING_ENABLED,
        workerId: `worker-${process.pid}`,
        repository: new DocumentProcessingRepository(prisma),
      })
    : undefined;

  // Structured semantic extraction (Phase 2.8E.4). No real AI provider is
  // integrated, so the configured provider is the honest `unavailable`
  // adapter: enabling the worker settles jobs as blocked instead of pretending
  // a model produced data. The fake providers exist only in tests.
  const extractionWorkerGate =
    env.STRUCTURED_EXTRACTION_WORKER_ENABLED && env.TENANT_STRUCTURED_EXTRACTION_ENABLED;
  if (
    env.STRUCTURED_EXTRACTION_WORKER_ENABLED &&
    !env.TENANT_STRUCTURED_EXTRACTION_ENABLED
  ) {
    log('warn', 'worker.extraction_worker_declared_without_gate');
  }
  const extractionWorker = extractionWorkerGate
    ? new StructuredExtractionWorker({
        prisma,
        provider: new UnavailableStructuredExtractionProvider(),
        registry: DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
        capabilities: tenantCapabilities,
        gate: () => env.TENANT_STRUCTURED_EXTRACTION_ENABLED,
        workerId: `worker-${process.pid}`,
        repository: new StructuredExtractionRepository(prisma),
      })
    : undefined;

  // Durable quotation request consumer (Phase 2.8E.5). It only runs when the
  // case surface, the simulated adapter and the worker declaration are all on;
  // the adapter is the deterministic fake, never a real multicotizador. A
  // declared flag with no constructed consumer is a configuration error, not
  // infrastructure.
  const quotationWorkerGate =
    env.QUOTATION_REQUEST_WORKER_ENABLED &&
    env.TENANT_QUOTATION_CASES_ENABLED &&
    env.QUOTATION_SIMULATED_ADAPTER_ENABLED;
  if (env.QUOTATION_REQUEST_WORKER_ENABLED && !env.TENANT_QUOTATION_CASES_ENABLED) {
    log('warn', 'worker.quotation_worker_declared_without_gate');
  }
  const quotationRepository = quotationWorkerGate
    ? new QuotationRepository(prisma, {
        maxInFlightPerTenant: env.QUOTATION_MAX_IN_FLIGHT_PER_TENANT,
      })
    : undefined;
  const quotationService = quotationRepository
    ? new QuotationService({
        repository: quotationRepository,
        adapter: new FakeQuotationAdapter(),
        gate: () => env.TENANT_QUOTATION_CASES_ENABLED,
        simulatedAdapterGate: () => env.QUOTATION_SIMULATED_ADAPTER_ENABLED,
        consumerAvailable: () => env.QUOTATION_REQUEST_WORKER_ENABLED,
      })
    : undefined;
  const quotationWorker =
    quotationService && quotationRepository
      ? {
          // Recovery and deadline expiry share the consumer cycle, as in the
          // other durable workers: an expired lease is reclaimed and an
          // overdue request becomes terminal instead of staying pending.
          runOnce: async () => {
            await quotationRepository.expireDeadlines();
            await quotationRepository.recoverExpired({
              maxAttempts: QUOTATION_LIMITS.requestMaxAttempts,
            });
            return quotationService.processNext(`worker-${process.pid}`);
          },
        }
      : undefined;

  const workflowConsumers = new WorkflowConsumerRuntime({
    enabled: internalPollingEnabled,
    pollIntervalMs: env.WORKFLOW_CONSUMER_POLL_INTERVAL_MS,
    runner: { gate: workflowRunnerGate, consumer: workflowRunner },
    aiWorker: { gate: aiWorkerGate, consumer: aiWorker },
    documentWorker: { gate: documentWorkerGate, consumer: documentWorker },
    extractionWorker: { gate: extractionWorkerGate, consumer: extractionWorker },
    quotationWorker: { gate: quotationWorkerGate, consumer: quotationWorker },
  });
  workflowConsumers.start();

  const inboxProcessor = new InboxProcessorService(
    prisma,
    whatsappProvider,
    outboxProcessor,
    realtimeNotifier,
    taskDispatcher,
    undefined,
    undefined,
    { pollIntervalMs: env.INBOX_POLL_INTERVAL_MS, tenantCapabilities },
  );
  const realtimeRelayFactory = createWorkerRealtimeRelay({
    realtimeDurableEnabled: env.REALTIME_DURABLE_ENABLED,
    workersEnabled: env.WORKERS_ENABLED,
    transport: realtimeTransport,
    prisma,
    pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
    instanceId: `worker-${process.pid}`,
    metrics: realtimeMetrics,
  });
  let relayInterval: NodeJS.Timeout | undefined;
  let stopExportWorker: (() => void) | undefined;
  let exportReconcileInterval: NodeJS.Timeout | undefined;
  let attendanceReconcileInterval: NodeJS.Timeout | undefined;
  let stopInboxRetention: (() => void) | undefined;

  if (!internalPollingEnabled) {
    log('warn', 'worker.idle', undefined, {
      reason: env.WORKERS_ENABLED ? 'internal_polling_disabled' : 'workers_disabled',
    });
  } else if (env.BACKGROUND_EXECUTION_BACKEND === 'polling') {
    if (env.OUTBOX_POLLING_ENABLED) outboxProcessor.start();
    if (env.INBOX_POLLING_ENABLED) inboxProcessor.start();
    stopExportWorker = exportProcessor.startWorker();
    stopCampaignWorker = campaignProcessor.start();

    if (realtimeRelayFactory) {
      relayInterval = realtimeRelayFactory.start();
    }
  }

  if (internalPollingEnabled) {
    stopInboxRetention = new InboxEventRetentionService(prisma).start();
  }
  const reconcileBackgroundTasks = () => reconcilePendingBackgroundTasks(prisma, taskDispatcher);
  if (internalPollingEnabled) {
    exportReconcileInterval = setInterval(() => {
      void exportProcessor.reconcile().catch((error: unknown) =>
        log('error', 'worker.export_reconcile_failed', undefined, {
          errorType: error instanceof Error ? error.name : 'UnknownError',
        }),
      );
    }, env.EXPORT_RECONCILE_INTERVAL_MS);
    exportReconcileInterval.unref();
  }
  const conversationRepo = new ConversationRepository(
    prisma,
    historicalPlatformMessagingScope('worker.bulk', 'write'),
  );
  const bulkMessageRepo = new MessageRepository(
    prisma,
    historicalPlatformMessagingScope('worker.bulk', 'write'),
  );
  const bulkTicketScope = historicalPlatformTicketScope('worker.bulk', 'write');
  const bulkTickets = new TicketService(
    new TicketRepository(prisma, bulkTicketScope),
    bulkTicketScope,
    realtimeNotifier,
    prisma,
  );
  const tenantOutboundGate = TenantOutboundMessagingGate.fromServerConfig();
  const tenantBulk = new TenantBulkActionService(
    prisma,
    new BulkActionQueue(prisma),
    {
      service: new TenantOutboundMessagingService(
        prisma,
        outboxProcessor,
        tenantOutboundGate,
        new OutboxAdmissionService(prisma, { limit: env.OUTBOUND_TENANT_QUEUE_LIMIT }),
      ),
      gate: tenantOutboundGate,
    },
    tenantCapabilities,
    realtimeNotifier,
  );
  const bulkWorker = new BulkActionWorker(
    prisma,
    new ConversationsService(
      conversationRepo,
      new ConversationStateMachine(conversationRepo),
      realtimeNotifier,
      prisma,
      bulkTickets,
      bulkMessageRepo,
      new HistoricalDepartmentSource(new DepartmentRepository(prisma)),
    ),
    new MessageService(
      bulkMessageRepo,
      outboxProcessor,
      realtimeNotifier,
      prisma,
      whatsappProvider,
      bulkTickets,
    ),
    bulkTickets,
    tenantBulk,
  );
  // Durable PostgreSQL queue is polled only while autonomous polling is enabled.
  if (internalPollingEnabled) bulkWorker.start();

  const reconcileCareMode = async (): Promise<{
    reconciled: number;
    stuckDepartmentHandoffs: number;
  }> => {
    const reconciled = await conversationRepo.reconcileAttendanceMode();
    if (reconciled > 0) {
      log('warn', 'worker.attendance_reconciled', undefined, { count: reconciled });
    }
    const stuck = await conversationRepo.findStuckDepartmentHandoffs(
      STUCK_DEPARTMENT_HANDOFF_THRESHOLD_MS,
    );
    if (stuck.length > 0) {
      log('warn', 'worker.attendance.stuck_department_handoffs', undefined, {
        count: stuck.length,
        conversationIds: stuck.map((conversation) => conversation.id),
      });
    }
    return { reconciled, stuckDepartmentHandoffs: stuck.length };
  };

  if (internalPollingEnabled) {
    attendanceReconcileInterval = setInterval(() => {
      void reconcileCareMode().catch((error: unknown) =>
        log('error', 'worker.attendance_reconcile_failed', undefined, {
          errorType: error instanceof Error ? error.name : 'UnknownError',
        }),
      );
    }, env.ATTENDANCE_RECONCILE_INTERVAL_MS);
    attendanceReconcileInterval.unref();
  }
  if (internalPollingEnabled) {
    const reconciliation = await reconcileBackgroundTasks();
    if (reconciliation.attempted) {
      log('info', 'worker.tasks_reconciled', undefined, reconciliation);
    }
  }

  const app = createWorkerApp({
    prisma,
    inboxProcessor,
    outboxProcessor,
    realtimeRelay: realtimeRelayFactory?.relay,
    exportProcessor,
    campaignProcessor,
    syncMedia: () => messageMediaService.reconcile(MEDIA_CRON_RECONCILE_BATCH_SIZE),
    syncDeliveryStatus: () =>
      deliveryStatusService.reconcile(DELIVERY_STATUS_CRON_RECONCILE_BATCH_SIZE),
    processBulkActions: () => bulkWorker.tick(BULK_CRON_CHUNK_SIZE),
    cleanupExports: () => exportProcessor.reconcile(EXPORT_RECONCILE_BATCH_SIZE),
    cleanupRateLimits: () => rateLimitMaintenance.run(),
    retentionMaintenance: () => operationalRetention.run(),
    reconcileCareMode,
    reconcileBackgroundTasks,
    healthMetadata: {
      workersEnabled: env.WORKERS_ENABLED,
      internalPollingDisabled: env.DISABLE_INTERNAL_POLLING,
      backgroundExecutionBackend: env.BACKGROUND_EXECUTION_BACKEND,
    },
  });

  const healthPort = process.env.PORT ? env.PORT : env.WORKER_HEALTH_PORT;
  const healthServer = app.listen(healthPort, () => {
    log('info', 'worker.started', undefined, {
      workerHealthPort: healthPort,
      workersEnabled: env.WORKERS_ENABLED,
      backgroundExecutionBackend: env.BACKGROUND_EXECUTION_BACKEND,
      logLevel: env.LOG_LEVEL,
      inboxPollIntervalMs: env.INBOX_POLL_INTERVAL_MS,
      outboxPollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
    });
  });

  let isShuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (isShuttingDown) {
      log('debug', 'worker.shutdown_signal_ignored', undefined, { signal });
      return;
    }
    isShuttingDown = true;

    log('info', 'worker.stopping', undefined, { signal });
    inboxProcessor.stop();
    outboxProcessor.stop();
    invalidationRuntime.stop();
    clearInterval(invalidationRelayInterval);
    if (relayInterval) {
      clearInterval(relayInterval);
    }
    if (exportReconcileInterval) clearInterval(exportReconcileInterval);
    if (attendanceReconcileInterval) clearInterval(attendanceReconcileInterval);
    stopExportWorker?.();
    stopCampaignWorker?.();
    stopMessageMedia?.();
    stopDeliveryStatuses?.();
    stopInboxRetention?.();

    const forceExit = setTimeout(() => {
      log('error', 'worker.shutdown_timeout', undefined, {
        timeoutMs: env.SHUTDOWN_TIMEOUT_MS,
      });
      process.exit(1);
    }, env.SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();

    healthServer.close(() => {
      Promise.resolve()
        .then(() => bulkWorker.stop())
        .then(() => workflowConsumers.stop())
        .then(() => realtimeTransport?.dispose())
        .then(() => prisma.disconnect())
        .then(() => {
          clearTimeout(forceExit);
          log('info', 'worker.stopped');
          process.exit(0);
        })
        .catch((err: unknown) => {
          clearTimeout(forceExit);
          log('error', 'worker.shutdown_failed', undefined, {
            errorType: err instanceof Error ? err.name : 'UnknownError',
          });
          process.exit(1);
        });
    });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason: unknown) => {
  log('error', 'worker.unhandled_rejection', undefined, {
    errorType: reason instanceof Error ? reason.name : 'UnknownError',
    message: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
  process.exit(1);
});

process.on('uncaughtException', (err: Error) => {
  log('error', 'worker.uncaught_exception', undefined, {
    errorType: err.name,
    message: err.message,
    stack: err.stack,
  });
  process.exit(1);
});

startWorker().catch((err: unknown) => {
  log('error', 'worker.start_failed', undefined, {
    errorType: err instanceof Error ? err.name : 'UnknownError',
    message: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
