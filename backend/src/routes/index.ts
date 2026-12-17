import { DeliveryStatusService } from '../services/whatsapp/delivery-status.service';
import { MessageMediaService } from '../services/media/message-media.service';
import { createCampaignsRouter } from './campaigns.routes';
import {
  InboundIngestionService,
  eagerIngestionEnabled,
} from '../services/ingress/inbound-ingestion.service';
/**
 * Centraliza el registro de rutas de la API.
 * Mantiene el server.ts enfocado en la inicialización.
 */
import { Router, type Express, type Request, type Response } from 'express';

import { env } from '../config/env.config';
import { requireActiveSession } from '../middlewares/require-active-session.middleware';
import { AnalyticsController } from '../controllers/analytics.controller';
import { ConversationsController } from '../controllers/conversations.controller';
import { HandoverController } from '../controllers/handover.controller';
import { MessagesController } from '../controllers/messages.controller';
import { TicketsController } from '../controllers/tickets.controller';
import { WebhookController } from '../controllers/webhook.controller';
import {
  AnalyticsRepository,
  AttendanceRepository,
  AuditRepository,
  CitizenRepository,
  DepartmentRepository,
  HistoricalDepartmentSource,
  EventRepository,
  NeighborhoodRepository,
  NewsletterRepository,
  SystemRepository,
  TagRepository,
  TenantBrandingRepository,
  TenantRepository,
  UserRepository,
} from '../repositories';
import { TenantBrandingService } from '../services/tenants/tenant-branding.service';
import { TenantLogoService } from '../services/tenants/tenant-logo.service';
import {
  createTenantLogoStorageFromEnv,
  TENANT_LOGO_PUBLIC_ROUTE,
} from '../services/tenants/tenant-logo.storage';
import { TenantService } from '../services/tenants/tenant.service';
import { TenantProvisioningService } from '../services/tenants/tenant-provisioning.service';
import { TenantContextService } from '../services/tenants/tenant-context.service';
import { TenantCapabilityService } from '../services/tenants/tenant-capability.service';
import { CampaignExecutionGuard } from '../services/campaigns/campaign-execution.guard';
import { TenantOutboundMessagingGate } from '../services/tenants/tenant-messaging-availability';
import { TenantOutboundMessagingService } from '../services/tenants/tenant-outbound-messaging.service';
import { BulkActionQueue } from '../services/bulk/bulk-action-queue.service';
import { TenantBulkActionService } from '../services/bulk/tenant-bulk-action.service';
import {
  createOwnerTenantsRouter,
  createPublicTenantsRouter,
  createTenantLogoPublicRouter,
  createTenantsRouter,
} from './tenants.routes';
import { createPlatformAdminRouter } from './platform-admin.routes';
import { createBillingRouters } from './billing.routes';
import { createCommercialCapabilityGate } from '../services/billing/commercial-access';
import { AuthorizationRepository } from '../repositories/authorization.repository';
import { ConversationRepository } from '../repositories/conversation.repository';
import { MessageRepository } from '../repositories/message.repository';
import { historicalPlatformMessagingScope } from '../repositories/messaging-scope';
import { TicketRepository } from '../repositories/ticket.repository';
import {
  historicalPlatformTicketScope,
} from '../repositories/ticket-scope';
import { AnalyticsService } from '../services/analytics/analytics.service';
import { AttendanceService } from '../services/attendance.service';
import { AuditService } from '../services/audit.service';
import { AuthService } from '../services/auth.service';
import { AuthorizationService } from '../services/authorization.service';
import { CitizensService } from '../services/citizens.service';
import { ConversationsService } from '../services/conversations.service';
import { DepartmentsService } from '../services/departments.service';
import { EmailDiagnosticsService } from '../services/email-diagnostics.service';
import { EmailService } from '../services/email/email.service';
import { FakeEmailProvider } from '../services/email/fake-email.provider';
import { MailtrapEmailProvider } from '../services/email/mailtrap-email.provider';
import { EventService } from '../services/event.service';
import { InboxProcessorService } from '../services/events/inbox-processor.service';
import { OutboxProcessorService } from '../services/events/outbox-processor.service';
import { OutboxAdmissionService } from '../services/events/outbox-admission.service';
import { DistributedSemaphore } from '../services/concurrency/distributed-semaphore.service';
import { LockoutService } from '../services/lockout.service';
import { MessageService } from '../services/message.service';
import { NeighborhoodsService } from '../services/neighborhoods.service';
import { NewsletterService } from '../services/newsletter.service';
import { PostgresRateLimiter } from '../services/postgres-rate-limiter.service';
import {
  DistributedRateLimiter,
  outboundMessagePolicy,
} from '../services/rate-limit/distributed-rate-limiter.service';
import { ConversationStateMachine } from '../services/orchestrator/conversation-state-machine';
import { PasswordResetService } from '../services/password-reset.service';
import { PrismaService } from '../services/prisma.service';
import { PublicEventosService } from '../services/public-eventos.service';
import { RealtimeNotifier } from '../services/realtime/realtime-notifier.service';
import { createRealtimeMetrics } from '../services/realtime/realtime-observability.service';
import { PubSubRealtimeTransport } from '../services/realtime/pubsub-realtime-transport.service';
import { RolesPermissionsService } from '../services/roles-permissions.service';
import { ScopeService } from '../services/scope.service';
import { SystemService } from '../services/system.service';
import { TagsService } from '../services/tags.service';
import {
  BackgroundTaskDispatcher,
  createBackgroundTaskDispatcher,
} from '../services/tasks/cloud-tasks-dispatcher.service';
import { TicketService } from '../services/tickets/ticket.service';
import { UserService } from '../services/user.service';
import { WebhookParserService } from '../services/whatsapp/webhook-parser.service';
import { WhatsAppLineConfigResolver } from '../services/whatsapp/whatsapp-line-config.resolver';
import { WhatsAppProvider } from '../services/whatsapp/whatsapp.provider';
import { createAdminAiRouter } from './admin-ai.routes';
import { createTenantAiRouter } from './tenant-ai.routes';
import { DurableAiExecutionDispatcher } from '../services/ai/ai-execution-dispatcher.service';
import { createTenantWorkflowsRouter } from './tenant-workflows.routes';
import { createAiAgentsRouter } from './ai-agents.routes';
import { createAnalyticsRouter } from './analytics.routes';
import { createAuthRouter } from './auth.routes';
import { createCitizensRouter } from './citizens.routes';
import { createConversationsRouter } from './conversations.routes';
import { createDepartmentsRouter } from './departments.routes';
import { createEmailDiagnosticsRouter } from './email-diagnostics.routes';
import { createEventsRouter } from './events.routes';
import { createExportsRouter } from './exports.routes';
import { createHandoverRouter } from './handover.routes';
import { createMultimodalTestRouter } from './multimodal-test.routes';
import { createMultimodalTestOrchestrator } from '../services/multimodal-test/multimodal-test.factory';
import { createMessagesRouter } from './messages.routes';
import { createNeighborhoodsRouter } from './neighborhoods.routes';
import { createNotificationsRouter } from './notifications.routes';
import { createPublicRouter } from './public.routes';
import { createRealtimeTelemetryRouter } from './realtime-telemetry.routes';
import { createRolesPermissionsRouter } from './roles-permissions.routes';
import { createSystemRouter } from './system.routes';
import { createTagsRouter } from './tags.routes';
import { createTicketsRouter } from './tickets.routes';
import { createUsersRouter, createUserProfileRouter } from './users.routes';
import { createTemplatesRouter } from './templates.routes';
import { createTenantMessagingRouter } from './tenant-messaging.routes';
import { createTenantDocumentsRouter } from './tenant-documents.routes';
import { DocumentProcessingService } from '../services/documents/document-processing.service';
import { DocumentProcessingRepository } from '../services/documents/document-processing.repository';
import { AttachmentDocumentSourceReader } from '../services/documents/document-source.reader';
import { BoundedGcsDocumentSourceStorage } from '../services/documents/document-source.storage';
import { StructuredExtractionService } from '../services/extraction/structured-extraction.service';
import { StructuredExtractionRepository } from '../services/extraction/structured-extraction.repository';
import { DEFAULT_EXTRACTION_SCHEMA_REGISTRY } from '../services/extraction/extraction-schema.registry';
import { UnavailableStructuredExtractionProvider } from '../services/extraction/extraction-provider.adapters';
import { createTenantQuotationsRouter } from './tenant-quotations.routes';
import { createTenantExternalEffectsRouter } from './tenant-external-effects.routes';
import { ExternalEffectReconciliationService } from '../services/external/external-effect-reconciliation.service';
import { ExternalOperationApprovalService } from '../services/external/external-operation-approval.service';
import { QuotationService } from '../services/quotations/quotation.service';
import { QuotationRepository } from '../services/quotations/quotation.repository';
import { FakeQuotationAdapter } from '../services/quotations/quotation-adapter.fake';
import { readConversationalControl } from '../repositories/conversational-control.reader';
import { createTenantBulkRouter } from './tenant-bulk.routes';
import { createTenantCrmRouter } from './tenant-crm.routes';
import { createTenantTicketsRouter } from './tenant-tickets.routes';
import { createTenantNotificationsRouter } from './tenant-notifications.routes';
import { createTenantCampaignsRouter } from './tenant-campaigns.routes';
import { createTenantTemplatesRouter } from './tenant-templates.routes';
import { createTenantInventoryRouter } from './tenant-inventory.routes';
import { createTenantCatalogRouter } from './tenant-catalog.routes';
import {
  createPublicCatalogImageRouter,
  createPublicCatalogRouter,
} from './public-catalog.routes';
import { CatalogService } from '../services/catalog/catalog.service';
import { createCatalogImageStorage } from '../services/catalog/catalog-image.storage';
import { createWebhookRouter } from './webhook.routes';

type RouteDependencies = {
  prisma: PrismaService;
  realtimeTransport?: PubSubRealtimeTransport;
};

export function registerRoutes(
  app: Express,
  deps: RouteDependencies,
): { taskDispatcher?: BackgroundTaskDispatcher } {
  const apiRouter = Router();
  const taskDispatcher = createBackgroundTaskDispatcher();

  // Phase 2.7E (SI-03): one authoritative session policy for every protected
  // API surface. Public authentication flows are skipped because their
  // credential is not an access token (a stale Authorization header must not
  // block login/refresh/recovery). Webhooks and Pub/Sub push authenticate with
  // their own mechanisms and do not carry a user Bearer token.
  const sessionGuard = requireActiveSession(deps.prisma, {
    requireToken: false,
    skipPaths: [
      '/auth/login',
      '/auth/refresh',
      '/auth/forgot-password',
      '/auth/reset-password',
      '/auth/activate-account',
    ],
  });
  apiRouter.use((req, res, next) => {
    void sessionGuard(req, res, next);
  });

  // ── Servicios base ─────────────────────────────────────────────────────────
  const rateLimiter = new PostgresRateLimiter(deps.prisma);
  const distributedRateLimiter = new DistributedRateLimiter(deps.prisma, [
    outboundMessagePolicy({
      linePerSecond: env.OUTBOUND_LINE_RATE_PER_SECOND,
      burst: env.OUTBOUND_LINE_BURST,
      tenantPerSecond: env.OUTBOUND_TENANT_RATE_PER_SECOND,
      tenantBurst: env.OUTBOUND_TENANT_BURST,
    }),
  ]);
  const distributedSemaphore = new DistributedSemaphore(deps.prisma, {
    globalCapacity: env.OUTBOUND_CONCURRENCY_GLOBAL,
    tenantCapacity: env.OUTBOUND_CONCURRENCY_TENANT,
    lineCapacity: env.OUTBOUND_CONCURRENCY_LINE,
    leaseSeconds: env.OUTBOUND_CONCURRENCY_LEASE_SECONDS,
  });
  const outboxAdmission = new OutboxAdmissionService(deps.prisma, {
    limit: env.OUTBOUND_TENANT_QUEUE_LIMIT,
  });
  const whatsappLineConfigResolver = new WhatsAppLineConfigResolver(deps.prisma);
  const whatsappProvider = new WhatsAppProvider(rateLimiter, whatsappLineConfigResolver);
  const lockoutService = new LockoutService(deps.prisma);
  const auditRepository = new AuditRepository(deps.prisma);
  const auditService = new AuditService(auditRepository);
  const tenantBranding = new TenantBrandingRepository(deps.prisma);
  const tenantLogoStorage = createTenantLogoStorageFromEnv();
  const tenantLogo = new TenantLogoService(tenantLogoStorage, tenantBranding);
  const catalogImageStorage = createCatalogImageStorage({
    driver: env.CATALOG_IMAGE_STORAGE_DRIVER,
    localDir: env.CATALOG_IMAGE_LOCAL_DIR,
  });
  const tenantCapabilities = new TenantCapabilityService(
    deps.prisma,
    {},
    createCommercialCapabilityGate(deps.prisma),
  );
  const tenantContextService = new TenantContextService(
    deps.prisma,
    tenantLogo,
    tenantCapabilities,
  );
  const emailProvider =
    env.MAIL_PROVIDER === 'fake'
      ? new FakeEmailProvider(env.MAIL_FAKE_OUTBOX_DIR)
      : new MailtrapEmailProvider();
  const emailService = new EmailService(emailProvider);
  const userRepository = new UserRepository(deps.prisma);
  const tenantProvisioning = new TenantProvisioningService(
    new TenantRepository(deps.prisma),
    userRepository,
    tenantLogo,
    emailService,
  );
  const tenantModule = {
    tenantService: new TenantService(new TenantRepository(deps.prisma), tenantLogo),
    provisioningService: tenantProvisioning,
    brandingService: new TenantBrandingService(tenantBranding, tenantLogo),
    logoService: tenantLogo,
    audit: auditService,
    capabilities: tenantCapabilities,
  };
  apiRouter.use('/tenants', createTenantsRouter(tenantModule));
  apiRouter.use(
    '/platform',
    createPlatformAdminRouter({ prisma: deps.prisma, email: emailService }),
  );
  const billingRouters = createBillingRouters({
    prisma: deps.prisma,
    provisioning: tenantProvisioning,
    contexts: tenantContextService,
    publicRateLimiter: rateLimiter,
  });
  apiRouter.use('/public/billing', billingRouters.publicRouter);
  apiRouter.use('/platform/billing', billingRouters.platformRouter);
  apiRouter.use('/tenant/billing', billingRouters.tenantRouter);
  apiRouter.use('/public/tenants', createPublicTenantsRouter({ ...tenantModule, rateLimiter }));
  const catalogService = new CatalogService(
    deps.prisma,
    catalogImageStorage,
    tenantCapabilities,
  );
  apiRouter.use(
    '/public/catalogs',
    createPublicCatalogRouter({ service: catalogService, rateLimiter }),
  );
  apiRouter.use(
    '/public/catalog-images',
    createPublicCatalogImageRouter({ service: catalogService, rateLimiter }),
  );
  apiRouter.use('/owner', createOwnerTenantsRouter(tenantModule));
  app.use(
    TENANT_LOGO_PUBLIC_ROUTE,
    createTenantLogoPublicRouter(tenantLogoStorage, tenantModule.brandingService),
  );
  const attendanceRepository = new AttendanceRepository(deps.prisma);
  const analyticsRepository = new AnalyticsRepository(deps.prisma);
  const citizenRepository = new CitizenRepository(deps.prisma);
  const departmentRepository = new DepartmentRepository(deps.prisma);
  const eventRepository = new EventRepository(deps.prisma);
  const neighborhoodRepository = new NeighborhoodRepository(deps.prisma);
  const newsletterRepository = new NewsletterRepository(deps.prisma);
  const systemRepository = new SystemRepository(deps.prisma);
  const tagRepository = new TagRepository(deps.prisma);
  const authorizationRepository = new AuthorizationRepository(deps.prisma);
  const authorizationService = new AuthorizationService(deps.prisma);
  const scopeService = new ScopeService(deps.prisma);
  const rolesPermissionsService = new RolesPermissionsService(authorizationRepository);
  const emailDiagnosticsService = new EmailDiagnosticsService(emailService, rateLimiter);
  const userService = new UserService(userRepository, emailService);
  const passwordResetService = new PasswordResetService(userRepository, emailService);
  const authService = new AuthService(
    userRepository,
    deps.prisma,
    lockoutService,
    authorizationService,
    userService,
    passwordResetService,
    scopeService,
  );
  const neighborhoodsService = new NeighborhoodsService(neighborhoodRepository);
  const tagsService = new TagsService(tagRepository);
  const systemService = new SystemService(systemRepository, taskDispatcher);
  const citizensService = new CitizensService(citizenRepository);
  const newsletterService = new NewsletterService(newsletterRepository, emailService);
  const departmentsService = new DepartmentsService(departmentRepository);
  const attendanceService = new AttendanceService(attendanceRepository);
  const publicEventosService = new PublicEventosService(
    eventRepository,
    citizenRepository,
    citizensService,
    attendanceService,
  );

  // ── Messaging Core ─────────────────────────────────────────────────────────
  const webhookParser = new WebhookParserService();
  const messageRepo = new MessageRepository(
    deps.prisma,
    historicalPlatformMessagingScope('routes.legacy-messaging', 'write'),
  );
  const conversationRepo = new ConversationRepository(
    deps.prisma,
    historicalPlatformMessagingScope('routes.legacy-messaging', 'write'),
  );
  const stateMachine = new ConversationStateMachine(conversationRepo);
  const realtimeMetrics = createRealtimeMetrics('api');
  const realtimeNotifier = new RealtimeNotifier(
    deps.realtimeTransport,
    env.REALTIME_DURABLE_ENABLED,
    {
      metrics: realtimeMetrics,
      prisma: deps.prisma,
      immediate: env.REALTIME_IMMEDIATE_PUBLISH_ENABLED,
    },
  );

  // outboxProcessor se crea antes de inboxProcessor para inyectarlo como dep
  const campaignGuard = new CampaignExecutionGuard(deps.prisma, {
    provider: whatsappProvider,
    capabilities: tenantCapabilities,
    outboundEnabled: () => env.TENANT_OUTBOUND_MESSAGING_ENABLED,
    distributedRateLimiter,
  });
  const outboxProcessor = new OutboxProcessorService(
    deps.prisma,
    whatsappProvider,
    taskDispatcher,
    {
      pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
      realtimeNotifier,
      tenantCapabilities,
      campaignGuard,
      distributedRateLimiter,
      distributedSemaphore,
    },
  );

  // Late-bound: the inbox processor is created before the ingestion service.
  let inboundIngestionRef: InboundIngestionService | undefined;
  const inboxProcessor = new InboxProcessorService(
    deps.prisma,
    whatsappProvider,
    outboxProcessor,
    realtimeNotifier,
    taskDispatcher,
    undefined,
    undefined,
    {
      pollIntervalMs: env.INBOX_POLL_INTERVAL_MS,
      tenantCapabilities,
      resumeIngestion: (
        message: Parameters<InboundIngestionService['ingest']>[0],
        correlationId: string,
      ) =>
        inboundIngestionRef
          ? inboundIngestionRef.ingest(message, correlationId)
          : Promise.resolve(undefined),
    },
  );

  console.log('[Workers] Configuracion efectiva', {
    enabled: env.WORKERS_ENABLED,
    backgroundExecutionBackend: env.BACKGROUND_EXECUTION_BACKEND,
    inboxPollIntervalMs: env.INBOX_POLL_INTERVAL_MS,
    outboxPollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
  });

  if (env.WORKERS_ENABLED && env.BACKGROUND_EXECUTION_BACKEND === 'polling') {
    if (env.INBOX_POLLING_ENABLED) inboxProcessor.start();
    if (env.OUTBOX_POLLING_ENABLED) outboxProcessor.start();
    new MessageMediaService(
      deps.prisma,
      whatsappProvider,
      realtimeNotifier,
      undefined,
      undefined,
      tenantCapabilities,
    ).start();
    new DeliveryStatusService(deps.prisma, messageRepo, realtimeNotifier).start();
  } else if (env.BACKGROUND_EXECUTION_BACKEND === 'cloud_tasks') {
    console.log('[Workers] Request-driven Cloud Tasks mode; polling loops disabled');
  } else {
    console.log('[Workers] Workers deshabilitados por WORKERS_ENABLED=false');
  }

  const eventService = new EventService(eventRepository, outboxProcessor);

  // ── Realtime durable wiring (API process) ──────────────────────────────────
  // ── TicketService (construido antes que MessageService para adjuntar tickets) ─
  // Legacy HTTP and workers are historical-only until a tenant ticket route
  // exists (2.5D). Tenant-aware producers build a verified scope explicitly.
  const legacyTicketScope = historicalPlatformTicketScope('routes.legacy-tickets', 'write');
  const ticketRepository = new TicketRepository(deps.prisma, legacyTicketScope);
  const ticketService = new TicketService(
    ticketRepository,
    legacyTicketScope,
    realtimeNotifier,
    deps.prisma,
  );

  // ── MessageService ─────────────────────────────────────────────────────────
  const messageService = new MessageService(
    messageRepo,
    outboxProcessor,
    realtimeNotifier,
    deps.prisma,
    whatsappProvider,
    ticketService,
    undefined,
    tenantCapabilities,
  );

  // ── Controllers ────────────────────────────────────────────────────────────
  const webhookController = new WebhookController(
    deps.prisma,
    inboxProcessor,
    webhookParser,
    messageRepo,
    whatsappProvider,
    realtimeNotifier,
    eagerIngestionEnabled()
      ? (inboundIngestionRef = new InboundIngestionService(
          deps.prisma,
          realtimeNotifier,
          ticketService,
          tenantCapabilities,
        ))
      : undefined,
  );
  const messagesController = new MessagesController(outboxProcessor, messageService);
  const handoverController = new HandoverController(stateMachine, conversationRepo);

  const conversationsService = new ConversationsService(
    conversationRepo,
    stateMachine,
    realtimeNotifier,
    deps.prisma,
    ticketService,
    messageRepo,
    new HistoricalDepartmentSource(departmentRepository),
  );
  const conversationsController = new ConversationsController(
    conversationsService,
    auditService,
    messageService,
  );
  const ticketsController = new TicketsController(ticketService, messageRepo);

  // ── Rutas ──────────────────────────────────────────────────────────────────

  apiRouter.use('/campaigns', createCampaignsRouter(deps.prisma));
  apiRouter.use('/templates', createTemplatesRouter(deps.prisma));
  apiRouter.use('/webhook', createWebhookRouter(webhookController, deps.prisma));
  apiRouter.use(
    '/public',
    createPublicRouter(
      citizensService,
      neighborhoodsService,
      rateLimiter,
      newsletterService,
      publicEventosService,
    ),
  );
  apiRouter.use(
    '/auth',
    createAuthRouter(
      authService,
      auditService,
      lockoutService,
      deps.prisma,
      rateLimiter,
      tenantContextService,
    ),
  );
  const tenantOutboundGate = TenantOutboundMessagingGate.fromServerConfig();
  const tenantOutboundMessaging = new TenantOutboundMessagingService(
    deps.prisma,
    outboxProcessor,
    tenantOutboundGate,
    outboxAdmission,
  );
  apiRouter.use(
    '/tenant/messaging',
    createTenantMessagingRouter({
      contexts: tenantContextService,
      prisma: deps.prisma,
      capabilities: tenantCapabilities,
      realtimeNotifier,
      outbound: {
        gate: tenantOutboundGate,
        service: tenantOutboundMessaging,
      },
    }),
  );
  apiRouter.use(
    '/tenant/bulk',
    createTenantBulkRouter({
      contexts: tenantContextService,
      service: new TenantBulkActionService(
        deps.prisma,
        new BulkActionQueue(deps.prisma),
        { service: tenantOutboundMessaging, gate: tenantOutboundGate },
        tenantCapabilities,
        realtimeNotifier,
      ),
    }),
  );
  apiRouter.use(
    '/tenant/crm',
    createTenantCrmRouter({
      contexts: tenantContextService,
      prisma: deps.prisma,
      capabilities: tenantCapabilities,
    }),
  );
  apiRouter.use(
    '/tenant/tickets',
    createTenantTicketsRouter({
      contexts: tenantContextService,
      prisma: deps.prisma,
      capabilities: tenantCapabilities,
      realtimeNotifier,
    }),
  );
  apiRouter.use(
    '/tenant/notifications',
    createTenantNotificationsRouter({
      contexts: tenantContextService,
      prisma: deps.prisma,
      capabilities: tenantCapabilities,
    }),
  );
  apiRouter.use(
    '/tenant/campaigns',
    createTenantCampaignsRouter({
      contexts: tenantContextService,
      prisma: deps.prisma,
      capabilities: tenantCapabilities,
      outboundGate: TenantOutboundMessagingGate.fromServerConfig(),
      outboxAdmission,
    }),
  );
  apiRouter.use(
    '/tenant/templates',
    createTenantTemplatesRouter({
      contexts: tenantContextService,
      prisma: deps.prisma,
      capabilities: tenantCapabilities,
    }),
  );
  apiRouter.use(
    '/tenant/inventory',
    createTenantInventoryRouter({
      contexts: tenantContextService,
      prisma: deps.prisma,
      capabilities: tenantCapabilities,
    }),
  );
  apiRouter.use(
    '/tenant/catalog',
    createTenantCatalogRouter({
      contexts: tenantContextService,
      prisma: deps.prisma,
      storage: catalogImageStorage,
      capabilities: tenantCapabilities,
    }),
  );
  apiRouter.use(
    '/tenant/ai',
    createTenantAiRouter({
      prisma: deps.prisma,
      contexts: tenantContextService,
      capabilities: tenantCapabilities,
      // The dispatcher exists only when a durable AI consumer is declared.
      // The flag is a deployment declaration, not proof: the worker process
      // must actually start with AI_EXECUTION_WORKER_ENABLED. With the flag
      // off admission stays blocked instead of leaving a pending row nothing
      // would execute.
      executionDispatcher: env.AI_EXECUTION_WORKER_ENABLED
        ? new DurableAiExecutionDispatcher(deps.prisma)
        : undefined,
      realtimeNotifier,
    }),
  );
  apiRouter.use(
    '/tenant/workflows',
    createTenantWorkflowsRouter({ prisma: deps.prisma, contexts: tenantContextService }),
  );
  apiRouter.use(
    '/tenant/documents',
    createTenantDocumentsRouter({
      contexts: tenantContextService,
      service: new DocumentProcessingService({
        reader: new AttachmentDocumentSourceReader(
          deps.prisma,
          new BoundedGcsDocumentSourceStorage(),
        ),
        repository: new DocumentProcessingRepository(deps.prisma),
        gate: () => env.TENANT_DOCUMENT_PROCESSING_ENABLED,
        consumerAvailable: () => env.DOCUMENT_PROCESSING_WORKER_ENABLED,
      }),
      extractionService: new StructuredExtractionService({
        repository: new StructuredExtractionRepository(deps.prisma),
        registry: DEFAULT_EXTRACTION_SCHEMA_REGISTRY,
        // No real AI provider is integrated; the honest default is pinned so a
        // job can never be mistaken for a productive model capability.
        provider: (() => {
          const provider = new UnavailableStructuredExtractionProvider();
          return { id: provider.id, version: provider.version };
        })(),
        gate: () => env.TENANT_STRUCTURED_EXTRACTION_ENABLED,
        consumerAvailable: () => env.STRUCTURED_EXTRACTION_WORKER_ENABLED,
      }),
    }),
  );
  apiRouter.use(
    '/tenant/quotations',
    createTenantQuotationsRouter({
      contexts: tenantContextService,
      service: new QuotationService({
        repository: new QuotationRepository(deps.prisma),
        adapter: new FakeQuotationAdapter(),
        gate: () => env.TENANT_QUOTATION_CASES_ENABLED,
        simulatedAdapterGate: () => env.QUOTATION_SIMULATED_ADAPTER_ENABLED,
        consumerAvailable: () => env.QUOTATION_REQUEST_WORKER_ENABLED,
        controlReader: async (conversationId) => {
          const control = await readConversationalControl(
            deps.prisma as unknown as Parameters<typeof readConversationalControl>[0],
            conversationId,
            undefined,
          );
          return control?.state;
        },
      }),
    }),
  );
  apiRouter.use(
    '/tenant/external-effects',
    createTenantExternalEffectsRouter({
      contexts: tenantContextService,
      reconciliation: new ExternalEffectReconciliationService({
        prisma: deps.prisma,
        gate: () => env.EXTERNAL_EFFECT_RECONCILIATION_ENABLED,
      }),
      approvals: new ExternalOperationApprovalService({
        prisma: deps.prisma,
        gate: () => env.EXTERNAL_OPERATION_APPROVALS_ENABLED,
      }),
    }),
  );
  apiRouter.use('/users', createUserProfileRouter(userService, auditService));
  apiRouter.use('/admin', createUsersRouter(userService, auditService, deps.prisma));
  apiRouter.use('/admin', createNotificationsRouter(deps.prisma));
  apiRouter.use(
    '/admin',
    createRolesPermissionsRouter(deps.prisma, rolesPermissionsService, auditService),
  );
  apiRouter.use('/admin/ai', createAdminAiRouter(deps.prisma));
  apiRouter.use('/ai-agents', createAiAgentsRouter(deps.prisma));
  apiRouter.use(
    '/admin',
    createNeighborhoodsRouter(neighborhoodsService, auditService, deps.prisma),
  );
  apiRouter.use('/admin', createTagsRouter(tagsService, auditService, deps.prisma));
  apiRouter.use(
    '/citizens',
    createCitizensRouter(citizensService, auditService, deps.prisma, ticketService),
  );
  const multimodalTestOrchestrator = createMultimodalTestOrchestrator();
  apiRouter.use('/internal', createMultimodalTestRouter(multimodalTestOrchestrator));
  apiRouter.use('/admin', createDepartmentsRouter(departmentsService, auditService, deps.prisma));
  apiRouter.use(
    '/admin',
    createEventsRouter(eventService, attendanceService, auditService, deps.prisma),
  );
  apiRouter.use(
    '/admin/email-test',
    createEmailDiagnosticsRouter(emailDiagnosticsService, deps.prisma),
  );
  apiRouter.use('/messages', createMessagesRouter(messagesController, deps.prisma));
  apiRouter.use('/handover', createHandoverRouter(handoverController, deps.prisma));
  apiRouter.use(
    '/conversations',
    createConversationsRouter(conversationsController, deps.prisma, ticketsController),
  );
  apiRouter.use('/tickets', createTicketsRouter(ticketsController, deps.prisma));
  apiRouter.use('/realtime', createRealtimeTelemetryRouter({ metrics: realtimeMetrics }));
  apiRouter.use('/system', createSystemRouter(systemService));
  apiRouter.use('/exports', createExportsRouter(deps.prisma, scopeService, taskDispatcher));

  // ── Analytics ───────────────────────────────────────────────────────────────
  const analyticsService = new AnalyticsService(analyticsRepository);
  const analyticsController = new AnalyticsController(analyticsService);
  apiRouter.use('/analytics', createAnalyticsRouter(analyticsController, deps.prisma));

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', ts: new Date().toISOString() });
  });

  /**
   * Readiness probe: validates live connectivity to PostgreSQL.
   * Used by load balancers and Docker healthchecks before serving traffic.
   * Returns 503 if the database is unreachable.
   */
  app.get('/ready', (_req: Request, res: Response): void => {
    void (async () => {
      const checks: Record<string, 'ok' | 'error'> = {};

      try {
        await deps.prisma.$queryRaw`SELECT 1`;
        checks.postgres = 'ok';
      } catch {
        checks.postgres = 'error';
      }

      const healthy = Object.values(checks).every((v) => v === 'ok');
      res.status(healthy ? 200 : 503).json({
        status: healthy ? 'ok' : 'degraded',
        checks,
        ts: new Date().toISOString(),
      });
    })();
  });

  app.get('/', (_req: Request, res: Response) => {
    res.json({ message: 'Bienvenido a la API de Nexo Comercial', version: env.APP_VERSION });
  });

  app.use('/api/v1', apiRouter);

  return { taskDispatcher };
}
