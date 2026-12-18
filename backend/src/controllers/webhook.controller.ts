import { ConversationChannel } from '@prisma/client';
import { runAsSystem, runWithTenant } from '../database/tenant-context';
import { resolveTenantByCommunicationLine } from '../services/tenants/tenant-resolver.service';
import { DeliveryStatusService } from '../services/whatsapp/delivery-status.service';
import { CampaignStatusService } from '../services/campaigns/campaign-status.service';
import { InboundIngestionService } from '../services/ingress/inbound-ingestion.service';
import { ReactionService } from '../services/whatsapp/reaction.service';
/**
 * WebhookController — HTTP adapter para endpoints del webhook de WhatsApp.
 *
 * Flujo del POST:
 * 1. Parsear y validar payload
 * 2. Persistir InboxEvent en DB (para auditoría y replay) — ANTES de responder 200,
 *    para garantizar durabilidad: si la DB falla, se responde 500 y Meta reintenta.
 * 3. Persistir estados de campañas y encolar inbound (o dejar pending para barrido DB)
 * 4. Responder 200 OK a Meta (< 5s)
 * 5. Auditoría (WebhookEventLog) y delivery statuses del chat como best-effort posterior
 *
 * La firma HMAC ya fue validada por metaSignature.middleware.ts.
 * La idempotencia ya fue verificada por idempotency.middleware.ts.
 *
 * Deduplicación en capas (defensa en profundidad):
 *  1. idempotency.middleware (DB por wamid): corta replays de Meta antes del controller.
 *  2. InboxEvent.upsert (DB por wamid): durabilidad + dedupe persistente ante replays.
 *  3. FsmRouterV2 (lease lock en `conversation_meta`): serializa el procesamiento por conversación.
 *
 * Aislamiento multi-tenant: Meta no envía tenant. Cada línea se resuelve desde
 * `communication_lines` (phone_number_id o WABA id) y todo acceso a datos se
 * ejecuta dentro de `runWithTenant(tenantId, ...)`.
 */
import { TemplateStatusService } from '../services/templates/template-status.service';
import { Request, Response } from 'express';
import { env } from '../config/env.config';
import { MessageRepository } from '../repositories/message.repository';
import { InboxProcessorService } from '../services/events/inbox-processor.service';
import { PrismaService } from '../services/prisma.service';
import { RealtimeNotifier } from '../services/realtime/realtime-notifier.service';
import { WebhookParserService } from '../services/whatsapp/webhook-parser.service';
import { WhatsAppProvider } from '../services/whatsapp/whatsapp.provider';
import { WaWebhookChange, WaWebhookEntry, WaWebhookPayload } from '../types/whatsapp.types';
import { createStructuredLogger } from '../utils/structured-logger';

const log = createStructuredLogger('WebhookController');

export class WebhookController {
  private readonly verifyToken: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly inboxProcessor: InboxProcessorService,
    private readonly webhookParser: WebhookParserService,
    private readonly messageRepo: MessageRepository,
    private readonly whatsappProvider?: WhatsAppProvider,
    private readonly realtimeNotifier?: RealtimeNotifier,
    private readonly ingestion?: InboundIngestionService,
  ) {
    this.verifyToken = env.WHATSAPP_VERIFY_TOKEN;
  }

  /**
   * GET /webhook — verificación del webhook por Meta.
   */
  verifyWebhookChallenge = (req: Request, res: Response): void => {
    const mode = req.query['hub.mode'] as string | undefined;
    const token = req.query['hub.verify_token'] as string | undefined;
    const challenge = req.query['hub.challenge'] as string | undefined;

    if (mode === 'subscribe' && token === this.verifyToken) {
      console.log('[WebhookController] Verificación de webhook exitosa');
      res.status(200).send(challenge);
      return;
    }

    console.warn('[WebhookController] Verificación fallida — token inválido o modo incorrecto');
    res.status(403).send('Forbidden');
  };

  /**
   * POST /webhook — recibe mensajes y eventos entrantes de WhatsApp.
   */
  receiveWebhookMessage = async (req: Request, res: Response): Promise<void> => {
    const correlationId = res.locals.correlationId ?? 'unknown';
    const payload = req.body as WaWebhookPayload | undefined;

    if (!payload || typeof payload !== 'object') {
      res.status(400).json({ error: 'Invalid payload' });
      return;
    }

    if (!this.webhookParser.isWhatsAppPayload(payload)) {
      res.status(200).json({ status: 'ignored' });
      return;
    }

    let parsed: ReturnType<WebhookParserService['parse']>;
    try {
      parsed = this.webhookParser.parse(payload);
    } catch (err: unknown) {
      // Payload estructuralmente inválido: reintentar no ayudaría → 200 para no forzar retries.
      console.error('[WebhookController] Error parseando payload, se ignora:', err);
      res.status(200).json({ status: 'ignored', reason: 'unparseable' });
      return;
    }

    // Resolver el tenant dueño de cada línea/WABA antes de tocar la DB.
    // Sin tenant resoluble no se persisten filas huérfanas (fail-safe: 200 ignored).
    let tenantPlan: {
      changeGroups: Array<{ tenantId: string; payload: WaWebhookPayload }>;
      messageTenants: Array<{ message: (typeof parsed.messages)[number]; tenantId: string }>;
      reactionTenants: Array<{ reaction: (typeof parsed.reactions)[number]; tenantId: string }>;
      statusTenants: Array<{ status: (typeof parsed.statuses)[number]; tenantId: string }>;
      tenantIds: string[];
    };
    try {
      tenantPlan = await this.resolveTenantPlan(payload, parsed);
    } catch (err: unknown) {
      console.error('[WebhookController] Error resolviendo tenant, se devuelve 500:', err);
      res.status(500).json({ error: 'processing_failed' });
      return;
    }

    if (tenantPlan.tenantIds.length === 0) {
      console.warn('[WebhookController] Evento sin tenant resoluble, se ignora', correlationId);
      res.status(200).json({ status: 'ignored', reason: 'unknown_tenant' });
      return;
    }

    // Persistir y encolar mensajes inbound ANTES de responder 200.
    // Garantiza durabilidad: si la DB falla, Meta recibe 500 y reintenta el webhook.
    try {
      for (const group of tenantPlan.changeGroups) {
        await runWithTenant(group.tenantId, async () => {
          await new TemplateStatusService(this.prisma).ingest(group.payload);
          await new CampaignStatusService(this.prisma).ingest(group.payload);
        });
      }

      await this.persistInboundMessages(tenantPlan.messageTenants, correlationId);

      // Las reacciones mutan un mensaje existente; nunca crean uno nuevo.
      for (const { reaction, tenantId } of tenantPlan.reactionTenants) {
        await runWithTenant(tenantId, () =>
          new ReactionService(this.prisma, this.realtimeNotifier).apply([reaction]),
        );
      }

      if (tenantPlan.statusTenants.length) {
        for (const tenantId of tenantPlan.tenantIds) {
          const statuses = tenantPlan.statusTenants
            .filter((entry) => entry.tenantId === tenantId)
            .map((entry) => entry.status);
          if (!statuses.length) continue;
          await runWithTenant(tenantId, () =>
            this.prisma.webhookEventLog.create({
              data: {
                tenantId,
                correlationId,
                processedOk: false,
                rawPayload: {
                  kind: 'delivery-receipts-v1',
                  attempts: 0,
                  statuses: statuses.map((s) => ({
                    wamid: s.wamid,
                    status: s.status,
                    timestamp: s.timestamp,
                    ...(s.errorCode !== undefined ? { errorCode: s.errorCode } : {}),
                    ...(s.errorTitle ? { errorTitle: s.errorTitle.slice(0, 255) } : {}),
                  })),
                },
              },
            }),
          );
        }
      }
    } catch (err: unknown) {
      console.error('[WebhookController] Error persistiendo inbound, se devuelve 500:', err);
      res.status(500).json({ error: 'processing_failed' });
      return;
    }

    // Meta requiere 200 OK en menos de 5 segundos
    res.status(200).json({ status: 'ok' });

    // Auditoría y delivery statuses como best-effort posterior (no bloquean la respuesta)
    void this.recordAudit(payload, correlationId, req.ip, tenantPlan.tenantIds);
    void this.persistDeliveryStatuses(tenantPlan.statusTenants);
  };

  private async resolveLineTenant(phoneNumberId: string | undefined): Promise<string | null> {
    if (!phoneNumberId) return null;
    return resolveTenantByCommunicationLine(
      this.prisma,
      ConversationChannel.whatsapp,
      phoneNumberId,
    );
  }

  private async resolveWabaTenant(wabaId: string | undefined): Promise<string | null> {
    if (!wabaId) return null;
    const lines = await runAsSystem(
      () =>
        this.prisma.communicationLine.findMany({
          where: {
            channel: ConversationChannel.whatsapp,
            whatsappBusinessAccountId: wabaId,
          },
          select: { tenantId: true },
        }),
      'webhook:resolve-waba-tenant',
    );
    const tenantIds = [...new Set(lines.map((line) => line.tenantId).filter(Boolean))];
    return tenantIds.length === 1 ? tenantIds[0]! : null;
  }

  private async resolveTenantPlan(
    payload: WaWebhookPayload,
    parsed: ReturnType<WebhookParserService['parse']>,
  ): Promise<{
    changeGroups: Array<{ tenantId: string; payload: WaWebhookPayload }>;
    messageTenants: Array<{ message: (typeof parsed.messages)[number]; tenantId: string }>;
    reactionTenants: Array<{ reaction: (typeof parsed.reactions)[number]; tenantId: string }>;
    statusTenants: Array<{ status: (typeof parsed.statuses)[number]; tenantId: string }>;
    tenantIds: string[];
  }> {
    const lineCache = new Map<string, string | null>();
    const resolveLine = async (phoneNumberId: string | undefined) => {
      if (!phoneNumberId) return null;
      if (lineCache.has(phoneNumberId)) return lineCache.get(phoneNumberId) ?? null;
      const tenantId = await this.resolveLineTenant(phoneNumberId);
      lineCache.set(phoneNumberId, tenantId);
      return tenantId;
    };

    const wabaCache = new Map<string, string | null>();
    const resolveWaba = async (wabaId: string | undefined) => {
      if (!wabaId) return null;
      if (wabaCache.has(wabaId)) return wabaCache.get(wabaId) ?? null;
      const tenantId = await this.resolveWabaTenant(wabaId);
      wabaCache.set(wabaId, tenantId);
      return tenantId;
    };

    const tenantChangeMap = new Map<string, WaWebhookEntry[]>();
    const entries = Array.isArray(payload.entry) ? payload.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change.value as Partial<WaWebhookChange['value']> | undefined;
        const phoneNumberId =
          typeof value?.metadata?.phone_number_id === 'string'
            ? value.metadata.phone_number_id
            : undefined;
        const tenantId =
          change.field === 'message_template_status_update'
            ? ((await resolveWaba(entry.id)) ?? (await resolveLine(phoneNumberId)))
            : await resolveLine(phoneNumberId);
        if (!tenantId) continue;
        const group = tenantChangeMap.get(tenantId) ?? [];
        let groupedEntry = group.find((candidate) => candidate.id === entry.id);
        if (!groupedEntry) {
          groupedEntry = { id: entry.id, changes: [] };
          group.push(groupedEntry);
        }
        groupedEntry.changes.push(change);
        tenantChangeMap.set(tenantId, group);
      }
    }

    const changeGroups = [...tenantChangeMap.entries()].map(([tenantId, entriesForTenant]) => ({
      tenantId,
      payload: { ...payload, entry: entriesForTenant },
    }));

    const messageTenants: Array<{
      message: (typeof parsed.messages)[number];
      tenantId: string;
    }> = [];
    for (const message of parsed.messages) {
      const tenantId = await resolveLine(message.phoneNumberId);
      if (tenantId) messageTenants.push({ message, tenantId });
    }

    const reactionTenants: Array<{
      reaction: (typeof parsed.reactions)[number];
      tenantId: string;
    }> = [];
    for (const reaction of parsed.reactions) {
      const tenantId = await resolveLine(reaction.phoneNumberId);
      if (tenantId) reactionTenants.push({ reaction, tenantId });
    }

    const statusTenants: Array<{
      status: (typeof parsed.statuses)[number];
      tenantId: string;
    }> = [];
    for (const status of parsed.statuses) {
      const tenantId = await resolveLine(status.phoneNumberId);
      if (tenantId) statusTenants.push({ status, tenantId });
    }

    const tenantIds = [
      ...new Set([
        ...changeGroups.map((group) => group.tenantId),
        ...messageTenants.map((entry) => entry.tenantId),
        ...reactionTenants.map((entry) => entry.tenantId),
        ...statusTenants.map((entry) => entry.tenantId),
      ]),
    ];

    return { changeGroups, messageTenants, reactionTenants, statusTenants, tenantIds };
  }

  private async persistInboundMessages(
    messages: Array<{
      message: ReturnType<WebhookParserService['parse']>['messages'][number];
      tenantId: string;
    }>,
    correlationId: string,
  ): Promise<void> {
    for (const { message: msg, tenantId } of messages) {
      await runWithTenant(tenantId, async () => {
        const inboxEvent = this.ingestion
          ? await this.ingestion.ingest(msg, correlationId)
          : await this.prisma.inboxEvent.upsert({
              where: { wamid: msg.wamid },
              update: {}, // si ya existe (replay), no actualizar
              create: {
                tenantId,
                wamid: msg.wamid,
                phone: msg.phone,
                payload: msg as object,
                idempotencyKey: msg.wamid,
              },
            });

        if (inboxEvent.status === 'pending') {
          try {
            await this.inboxProcessor.enqueue(msg, inboxEvent.id);
          } catch (error) {
            if (!this.ingestion) throw error;
            log('warn', 'inbox.dispatch_recoverable', correlationId, {
              inboxEventId: inboxEvent.id,
              error: String(error),
            });
          }

          if (env.BATCHING_WINDOW_MS > 0 && this.whatsappProvider) {
            // Best-effort typing indicator: nunca debe bloquear el 200 ni descartar el evento.
            this.whatsappProvider
              .sendTypingIndicator(msg.phone, msg.wamid, {
                lineExternalIdentifier: msg.phoneNumberId,
                allowDefault: true,
              })
              .catch((err: unknown) => {
                console.warn('[WebhookController] Error enviando typing indicator:', err);
              });
          }
        }
      });
    }
  }

  private async recordAudit(
    payload: WaWebhookPayload,
    correlationId: string,
    ip: string | undefined,
    tenantIds: string[],
  ): Promise<void> {
    for (const tenantId of tenantIds) {
      try {
        await runWithTenant(tenantId, () =>
          this.prisma.webhookEventLog.create({
            data: {
              tenantId,
              correlationId,
              rawPayload: {
                object: payload.object,
                entries: payload.entry?.map((entry) => ({
                  id: entry.id,
                  fields: entry.changes?.map((change) => change.field),
                })),
              },
              ipAddress: ip,
              processedOk: true,
            },
          }),
        );
      } catch (err: unknown) {
        console.warn('[WebhookController] Error guardando WebhookEventLog:', err);
      }
    }
  }

  private async persistDeliveryStatuses(
    statuses: Array<{
      status: ReturnType<WebhookParserService['parse']>['statuses'][number];
      tenantId: string;
    }>,
  ): Promise<void> {
    const byTenant = new Map<string, Array<(typeof statuses)[number]['status']>>();
    for (const { status, tenantId } of statuses) {
      const group = byTenant.get(tenantId) ?? [];
      group.push(status);
      byTenant.set(tenantId, group);
    }
    for (const [tenantId, tenantStatuses] of byTenant) {
      try {
        await runWithTenant(tenantId, () =>
          new DeliveryStatusService(this.prisma, this.messageRepo, this.realtimeNotifier).apply(
            tenantStatuses,
          ),
        );
      } catch (err: unknown) {
        console.warn('[WebhookController] Error aplicando delivery statuses:', err);
      }
    }
  }
}
