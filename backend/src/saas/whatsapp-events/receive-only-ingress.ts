import { timingSafeEqual } from 'node:crypto';
import type { Express, Request, Response } from 'express';

import { SaasError } from '../errors';
import type { WebhookDirectory } from '../whatsapp-webhook';
import {
  mountPreparedWhatsAppIngress,
  type InboundEvent,
  type SimulatedWhatsAppIngress,
} from './ingress';

export const receiveOnlyWhatsAppRoute = '/api/saas/webhooks/whatsapp/:callbackId';

export interface ReceiveOnlyWebhookSnapshot {
  /** One authenticated integration/WABA/line tuple, loaded with least privilege. */
  readonly directory: WebhookDirectory;
  /** Plaintext exists only in this request-local snapshot and is never logged. */
  readonly verifyToken?: string;
  readonly verificationEnabled: boolean;
  readonly receptionConfigured: boolean;
  readonly inboundSenders: readonly string[];
  readonly ingressSuspended: boolean;
}

export interface ReceiveOnlyWhatsAppIngress extends Omit<SimulatedWhatsAppIngress, 'directory'> {
  load(callbackId: string): Promise<ReceiveOnlyWebhookSnapshot | undefined>;
}

function queryValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 ? value : undefined;
}

function sameSecret(received: string, expected: string): boolean {
  const left = Buffer.from(received, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

async function loadSnapshot(
  config: ReceiveOnlyWhatsAppIngress,
  callbackId: string,
): Promise<ReceiveOnlyWebhookSnapshot> {
  try {
    const current = await config.load(callbackId);
    if (!current) throw new SaasError(404, 'not_found');
    return current;
  } catch (error) {
    if (error instanceof SaasError) throw error;
    throw new SaasError(503, 'directory_unavailable');
  }
}

function challenge(config: ReceiveOnlyWhatsAppIngress) {
  return (req: Request, res: Response, next: (error?: unknown) => void) => {
    void (async () => {
      const current = await loadSnapshot(config, req.params.callbackId);
      if (!current.verificationEnabled) throw new SaasError(403, 'receiver_unavailable');
      if (current.verifyToken === undefined || current.verifyToken.length === 0) {
        throw new SaasError(503, 'receiver_not_configured');
      }
      const mode = queryValue(req.query['hub.mode']);
      const token = queryValue(req.query['hub.verify_token']);
      const value = queryValue(req.query['hub.challenge']);
      if (mode !== 'subscribe' || token === undefined || value === undefined || !/^[0-9]{1,20}$/.test(value)) {
        throw new SaasError(400, 'invalid_request');
      }
      if (!sameSecret(token, current.verifyToken)) throw new SaasError(401, 'unauthorized');
      // A challenge is a read-only configuration check. It never enables ingress or dispatch.
      res.status(200).type('text/plain').send(value);
    })().catch(next);
  };
}

function authorizeDelivery(current: ReceiveOnlyWebhookSnapshot, events: readonly InboundEvent[]): void {
  // A signed delivery that decodes to zero persistable events (for example a
  // message_template_status_update) must never be acknowledged as processed.
  if (events.length === 0) throw new SaasError(400, 'invalid_payload');
  // This profile starts on a clean line and has no receipt processor. Do not
  // acknowledge send receipts (including mixed deliveries) as durable work.
  if (events.some((event) => event.kind === 'receipt')) {
    throw new SaasError(403, 'receipts_not_supported');
  }
  const authorized = new Set(current.inboundSenders);
  if (events.some((event) => event.kind === 'message' && !authorized.has(event.phone))) {
    throw new SaasError(403, 'sender_not_authorized');
  }
}

/** SaaS-specific Meta transport. No legacy controller, provider adapter or dispatch route is mounted. */
export function mountReceiveOnlyWhatsAppIngress(
  app: Express,
  config: ReceiveOnlyWhatsAppIngress,
): void {
  app.get(receiveOnlyWhatsAppRoute, challenge(config));
  mountPreparedWhatsAppIngress(app, receiveOnlyWhatsAppRoute, config, async (callbackId) => {
    let current: ReceiveOnlyWebhookSnapshot;
    try {
      current = await loadSnapshot(config, callbackId);
    } catch (error) {
      if (error instanceof SaasError && error.status === 404) {
        throw new SaasError(403, 'unresolved_context');
      }
      throw error;
    }
    if (current.ingressSuspended) throw new SaasError(503, 'ingress_suspended');
    if (!current.receptionConfigured) throw new SaasError(503, 'receiver_not_configured');
    return {
      directory: current.directory,
      authorize: (events) => authorizeDelivery(current, events),
    };
  });
}
