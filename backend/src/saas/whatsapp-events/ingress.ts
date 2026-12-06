import express, { type Express } from 'express';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';

import { normalizePhoneForStorage } from '../../utils/phone-normalizer';
import { SaasError } from '../errors';
import { resolveWhatsAppWebhook, type WebhookDirectory } from '../whatsapp-webhook';
import { recordPilotAdmission, type PilotTelemetry } from './pilot-telemetry';

const externalId = z.string().trim().min(1).max(255);
const timestamp = z
  .string()
  .regex(/^[0-9]{1,10}$/)
  .transform(Number)
  .refine((value) => value >= 946684800 && value < 4102444800)
  .transform((value) => new Date(value * 1000).toISOString());
const phone = z
  .string()
  .regex(/^[+]?[1-9][0-9]{6,14}$/)
  .transform(normalizePhoneForStorage)
  .pipe(z.string().regex(/^[1-9][0-9]{6,14}$/));
const message = z.object({
  id: externalId,
  from: phone,
  timestamp,
  type: z.string().min(1).max(40),
  text: z.object({ body: z.string().max(16384) }).optional(),
});
const receipt = z.object({
  id: externalId,
  recipient_id: phone,
  event_id: externalId.optional(),
  timestamp,
  status: z.enum(['sent', 'delivered', 'read', 'failed']),
});
const mediaInfo = z.object({
  id: externalId,
  mime_type: z.string().max(127).optional(),
  filename: z.string().max(255).optional(),
  caption: z.string().max(16384).optional(),
  sha256: z.string().max(88).optional(),
});
const mediaType = z.enum(['image', 'audio', 'video', 'document', 'sticker']);
const signedBody = z.object({
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          value: z.object({
            messages: z.array(z.unknown()).optional(),
            statuses: z.array(z.unknown()).optional(),
          }),
        }),
      ),
    }),
  ),
});

type LineScope = {
  tenantId: string;
  integrationId: string;
  metaAppId: string;
  wabaId: string;
  metaWabaId: string;
  lineId: string;
  phoneNumberId: string;
};
type EventIdentity = LineScope & { phone: string; externalId: string; occurredAt: string };
type Media = z.infer<typeof mediaInfo>;

export type InboundEvent = EventIdentity &
  (
    | {
        kind: 'message';
        messageType: 'text' | 'unsupported' | z.infer<typeof mediaType>;
        body: string;
        media?: Media;
      }
    | { kind: 'receipt'; status: z.infer<typeof receipt>['status']; providerEventId?: string }
  );

export interface SimulatedWhatsAppIngress {
  directory: WebhookDirectory;
  persist(events: readonly InboundEvent[]): Promise<void>;
  /** An optional post-commit hint. PostgreSQL remains the recovery mechanism. */
  wake?(): Promise<void>;
  /** An HTTP response budget; the store owns effective PostgreSQL cancellation. */
  admissionTimeoutMs?: number;
  /** Records HTTP rejections separately from persistence outcomes. */
  telemetry?: Pick<PilotTelemetry, 'recordAdmission'>;
}

function toMessage(raw: unknown) {
  const parsed = message.parse(raw);
  const media = mediaType.safeParse(parsed.type);
  if (media.success) {
    const info = mediaInfo.parse(z.record(z.string(), z.unknown()).parse(raw)[media.data]);
    return { parsed, messageType: media.data, body: info.caption ?? '', media: info };
  }
  if (parsed.type === 'text' && parsed.text === undefined) {
    throw new SaasError(400, 'invalid_input');
  }
  return {
    parsed,
    messageType: parsed.type === 'text' ? ('text' as const) : ('unsupported' as const),
    body: parsed.text?.body ?? '',
  };
}

export function decodeWhatsAppIngress(
  directory: WebhookDirectory,
  callbackId: string,
  body: Buffer,
  signature?: string,
): InboundEvent[] {
  const resolved = resolveWhatsAppWebhook(directory, {
    callbackId,
    rawBody: body,
    signature,
  });
  if (!resolved.ok) {
    const status = {
      invalid_request: 400,
      unauthorized: 401,
      invalid_payload: 400,
      unresolved_context: 403,
      directory_unavailable: 503,
    }[resolved.code];
    throw new SaasError(status, resolved.code);
  }
  // The resolver already authenticated these exact bytes and validated the entry/change positions.
  const input = signedBody.parse(JSON.parse(body.toString('utf8')) as unknown);
  const events: InboundEvent[] = [];
  for (const context of resolved.contexts) {
    // Campaign lifecycle events are intentionally not subscribed by the SaaS simulation.
    if (context.field !== 'messages') continue;
    const { tenantId, integrationId, metaAppId, wabaId, metaWabaId, lineId, phoneNumberId } =
      context;
    const scope = { tenantId, integrationId, metaAppId, wabaId, metaWabaId, lineId, phoneNumberId };
    const change = input.entry[context.entryIndex]?.changes[context.changeIndex];
    if (!change) throw new SaasError(400, 'invalid_payload');
    for (const raw of change.value.messages ?? []) {
      const { parsed, ...fields } = toMessage(raw);
      events.push({
        kind: 'message',
        ...scope,
        externalId: parsed.id,
        phone: parsed.from,
        occurredAt: parsed.timestamp,
        ...fields,
      });
    }
    for (const raw of change.value.statuses ?? []) {
      const parsed = receipt.parse(raw);
      events.push({
        kind: 'receipt',
        ...scope,
        externalId: parsed.id,
        phone: parsed.recipient_id,
        occurredAt: parsed.timestamp,
        status: parsed.status,
        providerEventId: parsed.event_id,
      });
    }
  }
  return events;
}

interface PreparedWhatsAppIngress {
  directory: WebhookDirectory;
  authorize?(events: readonly InboundEvent[]): void;
}

type IngressTransport = Omit<SimulatedWhatsAppIngress, 'directory'>;

/** Shared raw-body, deadline, persistence and post-commit wake transport. */
export function mountPreparedWhatsAppIngress(
  app: Express,
  route: string,
  config: IngressTransport,
  prepare: (callbackId: string) => Promise<PreparedWhatsAppIngress>,
): void {
  const timeout = config.admissionTimeoutMs ?? 5_000;
  if (!Number.isSafeInteger(timeout) || timeout < 50 || timeout > 30_000) {
    throw new RangeError('Invalid WhatsApp admission timeout');
  }
  const parseBody = express.raw({ type: 'application/json', limit: '256kb', inflate: false });
  app.post(route, (req, res, next) => {
    const deadline = performance.now() + timeout;
    let bodyComplete = false;
    const closed = () => res.writableEnded || res.destroyed;
    const expire = () => {
      if (closed()) return;
      recordPilotAdmission(config.telemetry, bodyComplete ? 'failure' : 'body_timeout');
      if (!bodyComplete) res.set('Connection', 'close');
      res.status(bodyComplete ? 503 : 408).json({
        error: bodyComplete ? 'inbox_unavailable' : 'request_timeout',
      });
    };
    const timer = setTimeout(expire, timeout);
    const stopTimer = () => clearTimeout(timer);
    res.once('finish', stopTimer);
    res.once('close', stopTimer);

    const stillAdmitting = () => {
      if (!closed() && performance.now() >= deadline) expire();
      return !closed();
    };
    const admit = async () => {
      let events: InboundEvent[];
      try {
        const body: unknown = req.body;
        if (!Buffer.isBuffer(body)) throw new SaasError(400, 'invalid_request');
        const prepared = await prepare(req.params.callbackId);
        events = decodeWhatsAppIngress(
          prepared.directory,
          req.params.callbackId,
          body,
          req.get('x-hub-signature-256'),
        );
        prepared.authorize?.(events);
      } catch (error) {
        recordPilotAdmission(
          config.telemetry,
          error instanceof SaasError && error.status >= 500 ? 'failure' : 'denied',
        );
        throw error;
      }
      if (!stillAdmitting()) return;
      if (events.length > 0) {
        try {
          await config.persist(events);
        } catch (error) {
          if (error instanceof SaasError) throw error;
          throw new SaasError(503, 'inbox_unavailable');
        }
        // Never let a blocked or failed broker prevent acknowledgement of committed data.
        if (config.wake)
          void Promise.resolve()
            .then(() => config.wake?.())
            .catch(() => undefined);
      }
      if (stillAdmitting()) res.status(204).end();
    };
    parseBody(req, res, (error?: unknown) => {
      if (!stillAdmitting()) return;
      if (error !== undefined) {
        recordPilotAdmission(config.telemetry, 'denied');
        next(error);
        return;
      }
      bodyComplete = true;
      void admit().catch((failure: unknown) => {
        if (stillAdmitting()) next(failure);
      });
    });
  });
}

/** Mounted only in a server composition that injects a simulated directory and worker store. */
export function mountSimulatedWhatsAppIngress(
  app: Express,
  config: SimulatedWhatsAppIngress,
): void {
  mountPreparedWhatsAppIngress(
    app,
    '/api/saas/simulation/webhooks/whatsapp/:callbackId',
    config,
    () => Promise.resolve({ directory: config.directory }),
  );
}
