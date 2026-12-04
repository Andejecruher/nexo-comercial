import { z } from 'zod';

import type { SimulationWakeups } from './simulation';

const testProject = 'nexo-saas-whatsapp-simulation';
const pullResponse = z.object({
  receivedMessages: z.array(z.object({ ackId: z.string() })).default([]),
});

export async function createEmulatedWhatsAppWakeups(
  suffix: string,
): Promise<{ wakeups: SimulationWakeups; close(): Promise<void> }> {
  const host = process.env.PUBSUB_EMULATOR_HOST;
  if (
    !host ||
    !/^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(host) ||
    Number(host.split(':')[1]) > 65535 ||
    !/^[a-z0-9-]{1,48}$/.test(suffix) ||
    process.env.NODE_ENV === 'production'
  ) {
    throw new Error('A loopback Pub/Sub emulator is required');
  }

  // Use the emulator's unauthenticated HTTP interface directly. This deliberately
  // does not load the Google client, ambient credential discovery, or metadata.
  const project = 'projects/' + testProject;
  const base = 'http://' + host + '/v1/' + project + '/';
  const topic = 'topics/wake-' + suffix;
  const subscription = 'subscriptions/workers-' + suffix;

  async function call(path: string, method: string, body?: object): Promise<unknown> {
    const response = await fetch(base + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(3500),
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Pub/Sub emulator rejected a simulation request');
    }
    return response.json();
  }

  await call(topic, 'PUT', {});
  try {
    await call(subscription, 'PUT', { topic: project + '/' + topic });
  } catch (error) {
    await call(topic, 'DELETE').catch(() => undefined);
    throw error;
  }

  let active: Promise<void> | undefined;
  let stopListener: (() => void) | undefined;
  const wakeups: SimulationWakeups = {
    async publish() {
      await call(topic + ':publish', 'POST', {
        messages: [{ data: Buffer.from('wake').toString('base64') }],
      });
    },
    listen(run) {
      if (stopListener) throw new Error('A simulation listener is already running');
      let stopped = false;
      const poll = () => {
        if (stopped || active) return;
        active = (async () => {
          const result = pullResponse.parse(
            await call(subscription + ':pull', 'POST', { maxMessages: 8, returnImmediately: true }),
          );
          if (!result.receivedMessages.length || stopped) return;
          // The payload is never inspected; PostgreSQL chooses work and derives its scope.
          run();
          await call(subscription + ':acknowledge', 'POST', {
            ackIds: result.receivedMessages.map(({ ackId }) => ackId),
          });
        })()
          .catch(() => undefined) // The database poller remains authoritative.
          .finally(() => {
            active = undefined;
          });
      };
      const timer = setInterval(poll, 250);
      timer.unref();
      poll();
      stopListener = () => {
        stopped = true;
        clearInterval(timer);
        stopListener = undefined;
      };
      return stopListener;
    },
  };

  return {
    wakeups,
    async close() {
      stopListener?.();
      await active;
      await call(subscription, 'DELETE');
      await call(topic, 'DELETE');
    },
  };
}
