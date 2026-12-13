/**
 * Phase 2.7E composition root for authorization invalidation.
 *
 * API and worker instances each build their own consumer and poller. Pub/Sub
 * push (when configured) accelerates delivery; the PostgreSQL poller is what
 * gives every instance the event, including after a lost message or restart.
 */
import type { PrismaService } from '../prisma.service';
import type { TenantCapabilityService } from '../tenants/tenant-capability.service';
import {
  AuthorizationInvalidationConsumer,
  AuthorizationInvalidationPoller,
} from './authorization-invalidation.consumer';
import {
  AuthorizationDirtyTracker,
  AuthorizationDirtyTrackerHandler,
  CommunicationLineInvalidationHandler,
  GatewayAuthorizationInvalidationHandler,
  InboxParkedReactivationHandler,
  type RealtimeAuthorizationInvalidator,
} from './authorization-invalidation.handlers';
import { InboxParkedReactivationService } from './inbox-parked-reactivation.service';
import {
  AuthorizationInvalidationRelay,
  InvalidationMetrics,
  noopInvalidationMetrics,
  type AuthorizationInvalidationTransport,
} from './authorization-invalidation.service';

export type AuthorizationInvalidationRuntime = {
  consumer: AuthorizationInvalidationConsumer;
  poller: AuthorizationInvalidationPoller;
  relay?: AuthorizationInvalidationRelay;
  dirtyTracker: AuthorizationDirtyTracker;
  start(): Promise<void>;
  stop(): void;
};

export function createAuthorizationInvalidationRuntime(options: {
  prisma: PrismaService;
  gateway?: RealtimeAuthorizationInvalidator;
  capabilities?: TenantCapabilityService;
  transport?: AuthorizationInvalidationTransport;
  metrics?: InvalidationMetrics;
  pollIntervalMs?: number;
  relayEnabled?: boolean;
  dirtyTracker?: AuthorizationDirtyTracker;
}): AuthorizationInvalidationRuntime {
  const metrics = options.metrics ?? noopInvalidationMetrics;
  const dirtyTracker = options.dirtyTracker ?? new AuthorizationDirtyTracker();

  const reactivation = options.capabilities
    ? new InboxParkedReactivationService(options.prisma, options.capabilities)
    : undefined;

  const consumer = new AuthorizationInvalidationConsumer(
    [
      ...(options.gateway
        ? [new GatewayAuthorizationInvalidationHandler(options.gateway)]
        : []),
      new CommunicationLineInvalidationHandler(),
      new AuthorizationDirtyTrackerHandler(dirtyTracker),
      new InboxParkedReactivationHandler(reactivation),
    ],
    metrics,
  );

  const poller = new AuthorizationInvalidationPoller(options.prisma, consumer, {
    intervalMs: options.pollIntervalMs ?? 2_000,
    metrics,
  });

  const relay =
    options.transport && options.relayEnabled !== false
      ? new AuthorizationInvalidationRelay(options.prisma, options.transport, { metrics })
      : undefined;

  return {
    consumer,
    poller,
    ...(relay ? { relay } : {}),
    dirtyTracker,
    async start(): Promise<void> {
      await poller.start();
    },
    stop(): void {
      poller.stop();
    },
  };
}
