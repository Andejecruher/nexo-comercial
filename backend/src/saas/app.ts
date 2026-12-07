import type { Prisma, PrismaClient } from '@prisma/client';
import cors from 'cors';
import express, { type Express, type Request, type Response, type RequestHandler } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import {
  assetKind,
  brandingDto,
  brandingInput,
  companySlug,
  etag,
  normalizePng,
  versionInput,
  type BrandingRow,
} from './branding';
import { campaignAction, campaignInput, campaigns, templateInput } from './campaigns';
import { runInTenant, type TenantContext } from './context';
import {
  conversationHistory,
  conversationsQuery,
  historyPageQuery,
  historyPermission,
} from './conversation-history';
import { contactInput, contactQuery, crm, pageCursor, tagInput } from './crm';
import { handleSaasError, SaasError } from './errors';
import { createIdentity, hashToken, newToken } from './identity';
import { whatsapp } from './whatsapp-admin';
import { createWhatsappCredentialSealer } from './whatsapp-credentials';
import {
  mountSimulatedWhatsAppIngress,
  type SimulatedWhatsAppIngress,
} from './whatsapp-events/ingress';
import {
  mountReceiveOnlyWhatsAppIngress,
  type ReceiveOnlyWhatsAppIngress,
} from './whatsapp-events/receive-only-ingress';
import { queueSimulatedWhatsAppText } from './whatsapp-events/send';
import { simulatedWhatsAppAttention } from './whatsapp-events/attention';
import {
  readSimulatedWhatsAppAttachment,
  simulationMediaReadPermission,
} from './whatsapp-events/media';

const uuid = z.uuid();
const email = z.string().trim().toLowerCase().pipe(z.email().max(320));
const opaqueToken = z.string().regex(/^[a-f0-9]{64}$/);
const password = z
  .string()
  .max(72)
  .refine((value) => Buffer.byteLength(value) >= 1 && Buffer.byteLength(value) <= 72);
const loginInput = z.object({ email, password }).strict();
const invitationInput = z.object({ email, role: z.enum(['member', 'admin', 'owner']) }).strict();
const membershipStatus = z.object({ status: z.enum(['active', 'suspended', 'revoked']) }).strict();
type Asset = { content: Buffer; digest: string };

interface AppOptions {
  prisma: PrismaClient;
  platform?: PrismaClient;
  jwtSecret: string;
  webOrigin: string;
  secureCookies: boolean;
  whatsappCredentialKey?: Buffer;
  simulatedWhatsAppIngress?: SimulatedWhatsAppIngress;
  receiveOnlyWhatsAppIngress?: ReceiveOnlyWhatsAppIngress;
  simulatedWhatsAppActions?: true;
  simulatedWhatsAppCampaigns?: true;
}

const route =
  (handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    void handler(req, res).catch(next);
  };

function loginThrottle(): RequestHandler {
  const buckets = new Map<string, { count: number; expires: number }>();
  return (req, _res, next) => {
    const now = Date.now();
    const key = req.ip ?? 'unknown';
    const previous = buckets.get(key);
    if (previous && previous.expires > now) {
      previous.count++;
      if (previous.count > 20) return next(new SaasError(429, 'too_many_attempts'));
    } else {
      if (buckets.size >= 10000) {
        for (const [ip, state] of buckets) if (state.expires <= now) buckets.delete(ip);
        if (buckets.size >= 10000) return next(new SaasError(429, 'too_many_attempts'));
      }
      buckets.set(key, { count: 1, expires: now + 60000 });
    }
    next();
  };
}

function respondAsset(response: Response, asset: Asset | undefined, publicly: boolean) {
  if (!asset) throw new SaasError(404, 'not_found');
  response.set('Cache-Control', publicly ? 'public, max-age=30' : 'no-store');
  response.set('ETag', '"' + asset.digest + '"');
  response.type('image/png').send(asset.content);
}

function page<T extends { id: string }>(items: T[]) {
  return { items: items.slice(0, 100), nextCursor: items.length > 100 ? items[99]?.id : undefined };
}

export function createSaasApp({
  prisma,
  platform,
  jwtSecret,
  webOrigin,
  secureCookies,
  whatsappCredentialKey,
  simulatedWhatsAppIngress,
  receiveOnlyWhatsAppIngress,
  simulatedWhatsAppActions,
  simulatedWhatsAppCampaigns,
}: AppOptions): Express {
  const identity = createIdentity(prisma, jwtSecret, secureCookies);
  const sealWhatsappCredential = createWhatsappCredentialSealer(whatsappCredentialKey);
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use((req, res, next) => {
    res.set('X-Request-Id', randomUUID());
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (origin && origin !== webOrigin) return next(new SaasError(403, 'origin_not_allowed'));
    next();
  });
  app.use(cors({ origin: webOrigin, credentials: true }));
  if (simulatedWhatsAppIngress) mountSimulatedWhatsAppIngress(app, simulatedWhatsAppIngress);
  if (receiveOnlyWhatsAppIngress) mountReceiveOnlyWhatsAppIngress(app, receiveOnlyWhatsAppIngress);
  if (simulatedWhatsAppCampaigns) {
    app.use('/api/saas/whatsapp/campaigns', express.json({ limit: '2mb' }));
  }
  app.use(express.json({ limit: '24kb' }));
  const api = express.Router();
  app.use('/api/saas', api);

  function scoped(
    permission: string | undefined,
    handler: (tx: Prisma.TransactionClient, ctx: TenantContext, req: Request) => Promise<unknown>,
    status = 200,
  ) {
    return route(async (req, res) => {
      const principal = await identity.authenticate(req);
      const data = await runInTenant(
        prisma,
        principal,
        req.get('x-tenant-id'),
        String(res.getHeader('X-Request-Id')),
        permission,
        (tx, context) => handler(tx, context, req),
      );
      if (status === 204) return res.sendStatus(204);
      return res.status(status).json(data);
    });
  }

  if (simulatedWhatsAppCampaigns) {
    api.get(
      '/whatsapp/campaigns/lines',
      scoped('campaigns.read', (tx, ctx) => campaigns.lines(tx, ctx.tenantId)),
    );
    api.get(
      '/whatsapp/templates',
      scoped('campaigns.read', (tx, ctx, req) =>
        campaigns.templates(tx, ctx.tenantId, uuid.parse(req.query.lineId)),
      ),
    );
    api.post(
      '/whatsapp/templates',
      scoped(
        'campaigns.manage',
        (tx, ctx, req) => campaigns.writeTemplate(tx, ctx.tenantId, templateInput.parse(req.body)),
        201,
      ),
    );
    api.put(
      '/whatsapp/templates/:id',
      scoped('campaigns.manage', (tx, ctx, req) =>
        campaigns.writeTemplate(
          tx,
          ctx.tenantId,
          templateInput.parse(req.body),
          uuid.parse(req.params.id),
        ),
      ),
    );
    api.get(
      '/whatsapp/campaigns',
      scoped('campaigns.read', async (tx, ctx, req) =>
        page(await campaigns.list(tx, ctx.tenantId, uuid.optional().parse(req.query.after))),
      ),
    );
    api.post(
      '/whatsapp/campaigns',
      scoped(
        'campaigns.manage',
        (tx, ctx, req) =>
          campaigns.save(
            tx,
            ctx,
            campaignInput.parse(req.body),
            uuid.parse(req.get('Idempotency-Key')),
          ),
        202,
      ),
    );
    api.get(
      '/whatsapp/campaigns/:id',
      scoped('campaigns.read', (tx, ctx, req) =>
        campaigns.detail(
          tx,
          ctx.tenantId,
          uuid.parse(req.params.id),
          uuid.optional().parse(req.query.after),
        ),
      ),
    );
    api.put(
      '/whatsapp/campaigns/:id',
      scoped('campaigns.manage', (tx, ctx, req) =>
        campaigns.save(
          tx,
          ctx,
          campaignInput.parse(req.body),
          ctx.requestId,
          uuid.parse(req.params.id),
        ),
      ),
    );
    api.put(
      '/whatsapp/campaigns/:id/media',
      express.raw({
        type: ['image/png', 'image/jpeg', 'video/mp4', 'application/pdf'],
        limit: '1mb',
      }),
      scoped(
        'campaigns.manage',
        (tx, ctx, req) => {
          const name = z.string().trim().min(1).max(255).parse(req.get('X-File-Name'));
          const mime = z
            .enum(['image/png', 'image/jpeg', 'video/mp4', 'application/pdf'])
            .parse(req.get('Content-Type'));
          if (!Buffer.isBuffer(req.body) || !req.body.length)
            throw new SaasError(400, 'invalid_attachment');
          return campaigns.writeMedia(tx, ctx.tenantId, uuid.parse(req.params.id), {
            name,
            mime,
            bytes: req.body,
          });
        },
        204,
      ),
    );
    api.delete(
      '/whatsapp/campaigns/:id/media',
      scoped(
        'campaigns.manage',
        (tx, ctx, req) => campaigns.writeMedia(tx, ctx.tenantId, uuid.parse(req.params.id)),
        204,
      ),
    );
    api.post(
      '/whatsapp/campaigns/:id/transition',
      scoped('campaigns.manage', (tx, ctx, req) =>
        campaigns.transition(
          tx,
          ctx.tenantId,
          uuid.parse(req.params.id),
          campaignAction.parse(req.body),
        ),
      ),
    );
  }

  api.get('/health', (_req, res) => res.json({ status: 'ok', profile: 'saas' }));
  api.post(
    '/auth/login',
    loginThrottle(),
    route(async (req, res) => {
      const body = loginInput.parse(req.body);
      res.json(await identity.login(body.email, body.password, res));
    }),
  );
  api.post(
    '/auth/refresh',
    route(async (req, res) => {
      res.json(await identity.refresh(req, res));
    }),
  );
  api.post(
    '/auth/logout',
    route(async (req, res) => {
      await identity.logout(req);
      res.sendStatus(204);
    }),
  );
  api.post(
    '/auth/logout/:sessionId',
    route(async (req, res) => {
      const sessionId = z.uuid().parse(req.params.sessionId);
      await identity.retryLogout(req, sessionId);
      res.sendStatus(204);
    }),
  );
  api.get(
    '/tenants',
    route(async (req, res) => {
      const { userId, sessionId } = await identity.authenticate(req);
      const tenants =
        await prisma.$queryRaw`SELECT * FROM saas.list_tenants(${userId}::uuid, ${sessionId}::uuid)`;
      res.json(tenants);
    }),
  );
  api.get(
    '/tenant',
    scoped(undefined, async (tx, ctx) => {
      const [company] = await tx.$queryRaw<{ id: string; slug: string; name: string }[]>`
      SELECT id, slug, legal_name AS name FROM saas.tenants WHERE id = ${ctx.tenantId}::uuid
    `;
      if (!company) throw new SaasError(403, 'tenant_access_denied');
      const permissions = await tx.$queryRaw<{ slug: string }[]>`
      SELECT saas.effective_permissions(${ctx.tenantId}::uuid) AS slug
    `;
      const modules = await tx.$queryRaw`SELECT * FROM saas.entitlements(${ctx.tenantId}::uuid)`;
      return { ...company, permissions: permissions.map(({ slug }) => slug), modules };
    }),
  );
  api.post(
    '/tenant/invitations',
    scoped(
      'members.invite',
      async (tx, ctx, req) => {
        const body = invitationInput.parse(req.body);
        const token = newToken();
        const [invitation] = await tx.$queryRaw<{ id: string }[]>`
      SELECT saas.invite_member(${ctx.tenantId}::uuid, ${body.email}, ${body.role}, ${hashToken(token)}) AS id
    `;
        return { id: invitation?.id, token };
      },
      201,
    ),
  );
  api.post(
    '/auth/invitations/accept',
    route(async (req, res) => {
      const { userId, sessionId } = await identity.authenticate(req);
      const { token } = z.object({ token: opaqueToken }).strict().parse(req.body);
      const [result] = await prisma.$queryRaw<{ tenantId: string }[]>`
      SELECT saas.accept_invitation(${userId}::uuid, ${sessionId}::uuid, ${hashToken(token)},
        ${String(res.getHeader('X-Request-Id'))}::uuid) AS "tenantId"
    `;
      res.json(result);
    }),
  );
  api.post('/auth/invitations/register', (_req, res) => {
    res.status(403).json({ error: 'invitation_registration_unavailable' });
  });
  api.get(
    '/tenant/members',
    scoped(
      'members.read',
      (tx, ctx) => tx.$queryRaw`SELECT * FROM saas.tenant_members(${ctx.tenantId}::uuid)`,
    ),
  );
  api.get(
    '/tenant/roles',
    scoped(
      'members.read',
      (tx, ctx) =>
        tx.$queryRaw`SELECT id, slug, name FROM saas.roles WHERE tenant_id = ${ctx.tenantId}::uuid ORDER BY slug`,
    ),
  );
  api.put(
    '/tenant/members/:membershipId/status',
    scoped(
      'members.manage',
      async (tx, ctx, req) => {
        const membership = uuid.parse(req.params.membershipId);
        const { status } = membershipStatus.parse(req.body);
        const [change] = await tx.$queryRaw<{ changed: boolean }[]>`
      SELECT saas.change_membership(${ctx.tenantId}::uuid, ${membership}::uuid, ${status}) AS changed
    `;
        if (!change?.changed) throw new SaasError(404, 'not_found');
      },
      204,
    ),
  );
  api.put(
    '/tenant/members/:membershipId/roles/:roleId',
    scoped(
      'members.manage',
      async (tx, ctx, req) => {
        const member = uuid.parse(req.params.membershipId);
        const roleId = uuid.parse(req.params.roleId);
        const { grant } = z.object({ grant: z.boolean() }).strict().parse(req.body);
        const [change] = await tx.$queryRaw<{ changed: boolean }[]>`
      SELECT saas.change_member_role(${ctx.tenantId}::uuid,${member}::uuid,${roleId}::uuid,${grant}) AS changed
    `;
        if (!change?.changed) throw new SaasError(404, 'not_found');
      },
      204,
    ),
  );
  api.get(
    '/tenant/settings',
    scoped('settings.read', async (tx, ctx) => {
      const [settings] = (await tx.$queryRaw`
      SELECT timezone,locale,version::text FROM saas.tenant_settings WHERE tenant_id = ${ctx.tenantId}::uuid
    `) as Record<string, unknown>[];
      if (!settings) throw new SaasError(404, 'not_found');
      return settings;
    }),
  );
  api.put(
    '/tenant/settings',
    scoped('settings.write', async (tx, ctx, req) => {
      const { version, timezone, locale } = z
        .object({
          version: versionInput,
          timezone: z.string().min(1).max(64),
          locale: z.string().min(2).max(16),
        })
        .strict()
        .parse(req.body);
      const [result] = await tx.$queryRaw<{ version: string }[]>`
      SELECT saas.update_settings(${ctx.tenantId}::uuid, ${version}::bigint,${timezone},${locale})::text AS version
    `;
      if (!result?.version) throw new SaasError(409, 'stale_settings');
      return result;
    }),
  );

  if (platform) {
    api.post(
      '/platform/tenants',
      route(async (req, res) => {
        const { userId } = await identity.authenticate(req);
        const { slug, name, ownerId, plan } = z
          .object({
            slug: companySlug,
            name: z.string().trim().min(1).max(255),
            ownerId: uuid,
            plan: z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/),
          })
          .strict()
          .parse(req.body);
        const [created] = await platform.$queryRaw<{ id: string }[]>`
        SELECT saas.provision_tenant(${userId}::uuid, ${slug}, ${name}, ${ownerId}::uuid,
          ${plan}, ${String(res.getHeader('X-Request-Id'))}::uuid) AS id
      `;
        res.status(201).json(created);
      }),
    );
  }

  api.get(
    '/public/branding/:slug',
    route(async (req, res) => {
      const slug = companySlug.safeParse(req.params.slug);
      if (!slug.success) throw new SaasError(404, 'not_found');
      const [result] = await prisma.$queryRaw<
        BrandingRow[]
      >`SELECT * FROM saas.public_branding(${slug.data})`;
      if (!result) throw new SaasError(404, 'not_found');
      const body = brandingDto(result);
      res
        .set('Cache-Control', 'public, max-age=30')
        .set('ETag', etag(JSON.stringify(body)))
        .json(body);
    }),
  );
  api.get(
    '/public/branding/:slug/assets/:kind',
    route(async (req, res) => {
      const slug = companySlug.safeParse(req.params.slug);
      const kind = assetKind.safeParse(req.params.kind);
      if (!slug.success || !kind.success) throw new SaasError(404, 'not_found');
      const [asset] = await prisma.$queryRaw<
        Asset[]
      >`SELECT * FROM saas.public_branding_asset(${slug.data}, ${kind.data})`;
      respondAsset(res, asset, true);
    }),
  );
  api.get(
    '/tenant/branding',
    scoped('branding.read', async (tx, ctx) => {
      const [result] = await tx.$queryRaw<
        BrandingRow[]
      >`SELECT * FROM saas.tenant_branding_view(${ctx.tenantId}::uuid)`;
      if (!result) throw new SaasError(404, 'not_found');
      return brandingDto(result);
    }),
  );
  api.put(
    '/tenant/branding',
    scoped('branding.write', async (tx, ctx, req) => {
      const v = brandingInput.parse(req.body);
      const [result] = await tx.$queryRaw<{ version: string }[]>`
      SELECT saas.update_branding(${ctx.tenantId}::uuid, ${v.version}::bigint, ${v.appName}, ${v.shortName},
        ${v.primaryColor}, ${v.secondaryColor}, ${v.accentColor}, ${v.fontFamily}, ${v.defaultTheme},
        nullif(${v.supportLabel ?? ''}, ''), nullif(${v.supportEmail ?? ''}, ''), nullif(${v.supportUrl ?? ''}, ''),
        ${v.hideNexoBrand}, ${v.supportPublic}, ${v.publicEnabled})::text AS version
    `;
      if (!result?.version) throw new SaasError(409, 'stale_branding');
      return result;
    }),
  );
  api.get(
    '/tenant/branding/assets/:kind',
    route(async (req, res) => {
      const principal = await identity.authenticate(req);
      const kind = assetKind.parse(req.params.kind);
      const asset = await runInTenant(
        prisma,
        principal,
        req.get('x-tenant-id'),
        String(res.getHeader('X-Request-Id')),
        'branding.read',
        async (tx, ctx) => {
          const [item] = await tx.$queryRaw<Asset[]>`
          SELECT * FROM saas.private_branding_asset(${ctx.tenantId}::uuid, ${kind})
        `;
          return item;
        },
      );
      respondAsset(res, asset, false);
    }),
  );
  api.put(
    '/tenant/branding/assets/:kind',
    express.raw({ type: 'image/png', limit: '512kb' }),
    route(async (req, res) => {
      const principal = await identity.authenticate(req);
      const kind = assetKind.parse(req.params.kind);
      const version = versionInput.parse(req.get('if-match')?.replace(/^"([0-9]+)"$/, '$1'));
      const requestId = String(res.getHeader('X-Request-Id'));
      await runInTenant(
        prisma,
        principal,
        req.get('x-tenant-id'),
        requestId,
        'branding.write',
        () => Promise.resolve(),
      );
      const image = await normalizePng(req.body, kind);
      const result = await runInTenant(
        prisma,
        principal,
        req.get('x-tenant-id'),
        requestId,
        'branding.write',
        async (tx, ctx) => {
          const [stored] = await tx.$queryRaw<{ version: string }[]>`
        SELECT saas.store_branding_asset(${ctx.tenantId}::uuid, ${version}::bigint, ${kind}, ${image})::text AS version
      `;
          if (!stored?.version) throw new SaasError(409, 'stale_branding');
          return stored;
        },
      );
      res.json(result);
    }),
  );

  api.get(
    '/contacts',
    scoped('contacts.read', (tx, ctx, req) =>
      crm.contacts(tx, ctx.tenantId, contactQuery.parse(req.query)),
    ),
  );
  api.get(
    '/contacts/:id',
    scoped('contacts.read', (tx, ctx, req) =>
      crm.contact(tx, ctx.tenantId, uuid.parse(req.params.id)),
    ),
  );
  api.post(
    '/contacts',
    scoped(
      'contacts.write',
      (tx, ctx, req) => crm.createContact(tx, ctx.tenantId, contactInput.parse(req.body)),
      201,
    ),
  );
  api.put(
    '/contacts/:id',
    scoped('contacts.write', (tx, ctx, req) =>
      crm.updateContact(tx, ctx.tenantId, uuid.parse(req.params.id), contactInput.parse(req.body)),
    ),
  );
  api.delete(
    '/contacts/:id',
    scoped(
      'contacts.write',
      (tx, ctx, req) => crm.deleteContact(tx, ctx.tenantId, uuid.parse(req.params.id)),
      204,
    ),
  );
  api.get(
    '/tags',
    scoped('tags.read', async (tx, ctx, req) =>
      page(await crm.tags(tx, ctx.tenantId, pageCursor.parse(req.query.cursor))),
    ),
  );
  api.post(
    '/tags',
    scoped(
      'tags.write',
      (tx, ctx, req) => crm.createTag(tx, ctx.tenantId, tagInput.parse(req.body)),
      201,
    ),
  );
  api.put(
    '/tags/:id',
    scoped('tags.write', (tx, ctx, req) =>
      crm.updateTag(tx, ctx.tenantId, uuid.parse(req.params.id), tagInput.parse(req.body)),
    ),
  );
  api.delete(
    '/tags/:id',
    scoped(
      'tags.write',
      (tx, ctx, req) => crm.deleteTag(tx, ctx.tenantId, uuid.parse(req.params.id)),
      204,
    ),
  );
  api.put(
    '/contacts/:id/tags/:tagId',
    scoped(
      'tags.write',
      (tx, ctx, req) =>
        crm.assign(
          tx,
          ctx.tenantId,
          ctx.membershipId,
          uuid.parse(req.params.id),
          uuid.parse(req.params.tagId),
        ),
      204,
    ),
  );
  api.delete(
    '/contacts/:id/tags/:tagId',
    scoped(
      'tags.write',
      (tx, ctx, req) =>
        crm.unassign(tx, ctx.tenantId, uuid.parse(req.params.id), uuid.parse(req.params.tagId)),
      204,
    ),
  );

  api.get(
    '/whatsapp',
    scoped('whatsapp.read', (tx, ctx) => whatsapp.configuration(tx, ctx.tenantId)),
  );
  api.post(
    '/whatsapp/integrations',
    scoped(
      'whatsapp.manage',
      (tx, ctx, req) => whatsapp.createIntegration(tx, ctx.tenantId, req.body),
      201,
    ),
  );
  api.patch(
    '/whatsapp/integrations/:id',
    scoped(
      'whatsapp.manage',
      (tx, ctx, req) =>
        whatsapp.updateIntegration(tx, ctx.tenantId, uuid.parse(req.params.id), req.body),
      204,
    ),
  );
  api.post(
    '/whatsapp/accounts',
    scoped(
      'whatsapp.manage',
      (tx, ctx, req) => whatsapp.createAccount(tx, ctx.tenantId, req.body),
      201,
    ),
  );
  api.post(
    '/whatsapp/lines',
    scoped(
      'whatsapp.manage',
      (tx, ctx, req) => whatsapp.createLine(tx, ctx.tenantId, req.body),
      201,
    ),
  );
  api.patch(
    '/whatsapp/lines/:id',
    scoped(
      'whatsapp.manage',
      (tx, ctx, req) => whatsapp.updateLine(tx, ctx.tenantId, uuid.parse(req.params.id), req.body),
      204,
    ),
  );
  api.put(
    '/whatsapp/integrations/:id/credentials',
    scoped(
      'whatsapp.credentials.rotate',
      (tx, ctx, req) =>
        whatsapp.rotateCredentials(
          tx,
          ctx.tenantId,
          uuid.parse(req.params.id),
          req.body,
          sealWhatsappCredential,
        ),
      204,
    ),
  );

  const historyLines = '/communications/lines';
  const conversations = historyLines + '/:lineId/conversations';
  const conversation = conversations + '/:conversationId';
  const lineScope = (ctx: TenantContext, req: Request) => ({
    tenantId: ctx.tenantId,
    membershipId: ctx.membershipId,
    lineId: uuid.parse(req.params.lineId),
  });
  const conversationScope = (ctx: TenantContext, req: Request) => ({
    ...lineScope(ctx, req),
    conversationId: uuid.parse(req.params.conversationId),
  });
  api.get(
    historyLines,
    scoped(historyPermission, async (tx, ctx) => {
      const data = await conversationHistory.lines(tx, ctx.tenantId);
      const mode = simulatedWhatsAppActions
        ? 'simulation'
        : receiveOnlyWhatsAppIngress
          ? 'receive-only'
          : undefined;
      if (!mode) return data;
      const enabled = await tx.$queryRaw<{ id: string }[]>`
        SELECT candidate.id FROM jsonb_array_elements_text(
          ${JSON.stringify(data.items.map(({ id }) => id))}::jsonb
        ) candidate(id)
        WHERE saas.simulated_whatsapp_line_realtime_enabled(${ctx.tenantId}::uuid, candidate.id::uuid)
      `;
      const realtime = new Set(enabled.map(({ id }) => id));
      return {
        ...data,
        mode,
        items: data.items.map((line) => ({
          ...line,
          realtime: realtime.has(line.id) || undefined,
        })),
      };
    }),
  );
  api.get(
    conversations,
    scoped(historyPermission, (tx, ctx, req) =>
      conversationHistory.list(tx, lineScope(ctx, req), conversationsQuery.parse(req.query)),
    ),
  );
  api.get(
    conversation,
    scoped(historyPermission, (tx, ctx, req) =>
      conversationHistory.detail(tx, conversationScope(ctx, req)),
    ),
  );
  api.get(
    conversation + '/messages',
    scoped(historyPermission, async (tx, ctx, req) => {
      const scope = conversationScope(ctx, req);
      const data = await conversationHistory.messages(tx, scope, historyPageQuery.parse(req.query));
      if (!simulatedWhatsAppActions) return data;
      const pairs = data.items.flatMap((message) =>
        message.attachments.map((attachment) => ({
          message_id: message.id,
          attachment_id: attachment.id,
        })),
      );
      const available = pairs.length
        ? await tx.$queryRaw<{ id: string }[]>`
            SELECT a.attachment_id AS id FROM
              jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) a(message_id uuid, attachment_id uuid)
            WHERE saas.simulated_whatsapp_attachment_available(${scope.tenantId}::uuid,
              ${scope.lineId}::uuid, ${scope.conversationId}::uuid, a.message_id, a.attachment_id)
          `
        : [];
      const outbound = data.items
        .filter(({ direction }) => direction === 'outbound')
        .map(({ id }) => id);
      const states = outbound.length
        ? await tx.$queryRaw<{ message_id: string; state: string }[]>`
            SELECT message_id, state FROM saas.simulated_whatsapp_page_dispatch(
              ${scope.tenantId}::uuid, ${scope.lineId}::uuid, ${scope.conversationId}::uuid,
              ARRAY(SELECT id::uuid FROM jsonb_array_elements_text(${JSON.stringify(outbound)}::jsonb) item(id))
            )
          `
        : [];
      const ids = new Set(available.map(({ id }) => id));
      const dispatch = new Map(states.map(({ message_id, state }) => [message_id, state]));
      return {
        ...data,
        items: data.items.map((message) => ({
          ...message,
          dispatchState: dispatch.get(message.id),
          attachments: message.attachments.map((item) => ({
            ...item,
            downloadAvailable: ids.has(item.id),
          })),
        })),
      };
    }),
  );
  api.get(
    conversation + '/attachments/:attachmentId',
    scoped(historyPermission, (tx, ctx, req) =>
      conversationHistory.attachment(
        tx,
        conversationScope(ctx, req),
        uuid.parse(req.params.attachmentId),
      ),
    ),
  );

  if (simulatedWhatsAppActions) {
    api.get(
      conversation + '/simulation/messages/:messageId/attachments/:attachmentId',
      route(async (req, res) => {
        const principal = await identity.authenticate(req);
        const asset = await runInTenant(
          prisma,
          principal,
          req.get('x-tenant-id'),
          randomUUID(),
          simulationMediaReadPermission,
          (tx, ctx) =>
            readSimulatedWhatsAppAttachment(
              tx,
              ctx,
              uuid.parse(req.params.lineId),
              uuid.parse(req.params.conversationId),
              uuid.parse(req.params.messageId),
              uuid.parse(req.params.attachmentId),
            ),
        );
        res
          .attachment(asset.fileName)
          .type(asset.mimeType)
          .set('X-Content-Type-Options', 'nosniff')
          .send(asset.bytes);
      }),
    );
    api.get(
      conversation + '/simulation',
      scoped(historyPermission, (tx, ctx, req) =>
        simulatedWhatsAppAttention.thread(tx, conversationScope(ctx, req)),
      ),
    );
    api.put(
      conversation + '/simulation/assignment',
      scoped('communications.simulation.assign', (tx, ctx, req) =>
        simulatedWhatsAppAttention.assign(tx, conversationScope(ctx, req), req.body),
      ),
    );
    api.post(
      conversation + '/simulation/messages',
      scoped(
        'communications.simulation.send',
        (tx, ctx, req) =>
          queueSimulatedWhatsAppText(
            tx,
            ctx,
            uuid.parse(req.params.lineId),
            uuid.parse(req.params.conversationId),
            req.get('idempotency-key'),
            req.body,
          ),
        202,
      ),
    );
  }

  // Marking a conversation as read is a read-adjacent operation that only depends
  // on the existing batches gate and history permission. It is available in both
  // the simulation and receive-only profiles and never enables send or dispatch.
  if (simulatedWhatsAppActions || receiveOnlyWhatsAppIngress) {
    api.post(
      conversation + '/simulation/read',
      scoped(
        historyPermission,
        (tx, ctx, req) => simulatedWhatsAppAttention.markRead(tx, conversationScope(ctx, req)),
        204,
      ),
    );
  }

  app.use((_req, res) => res.status(404).json({ error: 'not_found' }));
  app.use(handleSaasError);
  return app;
}
