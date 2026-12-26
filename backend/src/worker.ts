import { performance } from 'node:perf_hooks';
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
import { DepartmentRepository } from './repositories/department.repository';
import { DepartmentsService } from './services/departments.service';
import { TicketService } from './services/tickets/ticket.service';
import { ConversationStateMachine } from './services/orchestrator/conversation-state-machine';
import { CampaignWorkerService } from './services/campaigns/campaign-worker.service';
import { WhatsAppQuotaService } from './services/whatsapp/whatsapp-quota.service';
import { logLlmSdkReadiness } from './ai/health/llm-sdk.readiness';
import { env } from './config/env.config';
import { resolveActivationPlan } from './config/activation-policy';
import { initProcessLifecycle, getProcessLifecycle } from './utils/process-lifecycle';
import { createEarlySignalCapture } from './utils/early-signal-capture';
import { runAsSystem, runWithTenant } from './database/tenant-context';
import { InboxProcessorService } from './services/events/inbox-processor.service';
import { OutboxProcessorService } from './services/events/outbox-processor.service';
import { ExportProcessorService } from './services/exports/export-processor.service';
import { EXPORT_RECONCILE_BATCH_SIZE } from './services/exports/export-job.service';
import { PostgresRateLimiter } from './services/postgres-rate-limiter.service';
import { PrismaService } from './services/prisma.service';
import { ConversationRepository } from './repositories/conversation.repository';
import { RealtimeNotifier } from './services/realtime/realtime-notifier.service';
import { createRealtimeMetrics } from './services/realtime/realtime-observability.service';
import { PubSubRealtimeTransport } from './services/realtime/pubsub-realtime-transport.service';
import { createPubSubClient } from './services/realtime/pubsub.util';
import {
  createWorkerRealtimeRelay,
} from './services/realtime/realtime-runtime.factory';
import { reconcilePendingBackgroundTasks } from './services/tasks/background-task-reconciler.service';
import { createBackgroundTaskDispatcher } from './services/tasks/cloud-tasks-dispatcher.service';
import { WhatsAppLineConfigResolver } from './services/whatsapp/whatsapp-line-config.resolver';
import { WhatsAppProvider } from './services/whatsapp/whatsapp.provider';
import { createStructuredLogger } from './utils/structured-logger';
import { createWorkerApp } from './worker-app';

const prisma = new PrismaService();
const log = createStructuredLogger('worker');

/** Umbral de alerta: un handoff a departamento no debe seguir con IA activa 5 min después. */
const STUCK_DEPARTMENT_HANDOFF_THRESHOLD_MS = 5 * 60_000;

async function startWorker(): Promise<void> {
  const lifecycle = initProcessLifecycle(env.SHUTDOWN_TIMEOUT_MS);
  lifecycle.markStarting();

  // Register termination handlers early so signals during startup are captured.
  const earlySignals = createEarlySignalCapture(lifecycle);

  await prisma.connect();

  await logLlmSdkReadiness();

  const taskDispatcher = createBackgroundTaskDispatcher();
  const whatsappLineConfigResolver = new WhatsAppLineConfigResolver(prisma);
  const rateLimiter = new PostgresRateLimiter(prisma);
  const whatsappQuotaService = new WhatsAppQuotaService(prisma);
  const campaignProcessor = new CampaignWorkerService(prisma, taskDispatcher, whatsappQuotaService);
  let stopCampaignWorker: (() => void) | undefined;
  const exportProcessor = new ExportProcessorService(prisma);
  const whatsappProvider = new WhatsAppProvider(rateLimiter, whatsappLineConfigResolver, whatsappQuotaService);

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

  const outboxProcessor = new OutboxProcessorService(prisma, whatsappProvider, taskDispatcher, {
    pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
    realtimeNotifier,
    quotaService: whatsappQuotaService,
    lineResolver: whatsappLineConfigResolver,
  });
  const messageMediaService = new MessageMediaService(prisma, whatsappProvider, realtimeNotifier);
  const deliveryStatusService = new DeliveryStatusService(
    prisma,
    new MessageRepository(prisma),
    realtimeNotifier,
  );
  const activation = resolveActivationPlan('worker', env);
  const internalPollingEnabled = activation.internalPollingEnabled;
  const earlyDraining = () => lifecycle.getState() === 'draining';
  const stopMessageMedia =
    activation.messageMediaPolling && !earlyDraining() ? messageMediaService.start() : undefined;
  const stopDeliveryStatuses =
    activation.deliveryStatusPolling && !earlyDraining()
      ? deliveryStatusService.start()
      : undefined;
  const inboxProcessor = new InboxProcessorService(
    prisma,
    whatsappProvider,
    outboxProcessor,
    realtimeNotifier,
    taskDispatcher,
    undefined,
    undefined,
    { pollIntervalMs: env.INBOX_POLL_INTERVAL_MS },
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
  let embeddedRelayActive = false;
  let stopExportWorker: (() => void) | undefined;
  let exportReconcileInterval: NodeJS.Timeout | undefined;
  let attendanceReconcileInterval: NodeJS.Timeout | undefined;

  const startupDraining = earlyDraining();
  if (startupDraining) {
    log('warn', 'worker.startup_draining', undefined, {
      reason: 'signal_captured_before_startup_completed',
    });
  } else if (!internalPollingEnabled) {
    log('warn', 'worker.idle', undefined, {
      reason: env.WORKERS_ENABLED ? 'internal_polling_disabled' : 'workers_disabled',
    });
  } else if (env.BACKGROUND_EXECUTION_BACKEND === 'polling') {
    if (activation.outboxPolling) outboxProcessor.start();
    if (activation.inboxPolling) inboxProcessor.start();
    if (activation.exportWorker) stopExportWorker = exportProcessor.startWorker();
    if (activation.campaignWorker) stopCampaignWorker = campaignProcessor.start();

    // En Docker/QA/prod el relay dedicado es el propietario del escaneo. El
    // relay embebido queda disponible para despliegues autónomos por compatibilidad.
    const startEmbeddedRelay = activation.embeddedRealtimeRelay;
    if (startEmbeddedRelay && realtimeRelayFactory) {
      relayInterval = realtimeRelayFactory.start();
      embeddedRelayActive = true;
    }
  }

  const reconcileBackgroundTasks = () => reconcilePendingBackgroundTasks(prisma, taskDispatcher);
  if (!startupDraining && activation.exportReconcile) {
    exportReconcileInterval = setInterval(() => {
      void exportProcessor.reconcile().catch((error: unknown) =>
        log('error', 'worker.export_reconcile_failed', undefined, {
          errorType: error instanceof Error ? error.name : 'UnknownError',
        }),
      );
    }, env.EXPORT_RECONCILE_INTERVAL_MS);
    exportReconcileInterval.unref();
  }
  const conversationRepo = new ConversationRepository(prisma);
  const bulkMessageRepo = new MessageRepository(prisma);
  const bulkTickets = new TicketService(new TicketRepository(prisma), realtimeNotifier, prisma);
  const bulkWorker = new BulkActionWorker(
    prisma,
    new ConversationsService(
      conversationRepo,
      new ConversationStateMachine(conversationRepo),
      realtimeNotifier,
      prisma,
      bulkTickets,
      bulkMessageRepo,
      (() => {
          const repo = new DepartmentRepository(prisma);
          const service = new DepartmentsService(repo);
          return {
            findHoursBySlug: (slug: string) => repo.findHoursBySlug(slug),
            listActiveForResolution: () => repo.listActiveForResolution(),
            findTenantTimezone: () => repo.findTenantTimezone(),
            availability: (slug: string, at: string) => service.availability(slug, at),
          };
        })(),
    ),
    new MessageService(
      bulkMessageRepo,
      outboxProcessor,
      realtimeNotifier,
      prisma,
      whatsappProvider,
      bulkTickets,
      undefined,
      taskDispatcher,
    ),
    bulkTickets,
  );
  // Durable PostgreSQL queue is polled only while autonomous polling is enabled.
  if (!startupDraining && activation.bulkWorker) bulkWorker.start();

  const reconcileCareMode = async (): Promise<{
    reconciled: number;
    stuckDepartmentHandoffs: number;
  }> => {
    // `Conversation` es un modelo protegido por la extensión multi-tenant.
    // La reconciliación global debe descubrir tenants y ejecutar cada lote
    // dentro de su contexto ALS; no se usa un scope privilegiado de dominio.
    const tenants = await runAsSystem(
      () => prisma.tenant.findMany({ select: { id: true } }),
      'care-mode:discover-tenants',
    );

    let reconciled = 0;
    const stuckConversationIds: string[] = [];
    for (const tenant of tenants) {
      await runWithTenant(tenant.id, async () => {
        const count = await conversationRepo.reconcileAttendanceMode();
        if (count > 0) {
          reconciled += count;
          log('warn', 'worker.attendance_reconciled', undefined, { tenantId: tenant.id, count });
        }
        const stuck = await conversationRepo.findStuckDepartmentHandoffs(
          STUCK_DEPARTMENT_HANDOFF_THRESHOLD_MS,
        );
        if (stuck.length > 0) {
          stuckConversationIds.push(...stuck.map((conversation) => conversation.id));
          log('warn', 'worker.attendance.stuck_department_handoffs', undefined, {
            tenantId: tenant.id,
            count: stuck.length,
            conversationIds: stuck.map((conversation) => conversation.id),
          });
        }
      });
    }

    if (reconciled > 0) {
      log('warn', 'worker.attendance_reconciled', undefined, { count: reconciled });
    }
    if (stuckConversationIds.length > 0) {
      log('warn', 'worker.attendance.stuck_department_handoffs', undefined, {
        count: stuckConversationIds.length,
        conversationIds: stuckConversationIds,
      });
    }
    return { reconciled, stuckDepartmentHandoffs: stuckConversationIds.length };
  };

  if (!startupDraining && activation.attendanceReconcile) {
    attendanceReconcileInterval = setInterval(() => {
      void reconcileCareMode().catch((error: unknown) =>
        log('error', 'worker.attendance_reconcile_failed', undefined, {
          errorType: error instanceof Error ? error.name : 'UnknownError',
        }),
      );
    }, env.ATTENDANCE_RECONCILE_INTERVAL_MS);
    attendanceReconcileInterval.unref();
  }
  if (!startupDraining && activation.startupReconciliation) {
    const reconciliation = await reconcileBackgroundTasks();
    if (reconciliation.attempted) {
      log('info', 'worker.tasks_reconciled', undefined, reconciliation);
    }
  }

  const app = createWorkerApp({
    prisma,
    isAdmissionOpen: () => lifecycle.isAdmissionOpen(),
    trackOperation: (name, operation) => lifecycle.track(name, operation),
    inboxProcessor,
    outboxProcessor,
    realtimeRelay: realtimeRelayFactory?.relay,
    exportProcessor,
    campaignProcessor,
    processBulkJob: (id: string) => bulkWorker.processJobById(id),
    processMedia: (id: string) => messageMediaService.processAttachment(id),
    syncMedia: () => messageMediaService.reconcile(MEDIA_CRON_RECONCILE_BATCH_SIZE),
    syncDeliveryStatus: () =>
      deliveryStatusService.reconcile(DELIVERY_STATUS_CRON_RECONCILE_BATCH_SIZE),
    processBulkActions: () => bulkWorker.tick(BULK_CRON_CHUNK_SIZE),
    cleanupExports: () => exportProcessor.reconcile(EXPORT_RECONCILE_BATCH_SIZE),
    cleanupRateLimits: () => rateLimiter.pruneAll(24, 1000),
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
      realtimeDurableEnabled: env.REALTIME_DURABLE_ENABLED,
      realtimeEmbeddedRelayEnabled: env.REALTIME_EMBEDDED_RELAY_ENABLED,
      realtimeEmbeddedRelayActive: embeddedRelayActive,
      realtimeEmbeddedRelayIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
      logLevel: env.LOG_LEVEL,
      inboxPollIntervalMs: env.INBOX_POLL_INTERVAL_MS,
      outboxPollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
    });
  });

  let isShuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (isShuttingDown) {
      // Repeated signal: do not start another concurrent shutdown.
      log('debug', 'worker.shutdown_signal_ignored', undefined, { signal });
      const lc = getProcessLifecycle();
      if (lc && lc.remainingMs() <= 0) {
        process.exit(1);
      }
      return;
    }
    isShuttingDown = true;

    log('info', 'worker.stopping', undefined, { signal });

    void lifecycle.shutdown(signal, async (deadline: number) => {
      // 1. Close admission immediately.
      // (lifecycle already marks draining/admission closed)

      // 2. Stop timers/pollers (no new work).
      inboxProcessor.stop();
      outboxProcessor.stop();
      if (relayInterval) clearInterval(relayInterval);
      if (exportReconcileInterval) clearInterval(exportReconcileInterval);
      if (attendanceReconcileInterval) clearInterval(attendanceReconcileInterval);
      stopExportWorker?.();
      stopCampaignWorker?.();
      stopMessageMedia?.();
      stopDeliveryStatuses?.();

      // 3. Drain active operations within remaining budget.
      const remaining = Math.max(0, deadline - performance.now());
      const forceExit = setTimeout(() => {
        log('error', 'worker.shutdown_timeout', undefined, {
          timeoutMs: env.SHUTDOWN_TIMEOUT_MS,
          remainingMs: 0,
        });
        process.exit(1);
      }, Math.max(1, remaining));
      forceExit.unref();

      try {
        // Stop accepting new HTTP connections; wait for in-flight.
        await new Promise<void>((resolve) => {
          healthServer.close(() => resolve());
        });
        await bulkWorker.stop();
        const drained = await lifecycle.drainActiveOperations(deadline);
        if (realtimeTransport?.dispose) await realtimeTransport.dispose();
        await prisma.disconnect();
        clearTimeout(forceExit);
        log('info', 'worker.stopped', undefined, {
          activeRemaining: lifecycle.getActiveCount(),
          drained: drained.drained,
          drainRemaining: drained.remaining,
        });
      } catch (err: unknown) {
        clearTimeout(forceExit);
        log('error', 'worker.shutdown_failed', undefined, {
          errorType: err instanceof Error ? err.name : 'UnknownError',
        });
        throw err;
      }
    }).then(() => {
      process.exit(0);
    }).catch(() => {
      process.exit(1);
    });
  };

  earlySignals.registerShutdown(shutdown);
  lifecycle.markReady();
  earlySignals.replay();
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
