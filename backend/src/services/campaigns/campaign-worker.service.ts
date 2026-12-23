import { CampaignMessageService } from './campaign-message.service';
import type { CampaignRecipient } from '@prisma/client';
import { formatPhoneForMeta } from '../../utils/phone-normalizer';
import { PostgresRateLimiter } from '../postgres-rate-limiter.service';
import { WhatsAppQuotaService } from '../whatsapp/whatsapp-quota.service';
import { PrismaService } from '../prisma.service';
import {
  BackgroundTaskDispatcher,
  BackgroundTaskResult,
} from '../tasks/cloud-tasks-dispatcher.service';
import type { MetaTemplate } from '../templates/template-management.service';
import { WhatsAppLineConfigResolver } from '../whatsapp/whatsapp-line-config.resolver';
import { buildCampaignPayload } from './campaign-contract';
import { runAsSystem, runWithTenant, requireTenantId } from '../../database/tenant-context';
import { AuthorizationService } from '../authorization.service';
import { assertAdmissionOpen } from '../../utils/process-lifecycle';
import { createStructuredLogger } from '../../utils/structured-logger';

const log = createStructuredLogger('CampaignWorker');

const BATCH_SIZE = 25;
const CONCURRENCY = 5;
const MAX_ATTEMPTS = 5;
const rate = Number(process.env.CAMPAIGN_MESSAGES_PER_SECOND ?? 5);
if (!Number.isInteger(rate) || rate < 1 || rate > 80)
  throw new Error('CAMPAIGN_MESSAGES_PER_SECOND debe ser 1–80');

export function retryDelay(attempt: number, retryAfter: string | null, now = Date.now()): number {
  const seconds =
    retryAfter && /^\d+$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : retryAfter
        ? Date.parse(retryAfter) - now
        : 0;
  return Math.max(
    Number.isFinite(seconds) ? seconds : 0,
    Math.min(300_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 1000),
  );
}
export class CampaignWorkerService {
  private readonly limiter: PostgresRateLimiter;
  private readonly resolver: WhatsAppLineConfigResolver;
  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatcher?: BackgroundTaskDispatcher,
    private readonly quotaService?: WhatsAppQuotaService,
  ) {
    this.limiter = new PostgresRateLimiter(prisma);
    this.resolver = new WhatsAppLineConfigResolver(prisma);
  }

  async processBatch(id: string): Promise<BackgroundTaskResult> {
    assertAdmissionOpen();
    // La tarea llega solo con el id: se resuelve el tenant de la campaña bajo
    // contexto de sistema y luego todo el lote corre aislado por tenant.
    const campaign = await runAsSystem(
      () => this.prisma.campaign.findUnique({ where: { id } }),
      'campaign-worker:load-campaign',
    );
    if (!campaign) return 'not_found';
    return runWithTenant(campaign.tenantId, () => this.processCampaign(campaign));
  }

  private async processCampaign(campaign: {
    id: string;
    tenantId: string;
    createdBy: string;
    lineId: string;
    phoneNumberId: string;
    templateSnapshot: unknown;
  }): Promise<BackgroundTaskResult> {
    const id = campaign.id;
    const tenantId = campaign.tenantId;
    const tenant =
      typeof this.prisma.tenant?.findUnique === 'function'
        ? await this.prisma.tenant.findUnique({
            where: { id: tenantId },
            select: { status: true },
          })
        : null;
    if (tenant?.status === 'suspended') return 'noop';
    const authz =
      typeof this.prisma.user?.findUnique === 'function'
        ? new AuthorizationService(this.prisma)
        : null;
    if (authz) {
      const permissions = await authz.getUserPermissionSlugs(campaign.createdBy);
      if (!permissions.includes('campanas_whatsapp.create')) return 'noop';
    }
    // Never replay an HTTP call whose outcome may already exist at Meta.
    await this.prisma.$executeRaw`
      UPDATE campaign_recipients
      SET dispatch_state = 'uncertain'::"CampaignDispatchState",
          error_code = 'STALE_SEND_REVIEW_REQUIRED'
      WHERE tenant_id = ${tenantId}::uuid
        AND campaign_id = ${id}::uuid
        AND dispatch_state = 'sending'::"CampaignDispatchState"
        AND locked_at < clock_timestamp() - interval '120 seconds'
    `;
    const [{ now: dbNow }] = await this.prisma.$queryRaw<Array<{ now: Date }>>`
      SELECT clock_timestamp() AS now
    `;
    const rows = await this.prisma.campaignRecipient.findMany({
      where: {
        tenantId,
        campaignId: id,
        dispatchState: 'queued',
        nextAttemptAt: { lte: dbNow },
      },
      orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
      take: BATCH_SIZE,
    });
    if (rows.length) {
      // Resolve credentials before claiming any recipient: config failures remain retryable.
      const config = await this.resolver.resolve({ lineId: campaign.lineId, allowDefault: false });
      if (config.phoneNumberId !== campaign.phoneNumberId)
        throw new Error('La línea de la campaña cambió de número');
      await this.prisma.campaign.updateMany({
        where: { id, tenantId },
        data: { status: 'running' },
      });
      for (let offset = 0; offset < rows.length; offset += CONCURRENCY) {
        const results = await Promise.allSettled(
          rows
            .slice(offset, offset + CONCURRENCY)
            .map((row) =>
              this.send(
                row,
                tenantId,
                campaign.templateSnapshot as unknown as MetaTemplate,
                config,
              ),
            ),
        );
        if (results.some((r) => r.status === 'rejected'))
          throw new Error('No se pudo persistir un resultado del lote');
      }
    }
    const unprojected = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM campaign_recipients r WHERE r.tenant_id = ${tenantId}::uuid
      AND r.campaign_id = ${id}::uuid AND r.message_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM messages m WHERE m.tenant_id = r.tenant_id
        AND m.idempotency_key = 'campaign:' || r.id::text
      ) LIMIT 25`;
    for (const row of unprojected) await new CampaignMessageService(this.prisma).sync(row.id);
    await this.refreshStatus(id, tenantId);
    const next = await this.prisma.campaignRecipient.findFirst({
      where: { tenantId, campaignId: id, dispatchState: 'queued' },
      orderBy: { nextAttemptAt: 'asc' },
    });
    if (next) {
      const when = Math.max(Date.now() + 1000, next.nextAttemptAt.getTime());
      await this.dispatcher?.dispatchCampaign?.(id, { seconds: Math.ceil(when / 1000) });
    }
    return rows.length ? 'processed' : 'noop';
  }

  private async send(
    row: CampaignRecipient,
    tenantId: string,
    template: MetaTemplate,
    config: Awaited<ReturnType<WhatsAppLineConfigResolver['resolve']>>,
  ) {
    // Durable quota reservation (all applicable dimensions) before external effect.
    if (this.quotaService) {
      const res = await this.quotaService.reserve({
        tenantId,
        lineId: config.lineId,
        phoneNumberId: config.phoneNumberId,
        operationType: 'campaign',
        operationId: row.id,
        attemptKey: String(row.attempts + 1),
        recipient: row.phone,
      });
      if (!res.allowed) {
        await this.prisma.$executeRaw`
          UPDATE campaign_recipients
          SET next_attempt_at = ${res.nextEligibleAt ?? new Date(Date.now() + 1000)}
          WHERE tenant_id = ${tenantId}::uuid
            AND id = ${row.id}::uuid
            AND dispatch_state = 'queued'::"CampaignDispatchState"
        `;
        return;
      }
      // store reservation id on row? keep in closure via local; consume after success
      (row as { _reservationId?: string })._reservationId = res.reservationId;
    } else if ((await this.limiter.increment('campaign-send', config.phoneNumberId, 1)) > rate) {
      await this.prisma.$executeRaw`
        UPDATE campaign_recipients
        SET next_attempt_at = clock_timestamp() + interval '1 second'
        WHERE tenant_id = ${tenantId}::uuid
          AND id = ${row.id}::uuid
          AND dispatch_state = 'queued'::"CampaignDispatchState"
      `;
      return;
    }
    const payload = buildCampaignPayload(
      template,
      row.variables as Record<string, string>,
      formatPhoneForMeta(row.phone),
      row.id,
    );
    const claim = await this.prisma.$queryRaw<Array<{ attempts: number }>>`
      UPDATE campaign_recipients
      SET dispatch_state = 'sending'::"CampaignDispatchState",
          locked_at = clock_timestamp(),
          attempts = attempts + 1,
          error_code = NULL
      WHERE tenant_id = ${tenantId}::uuid
        AND id = ${row.id}::uuid
        AND dispatch_state = 'queued'::"CampaignDispatchState"
        AND next_attempt_at <= clock_timestamp()
      RETURNING attempts
    `;
    const generation = claim[0]?.attempts;
    if (generation === undefined) return;
    const ownedWhere = {
      tenantId,
      id: row.id,
      dispatchState: 'sending' as const,
      attempts: generation,
    };
    const renewed = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE campaign_recipients
      SET locked_at = clock_timestamp()
      WHERE tenant_id = ${tenantId}::uuid
        AND id = ${row.id}::uuid
        AND dispatch_state = 'sending'::"CampaignDispatchState"
        AND attempts = ${generation}
        AND locked_at IS NOT NULL
        AND locked_at > clock_timestamp() - interval '120 seconds'
      RETURNING id
    `;
    if (renewed.length !== 1) {
      log('warn', 'campaign.ownership_lost', row.id, { attempts: generation });
      return;
    }
    let response: Response;
    try {
      response = await fetch(config.messagesUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      const rid = (row as { _reservationId?: string })._reservationId;
      if (rid && this.quotaService) await this.quotaService.markUncertain(rid);
      const updated = await this.prisma.campaignRecipient.updateMany({
        where: ownedWhere,
        data: { dispatchState: 'uncertain', errorCode: 'NETWORK_OUTCOME_UNKNOWN' },
      });
      if (updated.count !== 1) {
        log('warn', 'campaign.ownership_lost', row.id, { attempts: generation });
      }
      return;
    }
    let body: { messages?: Array<{ id?: string }>; error?: { code?: number } } = {};
    try {
      body = (await response.json()) as typeof body;
    } catch {
      /* Classified by HTTP status below. */
    }
    if (response.ok && typeof body.messages?.[0]?.id === 'string' && body.messages[0].id) {
      // A fast webhook may already have attached the wamid and advanced the status.
      const updated = await this.prisma.campaignRecipient.updateMany({
        where: { ...ownedWhere, messageId: null },
        data: {
          messageId: body.messages[0].id,
          dispatchState: 'accepted',
          acceptedAt: new Date(),
          lockedAt: null,
        },
      });
      if (updated.count === 1) {
        const rid = (row as { _reservationId?: string })._reservationId;
        if (rid && this.quotaService) await this.quotaService.consume(rid);
        await new CampaignMessageService(this.prisma).sync(row.id);
      } else {
        log('debug', 'campaign.accept_not_applied', row.id, { attempts: generation });
      }
      return;
    }
    const throttled =
      response.status === 429 ||
      (!response.ok && [4, 80007, 130429, 131048, 131056].includes(body.error?.code ?? 0));
    const attempt = generation;
    if (throttled && attempt < MAX_ATTEMPTS) {
      const delayMs = retryDelay(attempt, response.headers.get('retry-after'));
      const updated = await this.prisma.$executeRaw`
        UPDATE campaign_recipients
        SET dispatch_state = 'queued'::"CampaignDispatchState",
            locked_at = NULL,
            next_attempt_at = clock_timestamp() + ${delayMs} * interval '1 millisecond',
            error_code = ${String(body.error?.code ?? response.status)}
        WHERE tenant_id = ${tenantId}::uuid
          AND id = ${row.id}::uuid
          AND dispatch_state = 'sending'::"CampaignDispatchState"
          AND attempts = ${generation}
      `;
      if (updated !== 1) log('warn', 'campaign.ownership_lost', row.id, { attempts: generation });
    } else if (response.status >= 500 || response.ok) {
      const rid = (row as { _reservationId?: string })._reservationId;
      if (rid && this.quotaService) await this.quotaService.markUncertain(rid);
      const updated = await this.prisma.campaignRecipient.updateMany({
        where: ownedWhere,
        data: { dispatchState: 'uncertain', errorCode: 'META_OUTCOME_UNKNOWN' },
      });
      if (updated.count !== 1) {
        log('warn', 'campaign.ownership_lost', row.id, { attempts: generation });
      }
    } else {
      const rid = (row as { _reservationId?: string })._reservationId;
      if (rid && this.quotaService) await this.quotaService.releasePreEffect(rid);
      const updated = await this.prisma.campaignRecipient.updateMany({
        where: ownedWhere,
        data: {
          dispatchState: 'finished',
          status: 'failed',
          failedAt: new Date(),
          lockedAt: null,
          errorCode: String(body.error?.code ?? response.status),
        },
      });
      if (updated.count !== 1) {
        log('warn', 'campaign.ownership_lost', row.id, { attempts: generation });
      }
    }
  }

  async refreshStatus(id: string, tenantIdOverride?: string): Promise<void> {
    const tenantId = tenantIdOverride ?? requireTenantId();
    // One statement/snapshot avoids stale counters overwriting a newer state.
    await this.prisma.$executeRaw`
      UPDATE campaigns c SET status = CASE
        WHEN EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.tenant_id = c.tenant_id AND r.campaign_id = c.id AND r.dispatch_state IN ('queued', 'sending')) THEN 'running'::"CampaignStatus"
        WHEN EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.tenant_id = c.tenant_id AND r.campaign_id = c.id AND r.dispatch_state = 'uncertain') THEN 'needs_review'::"CampaignStatus"
        ELSE 'completed'::"CampaignStatus" END, updated_at = NOW()
      WHERE c.id = ${id}::uuid AND c.tenant_id = ${tenantId}::uuid`;
  }

  start(): () => void {
    let stopped = false;
    let timer: NodeJS.Timeout;
    const tick = async () => {
      try {
        const campaigns = await runAsSystem(
          () =>
            this.prisma.campaign.findMany({
              where: { status: { in: ['queued', 'running', 'needs_review'] } },
              orderBy: { updatedAt: 'asc' },
              take: 10,
              select: { id: true },
            }),
          'campaign-worker:poll',
        );
        for (const c of campaigns) {
          if (stopped) break;
          try {
            await this.processBatch(c.id);
          } catch {
            console.error('[Campaign] Lote pendiente de recuperación', { campaignId: c.id });
          }
        }
      } finally {
        if (!stopped)
          timer = setTimeout(() => {
            void tick().catch(() => console.error('[Campaign] Poll fallido'));
          }, 1000);
      }
    };
    void tick().catch(() => console.error('[Campaign] Poll fallido'));
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }
}
