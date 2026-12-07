import type { PrismaClient } from '@prisma/client';
import { createServer } from 'node:http';

import { createSaasApp } from '../app';
import { createIdentity } from '../identity';
import { createSimulatedWhatsAppBatchRunner } from './batches';
import { createSimulatedWhatsAppInbox } from './inbox';
import type { WebhookDirectory } from '../whatsapp-webhook';
import type { PilotTelemetry } from './pilot-telemetry';
import {
  createSimulatedWhatsAppMediaRunner,
  createSimulatedWhatsAppMediaSource,
  type MediaFixture,
} from './media';
import { createSimulatedWhatsAppReceiptRunner } from './receipts';
import { attachWhatsappRealtime } from './realtime';
import { createSimulatedWhatsAppWorkerQuery } from './worker-db';
import {
  createSimulatedWhatsAppSendRunner,
  simulatedWhatsAppProvider,
  type SimulatedWhatsAppProvider,
} from './send';

export interface SimulationWakeups {
  publish(): Promise<void>;
  listen(run: () => void): () => void;
}

interface SimulationOptions {
  runtime: PrismaClient;
  worker: PrismaClient;
  platform?: PrismaClient;
  campaigns?: true;
  directory: WebhookDirectory;
  webOrigin: string;
  jwtSecret: string;
  wakeups?: SimulationWakeups;
  mediaFixtures?: readonly MediaFixture[];
  provider?: SimulatedWhatsAppProvider;
  telemetry?: PilotTelemetry;
  admissionTimeoutMs?: number;
}

interface SimulatedWhatsAppProfile {
  app: ReturnType<typeof createSaasApp>;
  server: ReturnType<typeof createServer>;
  io: ReturnType<typeof attachWhatsappRealtime>;
  pump(): Promise<void>;
  startWorkers(onFailure?: () => void): () => Promise<void>;
}

interface SimulationStage {
  name: 'campaigns' | 'batches' | 'dispatch' | 'receipts' | 'media';
  tick(): Promise<string>;
  active?: Promise<string>;
}

export async function createSimulatedWhatsAppProfile(
  options: SimulationOptions,
): Promise<SimulatedWhatsAppProfile> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('WhatsApp simulation is not available in production');
  }
  const origin = new URL(options.webOrigin);
  if (
    origin.origin !== options.webOrigin ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
  ) {
    throw new Error('WhatsApp simulation requires a loopback web origin');
  }
  const persist = await createSimulatedWhatsAppInbox(options.worker, options.telemetry);
  const wakeups = options.wakeups;
  const app = createSaasApp({
    prisma: options.runtime,
    platform: options.platform,
    webOrigin: origin.origin,
    jwtSecret: options.jwtSecret,
    secureCookies: origin.protocol === 'https:',
    simulatedWhatsAppIngress: {
      directory: options.directory,
      persist,
      wake: wakeups ? () => wakeups.publish() : undefined,
      telemetry: options.telemetry,
      admissionTimeoutMs: options.admissionTimeoutMs,
    },
    simulatedWhatsAppActions: true,
    simulatedWhatsAppCampaigns: options.campaigns,
  });
  const server = createServer(app);
  const io = attachWhatsappRealtime(server, {
    prisma: options.runtime,
    identity: createIdentity(options.runtime, options.jwtSecret, origin.protocol === 'https:'),
    allowedOrigins: [origin.origin],
  });
  const batches = createSimulatedWhatsAppBatchRunner(options.worker);
  const sends = createSimulatedWhatsAppSendRunner(
    options.worker,
    options.provider ?? simulatedWhatsAppProvider,
  );
  const receipts = createSimulatedWhatsAppReceiptRunner(options.worker);
  const media = createSimulatedWhatsAppMediaRunner(
    options.worker,
    createSimulatedWhatsAppMediaSource(options.mediaFixtures),
  );
  const stages: SimulationStage[] = [
    { name: 'batches', tick: () => batches.tick() },
    { name: 'dispatch', tick: () => sends.tick() },
    { name: 'receipts', tick: () => receipts.tick() },
    { name: 'media', tick: () => media.tick() },
  ];
  if (options.campaigns) {
    const query = createSimulatedWhatsAppWorkerQuery(options.worker);
    stages.unshift({
      name: 'campaigns',
      async tick() {
        const [row] = await query<{ state: string }[]>`
          SELECT saas.prepare_simulated_whatsapp_campaign() AS state
        `;
        return row?.state ?? 'idle';
      },
    });
  }
  let activePump: Promise<void> | undefined;

  function record(
    stage: SimulationStage,
    result: string,
    source: 'manual' | 'poll' | 'broker',
  ): void {
    try {
      if (stage.name !== 'campaigns') options.telemetry?.recordStage(stage.name, result, source);
    } catch {
      // Telemetry is not authority and cannot fail committed processing.
    }
  }

  function runStage(stage: SimulationStage, source: 'manual' | 'poll' | 'broker'): Promise<string> {
    stage.active ??= stage
      .tick()
      .then(
        (result) => {
          record(stage, result, source);
          return result;
        },
        (error: unknown) => {
          record(stage, 'failure', source);
          throw error;
        },
      )
      .finally(() => {
        stage.active = undefined;
      });
    return stage.active;
  }

  function pump(): Promise<void> {
    // Explicit manual passes still run in order so each stage sees earlier writes.
    activePump ??= (async () => {
      for (const stage of stages) await runStage(stage, 'manual');
    })().finally(() => {
      activePump = undefined;
    });
    return activePump;
  }

  function startWorkers(onFailure: () => void = () => undefined) {
    let draining: Promise<void> | undefined;
    // Pub/Sub is a wake signal only. It does not select authority or contain a business payload.
    // Polling recovers committed work even when the broker never receives a hint.
    const wake = (source: 'poll' | 'broker') => {
      if (draining) return;
      // One active tick per stage; observe failures only when starting a new tick.
      for (const stage of stages) {
        if (!stage.active) void runStage(stage, source).catch(onFailure);
      }
    };
    const stopListening = options.wakeups?.listen(() => wake('broker'));
    const timer = setInterval(() => wake('poll'), 250);
    timer.unref();
    wake('poll');
    return async () => {
      if (!draining) {
        clearInterval(timer);
        const pending = stages.flatMap<Promise<unknown>>(({ active }) => (active ? [active] : []));
        if (activePump) pending.push(activePump);
        draining = Promise.allSettled(pending).then(() => undefined);
        stopListening?.();
      }
      await draining;
    };
  }
  return { app, server, io, pump, startWorkers };
}
