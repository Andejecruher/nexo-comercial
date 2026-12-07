import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { TenantContext } from './context';
import { phoneSchema } from './crm';
import { SaasError } from './errors';

const uuid = z.uuid();
const maxRecipients = 2000;
const params = z.record(
  z.string().regex(/^[a-zA-Z0-9_]{1,40}$/),
  z.string().trim().min(1).max(200),
);
const mappings = z.record(
  z.string().regex(/^[a-zA-Z0-9_]{1,40}$/),
  z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('static'), value: z.string().trim().min(1).max(200) }).strict(),
    z.object({ mode: z.literal('dynamic'), field: z.string().trim().min(1).max(100) }).strict(),
  ]),
);
const dataRow = z.record(z.string().min(1).max(100), z.string().max(1024));

export const campaignInput = z
  .object({
    name: z.string().trim().min(1).max(160),
    purpose: z.string().trim().min(1).max(1000),
    lineId: uuid,
    templateId: uuid,
    consentConfirmed: z.literal(true),
    mappings: mappings.default({}),
    audience: z.discriminatedUnion('source', [
      z
        .object({ source: z.literal('contacts'), ids: z.array(uuid).min(1).max(maxRecipients) })
        .strict(),
      z.object({ source: z.literal('tags'), ids: z.array(uuid).min(1).max(30) }).strict(),
      z
        .object({
          source: z.literal('csv'),
          phoneColumn: z.string().min(1).max(100),
          rows: z.array(dataRow).min(1).max(maxRecipients),
        })
        .strict(),
    ]),
  })
  .strict();

export const templateInput = z
  .object({
    lineId: uuid,
    name: z.string().trim().min(1).max(120),
    language: z.string().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/),
    body: z.string().trim().min(1).max(1024),
    status: z.enum(['draft', 'approved', 'disabled']),
  })
  .strict()
  .refine(({ body }) => !/[{}]/.test(body.replace(/\{\{[a-zA-Z0-9_]{1,40}\}\}/g, '')));

export const campaignAction = z
  .object({
    action: z.enum(['schedule', 'pause', 'resume', 'cancel']),
    scheduledAt: z.iso.datetime().optional(),
  })
  .strict()
  .refine(
    ({ action, scheduledAt }) => !scheduledAt || action === 'schedule' || action === 'resume',
  );

type CampaignInput = z.infer<typeof campaignInput>;
type CampaignSummary = {
  id: string;
  name: string;
  purpose: string;
  state: string;
  lineId: string;
  templateId: string;
  scheduledAt?: Date;
};
type Recipient = { id: string; phone: string; name: string; email?: string };
type Result = { id: string; phone: string; status: string; receipt?: string };
type CampaignLine = { id: string; name: string };
type Template = {
  id: string;
  name: string;
  language: string;
  body: string;
  status: string;
  version: number;
};
type Metrics = { status: string; total: number };
type Media = { name: string; mime: string; bytes: number };
type Detail = CampaignSummary & {
  metrics: Metrics[];
  media?: Media;
  items: Result[];
  nextCursor?: string;
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

export function renderTemplate(template: string, values: Record<string, string>): string {
  const supplied = params.parse(values);
  const placeholders = new Set(
    Array.from(template.matchAll(/\{\{([a-zA-Z0-9_]{1,40})\}\}/g), ([, key]) => key),
  );
  if (
    placeholders.size !== Object.keys(supplied).length ||
    [...placeholders].some((key) => !Object.prototype.hasOwnProperty.call(supplied, key))
  ) {
    throw new SaasError(400, 'invalid_template_parameters');
  }
  const rendered = template.replace(
    /\{\{([a-zA-Z0-9_]{1,40})\}\}/g,
    (_value, key: string) => supplied[key],
  );
  if (rendered.length > 4096) throw new SaasError(400, 'invalid_template_parameters');
  return rendered;
}

async function resolveAudience(
  tx: Prisma.TransactionClient,
  tenant: string,
  audience: CampaignInput['audience'],
) {
  const selected = new Map<string, Record<string, string>>();
  let recipients: Recipient[];
  if (audience.source === 'contacts') {
    const ids = [...new Set(audience.ids)];
    recipients = await tx.$queryRaw<Recipient[]>`
      SELECT id, phone, name, email FROM saas.citizens
      WHERE tenant_id = ${tenant}::uuid AND id = ANY(${ids}::uuid[])
    `;
    if (recipients.length !== ids.length) throw new SaasError(404, 'audience_not_found');
  } else if (audience.source === 'tags') {
    const ids = [...new Set(audience.ids)];
    const tags = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM saas.tags WHERE tenant_id = ${tenant}::uuid AND id = ANY(${ids}::uuid[])
    `;
    if (tags.length !== ids.length) throw new SaasError(404, 'audience_not_found');
    recipients = await tx.$queryRaw<Recipient[]>`
      SELECT c.id, c.phone, c.name, c.email FROM saas.citizens c
      WHERE c.tenant_id = ${tenant}::uuid AND EXISTS (
        SELECT FROM saas.citizen_tags t WHERE (t.tenant_id, t.citizen_id) = (c.tenant_id, c.id)
          AND t.tag_id = ANY(${ids}::uuid[])
      ) ORDER BY c.id LIMIT ${maxRecipients + 1}
    `;
  } else {
    for (const row of audience.rows) {
      if (!Object.prototype.hasOwnProperty.call(row, audience.phoneColumn))
        throw new SaasError(400, 'invalid_audience');
      const phone = phoneSchema.parse(row[audience.phoneColumn]);
      const prior = selected.get(phone);
      if (prior && JSON.stringify(canonical(prior)) !== JSON.stringify(canonical(row))) {
        throw new SaasError(409, 'duplicate_recipient_conflict');
      }
      selected.set(phone, row);
    }
    recipients = await tx.$queryRaw<Recipient[]>`
      SELECT id, phone, name, email FROM saas.citizens
      WHERE tenant_id = ${tenant}::uuid AND phone = ANY(${[...selected.keys()]}::varchar[])
    `;
    if (recipients.length !== selected.size) throw new SaasError(404, 'audience_not_found');
  }
  if (!recipients.length || recipients.length > maxRecipients)
    throw new SaasError(400, 'invalid_audience');
  return recipients.map(({ id, phone, name, email }) => ({
    id,
    phone,
    fields: selected.get(phone) ?? { name, phone, email: email ?? '' },
  }));
}

export const campaigns = {
  async lines(tx: Prisma.TransactionClient, tenant: string): Promise<CampaignLine[]> {
    return tx.$queryRaw<CampaignLine[]>`
      SELECT id, name FROM saas.history_lines(${tenant}::uuid)
    `;
  },
  async templates(tx: Prisma.TransactionClient, tenant: string, line: string): Promise<Template[]> {
    return tx.$queryRaw<Template[]>`
      SELECT t.id, t.name, t.language, t.body, t.status, t.version
      FROM saas.whatsapp_templates t JOIN saas.whatsapp_lines l
        ON (l.tenant_id, l.account_id) = (t.tenant_id, t.account_id)
      WHERE (l.tenant_id, l.id) = (${tenant}::uuid, ${line}::uuid)
        AND saas.can_read_conversation_line(l.tenant_id, l.id)
      ORDER BY t.name, t.language, t.id
    `;
  },
  async writeTemplate(
    tx: Prisma.TransactionClient,
    tenant: string,
    input: z.infer<typeof templateInput>,
    id?: string,
  ): Promise<{ id: string }> {
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT saas.write_simulated_whatsapp_template(${tenant}::uuid, ${input.lineId}::uuid,
        NULLIF(${id ?? ''}, '')::uuid, ${input.name}, ${input.language}, ${input.body}, ${input.status}) AS id
    `;
    return row;
  },
  async list(
    tx: Prisma.TransactionClient,
    tenant: string,
    after?: string,
  ): Promise<CampaignSummary[]> {
    return tx.$queryRaw<CampaignSummary[]>`
      SELECT c.id, c.name, c.purpose, c.state, c.line_id AS "lineId", c.template_id AS "templateId",
        c.scheduled_at AS "scheduledAt"
      FROM saas.whatsapp_campaigns c WHERE c.tenant_id = ${tenant}::uuid
        AND (${after ?? ''} = '' OR (c.created_at, c.id) < (
          SELECT p.created_at, p.id FROM saas.whatsapp_campaigns p
          WHERE (p.tenant_id, p.id) = (${tenant}::uuid, NULLIF(${after ?? ''}, '')::uuid)
        ))
      ORDER BY c.created_at DESC, c.id DESC LIMIT 101
    `;
  },
  async detail(
    tx: Prisma.TransactionClient,
    tenant: string,
    id: string,
    after?: string,
  ): Promise<Detail> {
    const [campaign] = await tx.$queryRaw<CampaignSummary[]>`
      SELECT id, name, purpose, line_id AS "lineId", template_id AS "templateId",
        state, scheduled_at AS "scheduledAt"
      FROM saas.whatsapp_campaigns WHERE (tenant_id, id) = (${tenant}::uuid, ${id}::uuid)
    `;
    if (!campaign) throw new SaasError(404, 'not_found');
    const recipients = await tx.$queryRaw<Result[]>`
      SELECT * FROM saas.simulated_campaign_results(${tenant}::uuid, ${id}::uuid, NULLIF(${after ?? ''}, '')::uuid)
    `;
    const metrics = await tx.$queryRaw<Metrics[]>`
      SELECT * FROM saas.campaign_page_summary(${tenant}::uuid, ${id}::uuid) ORDER BY status
    `;
    const [media] = await tx.$queryRaw<Media[]>`
      SELECT file_name AS name, mime_type AS mime, bytes
      FROM saas.simulated_campaign_media_info(${tenant}::uuid, ${id}::uuid)
    `;
    return {
      ...campaign,
      metrics,
      media,
      items: recipients.slice(0, 100),
      nextCursor: recipients[100] ? recipients[99]?.id : undefined,
    };
  },
  async save(
    tx: Prisma.TransactionClient,
    ctx: TenantContext,
    input: CampaignInput,
    key: string,
    id?: string,
  ): Promise<{ id: string }> {
    const [template] = await tx.$queryRaw<{ body: string; version: number }[]>`
      SELECT t.body, t.version FROM saas.whatsapp_templates t JOIN saas.whatsapp_lines l
        ON (l.tenant_id, l.account_id) = (t.tenant_id, t.account_id)
      WHERE (l.tenant_id, l.id, t.id) = (${ctx.tenantId}::uuid, ${input.lineId}::uuid, ${input.templateId}::uuid)
        AND t.status = 'approved' AND saas.can_read_conversation_line(l.tenant_id, l.id)
    `;
    if (!template) throw new SaasError(404, 'template_not_found');
    const requestHash = createHash('sha256')
      .update(JSON.stringify(canonical(input)))
      .digest('hex');
    const recipients = (await resolveAudience(tx, ctx.tenantId, input.audience)).map(
      ({ id, phone, fields }) => ({
        id,
        phone,
        body: renderTemplate(
          template.body,
          Object.fromEntries(
            Object.entries(input.mappings).map(([name, rule]) => [
              name,
              rule.mode === 'static'
                ? rule.value
                : Object.prototype.hasOwnProperty.call(fields, rule.field)
                  ? fields[rule.field]
                  : '',
            ]),
          ),
        ),
      }),
    );
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT saas.write_simulated_whatsapp_campaign(
        ${ctx.tenantId}::uuid, NULLIF(${id ?? ''}, '')::uuid, ${input.lineId}::uuid, ${input.templateId}::uuid,
        ${template.version}::int, ${key}::uuid, ${requestHash}, ${input.name}, ${input.purpose}, ${JSON.stringify(recipients)}::jsonb
      ) AS id
    `;
    return row;
  },
  async writeMedia(
    tx: Prisma.TransactionClient,
    tenant: string,
    id: string,
    file?: {
      name: string;
      mime: string;
      bytes: Buffer;
    },
  ): Promise<void> {
    await tx.$queryRaw`
      SELECT saas.write_simulated_whatsapp_campaign_media(
        ${tenant}::uuid, ${id}::uuid, ${file?.name ?? ''}, ${file?.mime ?? ''},
        NULLIF(${file?.bytes ?? Buffer.alloc(0)}::bytea, ''::bytea)
      ) IS NULL
    `;
  },
  async transition(
    tx: Prisma.TransactionClient,
    tenant: string,
    id: string,
    input: z.infer<typeof campaignAction>,
  ): Promise<{ state: string }> {
    const [row] = await tx.$queryRaw<{ state: string }[]>`
      SELECT saas.transition_simulated_whatsapp_campaign(${tenant}::uuid, ${id}::uuid,
        ${input.action}, NULLIF(${input.scheduledAt ?? ''}, '')::timestamptz) AS state
    `;
    return row;
  },
};
