import express from 'express';
import { env } from './config/env.config';
import { PrismaService } from './services/prisma.service';
import { RealtimeOutboxRelay } from './services/realtime/realtime-outbox-relay.service';
import { PubSubRealtimeTransport } from './services/realtime/pubsub-realtime-transport.service';
import { createRealtimeMetrics } from './services/realtime/realtime-observability.service';
import { dedicatedRealtimeRelayHazards } from './services/realtime/realtime-runtime.factory';
import { createStructuredLogger } from './utils/structured-logger';
import { initProcessLifecycle, getProcessLifecycle } from './utils/process-lifecycle';

/** Dedicated recovery runtime: deploy with min instances >=1 and CPU always allocated. */
async function start(): Promise<void> {
  const log = createStructuredLogger('RealtimeRecovery');
  const lifecycle = initProcessLifecycle(env.SHUTDOWN_TIMEOUT_MS);
  lifecycle.markStarting();

  const hazards = dedicatedRealtimeRelayHazards({
    workersEnabled: env.WORKERS_ENABLED,
    realtimeDurableEnabled: env.REALTIME_DURABLE_ENABLED,
  });
  if (hazards.length > 0) {
    log('error', 'realtime_relay.incompatible_config', undefined, {
      workersEnabled: env.WORKERS_ENABLED,
      realtimeDurableEnabled: env.REALTIME_DURABLE_ENABLED,
      hazards: hazards.map((hazard) => hazard.code),
    });
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaService();
  await prisma.connect();
  const transport = new PubSubRealtimeTransport();
  const relay = new RealtimeOutboxRelay(prisma, transport, {
    metrics: createRealtimeMetrics('worker'),
  });
  let inFlight: Promise<void> | undefined;
  let stopping = false;
  const tick = () => {
    const lc = getProcessLifecycle();
    if (stopping || (lc && !lc.isAdmissionOpen())) return;
    if (inFlight) return;
    inFlight = relay
      .runCycle()
      .catch((error: unknown) =>
        log('error', 'relay.cycle_failed', undefined, { error: String(error) }),
      )
      .finally(() => {
        inFlight = undefined;
      });
  };
  const timer = setInterval(tick, env.REALTIME_RELAY_INTERVAL_MS);
  tick();
  const app = express();
  app.get('/healthz', (_req, res) => res.json({ status: 'ok', role: 'realtime-relay' }));
  app.get('/ready', (_req, res) => {
    const lc = getProcessLifecycle();
    if (lc && !lc.isAdmissionOpen()) {
      res.status(503).json({ status: 'draining', role: 'realtime-relay' });
      return;
    }
    res.json({ status: 'ok', role: 'realtime-relay' });
  });
  const server = app.listen(env.PORT, () => {
    log('info', 'realtime_relay.started', undefined, {
      port: env.PORT,
      intervalMs: env.REALTIME_RELAY_INTERVAL_MS,
      workersEnabled: env.WORKERS_ENABLED,
      realtimeDurableEnabled: env.REALTIME_DURABLE_ENABLED,
    });
  });

  let shutdownFn: ((signal: NodeJS.Signals) => void) | null = null;
  const shutdown = (signal: NodeJS.Signals): void => {
    const lc = getProcessLifecycle();
    if (lc && lc.getSignalCount() > 0 && lc.getState() === 'draining') {
      // repeated signal
      if (lc.remainingMs() <= 0) process.exit(1);
      return;
    }
    if (stopping) return;
    stopping = true;
    lifecycle.markStarting(); // keep admission closed
    // mark draining via lifecycle
    void lifecycle.shutdown(signal, async (deadline: number) => {
      await Promise.resolve();
      clearInterval(timer);
      const remaining = Math.max(0, deadline - Date.now());
      const forceExit = setTimeout(() => process.exit(1), Math.max(1, remaining));
      forceExit.unref();
      try {
        server.close(() => {
          void Promise.resolve(inFlight)
            .then(() => transport.dispose())
            .then(() => prisma.disconnect())
            .then(() => {
              clearTimeout(forceExit);
              log('info', 'realtime_relay.stopped');
              process.exit(0);
            })
            .catch(() => {
              clearTimeout(forceExit);
              process.exit(1);
            });
        });
      } catch {
        clearTimeout(forceExit);
        process.exit(1);
      }
    });
  };
  shutdownFn = shutdown;

  // early handlers
  const earlyHandler = (signal: NodeJS.Signals): void => {
    if (shutdownFn !== null) shutdown(signal);
  };
  process.on('SIGTERM', earlyHandler);
  process.on('SIGINT', earlyHandler);

  lifecycle.markReady();
}

void start().catch((error: unknown) => {
  console.error('[RealtimeRecovery] startup failed', error);
  process.exit(1);
});
