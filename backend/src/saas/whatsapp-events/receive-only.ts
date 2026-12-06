import type { PrismaClient } from '@prisma/client';
import { createServer } from 'node:http';

import { createSaasApp } from '../app';
import { createIdentity } from '../identity';
import { createReceiveOnlyWhatsAppBatchRunner } from './receive-only-batches';
import { createReceiveOnlyWhatsAppInbox } from './inbox';
import type { PilotTelemetry } from './pilot-telemetry';
import { createReceiveOnlyWhatsAppDirectory } from './receive-only-directory';
import { attachWhatsappRealtime } from './realtime';
import type { SimulationWakeups } from './simulation';

interface ReceiveOnlyOptions {
  runtime: PrismaClient;
  worker: PrismaClient;
  platform?: PrismaClient;
  credentialKey: Buffer | undefined;
  webOrigin: string;
  jwtSecret: string;
  secureCookies: boolean;
  wakeups?: SimulationWakeups;
  telemetry?: PilotTelemetry;
  admissionTimeoutMs?: number;
}

interface ReceiveOnlyWhatsAppProfile {
  app: ReturnType<typeof createSaasApp>;
  server: ReturnType<typeof createServer>;
  io: ReturnType<typeof attachWhatsappRealtime>;
  pump(): Promise<void>;
  startWorkers(onFailure?: () => void): () => Promise<void>;
}

/** Text ingress plus durable batches only: no send, receipt, media, AI or campaign stage exists here. */
export async function createReceiveOnlyWhatsAppProfile(
  options: ReceiveOnlyOptions,
): Promise<ReceiveOnlyWhatsAppProfile> {
  const directory = await createReceiveOnlyWhatsAppDirectory(options.worker, options.credentialKey);
  const persist = await createReceiveOnlyWhatsAppInbox(options.worker, options.telemetry);
  const origin = new URL(options.webOrigin);
  const app = createSaasApp({
    prisma: options.runtime,
    platform: options.platform,
    webOrigin: origin.origin,
    jwtSecret: options.jwtSecret,
    secureCookies: options.secureCookies,
    receiveOnlyWhatsAppIngress: {
      load: (callbackId) => directory.load(callbackId),
      persist,
      wake: options.wakeups ? () => options.wakeups?.publish() ?? Promise.resolve() : undefined,
      telemetry: options.telemetry,
      admissionTimeoutMs: options.admissionTimeoutMs,
    },
  });
  const server = createServer(app);
  const io = attachWhatsappRealtime(server, {
    prisma: options.runtime,
    identity: createIdentity(options.runtime, options.jwtSecret, options.secureCookies),
    allowedOrigins: [origin.origin],
  });
  const batches = createReceiveOnlyWhatsAppBatchRunner(options.worker);
  let active: Promise<string> | undefined;
  let activePump: Promise<void> | undefined;

  function tick(source: 'manual' | 'poll' | 'broker'): Promise<string> {
    active ??= batches
      .tick()
      .then(
        (result) => {
          try {
            options.telemetry?.recordStage('batches', result, source);
          } catch {
            // Telemetry never controls committed processing.
          }
          return result;
        },
        (error: unknown) => {
          try {
            options.telemetry?.recordStage('batches', 'failure', source);
          } catch {
            // Preserve the processing failure.
          }
          throw error;
        },
      )
      .finally(() => {
        active = undefined;
      });
    return active;
  }

  function pump(): Promise<void> {
    activePump ??= tick('manual')
      .then(() => undefined)
      .finally(() => {
        activePump = undefined;
      });
    return activePump;
  }

  function startWorkers(onFailure: () => void = () => undefined) {
    let draining: Promise<void> | undefined;
    const wake = (source: 'poll' | 'broker') => {
      if (draining || active) return;
      void tick(source).catch(onFailure);
    };
    const stopListening = options.wakeups?.listen(() => wake('broker'));
    const timer = setInterval(() => wake('poll'), 250);
    timer.unref();
    wake('poll');
    return async () => {
      if (!draining) {
        clearInterval(timer);
        stopListening?.();
        const pending = [active, activePump].filter((value) => value !== undefined);
        draining = Promise.allSettled(pending).then(() => undefined);
      }
      await draining;
    };
  }

  return { app, server, io, pump, startWorkers };
}
