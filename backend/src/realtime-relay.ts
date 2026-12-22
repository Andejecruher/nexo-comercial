import { performance } from 'node:perf_hooks';
import express from 'express';
import { env } from './config/env.config';
import { resolveActivationPlan } from './config/activation-policy';
import { PrismaService } from './services/prisma.service';
import { RealtimeOutboxRelay } from './services/realtime/realtime-outbox-relay.service';
import { PubSubRealtimeTransport } from './services/realtime/pubsub-realtime-transport.service';
import { createRealtimeMetrics } from './services/realtime/realtime-observability.service';
/* dedicatedRealtimeRelayHazards now resolved via activation policy */
import { createStructuredLogger } from './utils/structured-logger';
import { initProcessLifecycle, getProcessLifecycle } from './utils/process-lifecycle';
import { createEarlySignalCapture } from './utils/early-signal-capture';

/** Dedicated recovery runtime: deploy with min instances >=1 and CPU always allocated. */
async function start(): Promise<void> {
  const log = createStructuredLogger('RealtimeRecovery');
  const lifecycle = initProcessLifecycle(env.SHUTDOWN_TIMEOUT_MS);
  lifecycle.markStarting();
  const earlySignals = createEarlySignalCapture(lifecycle);

  const activation = resolveActivationPlan('realtime-relay', env);
  const hazards = activation.relayHazards;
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

  const shutdown = (signal: NodeJS.Signals): void => {
    if (stopping) {
      if (lifecycle.remainingMs() <= 0) process.exit(1);
      return;
    }
    stopping = true;
    log('info', 'realtime_relay.stopping', undefined, { signal });
    void lifecycle
      .shutdown(signal, async (deadline: number) => {
        clearInterval(timer);
        const forceExit = setTimeout(
          () => process.exit(1),
          Math.max(1, deadline - performance.now()),
        );
        forceExit.unref();
        try {
          await new Promise<void>((resolve) => server.close(() => resolve()));
          await inFlight;
          await transport.dispose();
          await prisma.disconnect();
          clearTimeout(forceExit);
          log('info', 'realtime_relay.stopped');
        } catch (err: unknown) {
          clearTimeout(forceExit);
          log('error', 'realtime_relay.shutdown_failed', undefined, {
            errorType: err instanceof Error ? err.name : 'UnknownError',
          });
          throw err;
        }
      })
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };

  earlySignals.registerShutdown(shutdown);
  lifecycle.markReady();
  earlySignals.replay();
  if (!stopping) tick();
}

void start().catch((error: unknown) => {
  console.error('[RealtimeRecovery] startup failed', error);
  process.exit(1);
});
