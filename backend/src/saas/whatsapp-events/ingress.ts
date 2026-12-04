import express, { type Express } from 'express';
import { z } from 'zod';

import { normalizePhoneForStorage } from '../../utils/phone-normalizer';
import { SaasError } from '../errors';
import { resolveWhatsAppWebhook, type WebhookDirectory } from '../whatsapp-webhook';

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

function decode(
  config: SimulatedWhatsAppIngress,
  callbackId: string,
  body: Buffer,
  signature?: string,
) {
  const resolved = resolveWhatsAppWebhook(config.directory, {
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

/** Mounted only in a server composition that injects a simulated directory and worker store. */
export function mountSimulatedWhatsAppIngress(
  app: Express,
  config: SimulatedWhatsAppIngress,
): void {
  app.post(
    '/api/saas/simulation/webhooks/whatsapp/:callbackId',
    express.raw({ type: 'application/json', limit: '256kb', inflate: false }),
    (req, res, next) => {
      void (async () => {
        const body: unknown = req.body;
        if (!Buffer.isBuffer(body)) throw new SaasError(400, 'invalid_request');
        const events = decode(config, req.params.callbackId, body, req.get('x-hub-signature-256'));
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
        res.status(204).end();
      })().catch(next);
    },
  );
}
