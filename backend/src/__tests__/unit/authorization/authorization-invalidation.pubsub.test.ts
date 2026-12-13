import { describe, expect, it } from '@jest/globals';
import { PubSub } from '@google-cloud/pubsub';
import { parseAuthorizationInvalidation } from '../../../services/authorization/authorization-invalidation.contracts';
import { PubSubAuthorizationInvalidationTransport } from '../../../services/authorization/authorization-invalidation.pubsub';

/**
 * Conditional transport evidence. Without PUBSUB_EMULATOR_HOST this suite is
 * skipped and must NOT be counted as passed: the local emulator image is not
 * available in this environment.
 */
const describeIfEmulator = process.env.PUBSUB_EMULATOR_HOST ? describe : describe.skip;

describeIfEmulator('PubSub authorization invalidation transport (emulator)', () => {
  it('publishes the closed message and a subscriber receives it unchanged', async () => {
    const pubsub = new PubSub({
      projectId: process.env.PUBSUB_PROJECT_ID ?? 'test-project',
    });
    const topicName = `authorization-events-${Date.now()}`;
    await pubsub.createTopic(topicName);
    const [subscription] = await pubsub.topic(topicName).createSubscription(`${topicName}-sub`);
    try {
      const transport = new PubSubAuthorizationInvalidationTransport(pubsub, {
        topicName,
        ensureTopic: true,
      });
      const message = {
        eventId: '11111111-1111-4111-8111-111111111111',
        kind: 'authorization.invalidated' as const,
        subject: 'capability' as const,
        subjectId: '22222222-2222-4222-8222-222222222222:tickets',
        tenantId: '22222222-2222-4222-8222-222222222222',
        reason: 'capability.changed' as const,
        correlationId: 'corr-emulator',
        occurredAt: new Date().toISOString(),
      };
      await transport.publish(message);
      const received = new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no message received')), 10_000);
        subscription.on('message', (msg) => {
          clearTimeout(timer);
          msg.ack();
          resolve(Buffer.from(msg.data));
        });
        subscription.open();
      });
      const parsed = parseAuthorizationInvalidation(JSON.parse((await received).toString('utf8')));
      expect(parsed).toEqual(message);
    } finally {
      await subscription.delete();
      await pubsub.topic(topicName).delete();
      await pubsub.close();
    }
  }, 30_000);
});
