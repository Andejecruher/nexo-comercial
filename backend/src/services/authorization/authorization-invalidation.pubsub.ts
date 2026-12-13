/**
 * Phase 2.7E — Pub/Sub transport for internal authorization invalidations.
 *
 * This reuses the existing Pub/Sub client and topic helpers. It is NOT the
 * realtime-events stream: authorization invalidations are internal metadata and
 * must never reach a WebSocket client. Ordering is not required because
 * consumers never apply the message as a snapshot.
 */
import { env } from '../../config/env.config';
import {
  createPubSubClient,
  ensureTopicOnce,
  PubSubClientLike,
  publishJsonMessage,
} from '../realtime/pubsub.util';
import { AuthorizationInvalidationMessage } from './authorization-invalidation.contracts';
import type { AuthorizationInvalidationTransport } from './authorization-invalidation.service';

export const AUTHORIZATION_INVALIDATION_TOPIC = 'authorization-events';

export class PubSubAuthorizationInvalidationTransport
  implements AuthorizationInvalidationTransport
{
  constructor(
    private readonly pubsub: PubSubClientLike = createPubSubClient(),
    private readonly options: { topicName?: string; ensureTopic?: boolean } = {},
  ) {}

  async publish(message: AuthorizationInvalidationMessage): Promise<void> {
    const topicName = this.options.topicName ?? AUTHORIZATION_INVALIDATION_TOPIC;
    if (this.options.ensureTopic ?? env.NODE_ENV !== 'production') {
      try {
        await ensureTopicOnce(this.pubsub, topicName);
      } catch {
        // The topic may be provisioned by deploy; publication still surfaces
        // its own error and the durable row is retried.
      }
    }
    await publishJsonMessage(this.pubsub, {
      topicName,
      payload: message as unknown as Record<string, unknown>,
      ordered: false,
    });
  }
}
