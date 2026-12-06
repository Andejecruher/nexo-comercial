import { TextDecoder } from 'node:util';

import { validateHmacSignature } from '../utils/hmac-validator';

interface WebhookOwner {
  readonly tenantId: string;
  readonly integrationId: string;
  readonly metaAppId: string;
}

export interface WebhookAuthority extends WebhookOwner {
  readonly callbackId: string;
  readonly tenantStatus: string;
  readonly integrationStatus: string;
  readonly appSecret: string;
}

export interface WebhookWaba extends WebhookOwner {
  readonly wabaId: string;
  readonly metaWabaId: string;
  readonly status: string;
}

export interface WebhookLine extends WebhookOwner {
  readonly wabaId: string;
  readonly lineId: string;
  readonly phoneNumberId: string;
  readonly status: string;
}

type WabaLookup = WebhookOwner & Pick<WebhookWaba, 'metaWabaId'>;
type LineLookup = WabaLookup & Pick<WebhookLine, 'wabaId' | 'phoneNumberId'>;

/** A read-only fixture port. A future adapter must preserve ambiguity and never broaden these scopes. */
export interface WebhookDirectory {
  findAuthorities(callbackId: string): readonly WebhookAuthority[];
  findWabas(scope: WabaLookup): readonly WebhookWaba[];
  findLines(scope: LineLookup): readonly WebhookLine[];
}

interface WebhookRequest {
  /** Supplied by the callback endpoint, never from the body or an arbitrary tenant header. */
  readonly callbackId: string;
  readonly rawBody: Buffer;
  readonly signature?: string;
}

interface ChangePosition {
  readonly entryIndex: number;
  readonly changeIndex: number;
  readonly metaWabaId: string;
}

type ChangeReference = ChangePosition &
  (
    | { readonly field: 'messages'; readonly phoneNumberId: string }
    | { readonly field: 'message_template_status_update'; readonly phoneNumberId?: never }
  );

/** A provider context, not a user principal or an authorized SaaS database session. */
export type WhatsAppTenantContext = WebhookOwner &
  ChangePosition & {
    readonly source: 'whatsapp_webhook';
    readonly wabaId: string;
    readonly integrationStatus: 'active';
    readonly operational: false;
  } & (
    | { readonly field: 'messages'; readonly lineId: string; readonly phoneNumberId: string }
    | {
        readonly field: 'message_template_status_update';
        readonly lineId?: never;
        readonly phoneNumberId?: never;
      }
  );

type WebhookRejection =
  | 'invalid_request'
  | 'unauthorized'
  | 'invalid_payload'
  | 'unresolved_context'
  | 'directory_unavailable';

export type WebhookResolution =
  | { readonly ok: true; readonly contexts: readonly WhatsAppTenantContext[] }
  | { readonly ok: false; readonly code: WebhookRejection };

const MAX_BODY_BYTES = 256 * 1024;
const MAX_ENTRIES = 32;
const MAX_CHANGES = 128;
const MAX_EVENT_RECORDS = 128;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function boundedString(input: unknown, maxLength: number): input is string {
  return typeof input === 'string' && input.length > 0 && input.length <= maxLength;
}

function isMetaId(input: unknown): input is string {
  return typeof input === 'string' && /^[1-9][0-9]{0,31}$/.test(input);
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

function boundedItems(input: unknown, max: number): input is readonly unknown[] {
  return Array.isArray(input) && input.length > 0 && input.length <= max;
}

function parseJson(rawBody: Buffer): unknown {
  try {
    return JSON.parse(decoder.decode(rawBody));
  } catch {
    return undefined;
  }
}

function eventCount(events: unknown): number | undefined {
  if (events === undefined) return 0;
  if (!boundedItems(events, MAX_EVENT_RECORDS) || !events.every(isRecord)) return undefined;
  return events.length;
}

function isTemplateUpdate(value: Record<string, unknown>): boolean {
  const id = value.message_template_id;
  return (
    value.metadata === undefined &&
    value.messages === undefined &&
    value.statuses === undefined &&
    (isMetaId(id) || (typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) &&
    boundedString(value.message_template_name, 512) &&
    boundedString(value.event, 64)
  );
}

function changeReferences(payload: unknown): ChangeReference[] | undefined {
  if (
    !isRecord(payload) ||
    payload.object !== 'whatsapp_business_account' ||
    !boundedItems(payload.entry, MAX_ENTRIES)
  )
    return undefined;

  const refs: ChangeReference[] = [];
  let records = 0;
  for (const [entryIndex, entry] of payload.entry.entries()) {
    if (
      !isRecord(entry) ||
      !isMetaId(entry.id) ||
      !boundedItems(entry.changes, MAX_CHANGES) ||
      refs.length + entry.changes.length > MAX_CHANGES
    )
      return undefined;

    for (const [changeIndex, change] of entry.changes.entries()) {
      if (!isRecord(change) || !isRecord(change.value)) return undefined;
      const { field, value } = change;
      const position = { entryIndex, changeIndex, metaWabaId: entry.id };

      if (field === 'messages') {
        const metadata = value.metadata;
        if (
          value.messaging_product !== 'whatsapp' ||
          !isRecord(metadata) ||
          !isMetaId(metadata.phone_number_id)
        )
          return undefined;
        const messages = eventCount(value.messages);
        const statuses = eventCount(value.statuses);
        if (messages === undefined || statuses === undefined || messages + statuses === 0)
          return undefined;
        records += messages + statuses;
        refs.push({ ...position, field, phoneNumberId: metadata.phone_number_id });
      } else if (field === 'message_template_status_update' && isTemplateUpdate(value)) {
        records += 1;
        refs.push({ ...position, field });
      } else {
        return undefined;
      }
      if (records > MAX_EVENT_RECORDS) return undefined;
    }
  }
  return refs;
}

function unique<T>(candidates: readonly T[]): T | undefined {
  return candidates.length === 1 ? candidates[0] : undefined;
}

function sameOwner(candidate: WebhookOwner, owner: WebhookOwner): boolean {
  return (
    candidate.tenantId === owner.tenantId &&
    candidate.integrationId === owner.integrationId &&
    candidate.metaAppId === owner.metaAppId
  );
}

function authenticate(
  directory: WebhookDirectory,
  callbackId: string,
  rawBody: Buffer,
  signature: string,
): WebhookOwner | undefined {
  const authority = unique(directory.findAuthorities(callbackId));
  if (
    !authority ||
    authority.callbackId !== callbackId ||
    authority.tenantStatus !== 'active' ||
    authority.integrationStatus !== 'active' ||
    !boundedString(authority.tenantId, 128) ||
    !boundedString(authority.integrationId, 128) ||
    !isMetaId(authority.metaAppId) ||
    !boundedString(authority.appSecret, 4096) ||
    !validateHmacSignature(rawBody, signature, authority.appSecret)
  )
    return undefined;

  const { tenantId, integrationId, metaAppId } = authority;
  return { tenantId, integrationId, metaAppId };
}

function resolveChanges(
  directory: WebhookDirectory,
  owner: WebhookOwner,
  refs: readonly ChangeReference[],
): WhatsAppTenantContext[] | undefined {
  const contexts: WhatsAppTenantContext[] = [];
  const wabas = new Map<string, string>();
  const knownWabaIds = new Set<string>();
  const lines = new Map<string, Pick<WebhookLine, 'wabaId' | 'lineId'>>();
  const knownLineIds = new Set<string>();

  for (const ref of refs) {
    const wabaLookup = { ...owner, metaWabaId: ref.metaWabaId };
    let wabaId = wabas.get(ref.metaWabaId);
    if (wabaId === undefined) {
      const waba = unique(directory.findWabas(wabaLookup));
      if (
        !waba ||
        !sameOwner(waba, owner) ||
        waba.metaWabaId !== ref.metaWabaId ||
        waba.status !== 'active' ||
        !boundedString(waba.wabaId, 128) ||
        knownWabaIds.has(waba.wabaId)
      )
        return undefined;
      wabaId = waba.wabaId;
      wabas.set(ref.metaWabaId, wabaId);
      knownWabaIds.add(wabaId);
    }

    const context = {
      ...owner,
      wabaId,
      source: 'whatsapp_webhook',
      integrationStatus: 'active',
      operational: false,
    } as const;
    if (ref.field === 'message_template_status_update') {
      contexts.push({ ...context, ...ref });
      continue;
    }

    let line = lines.get(ref.phoneNumberId);
    if (line === undefined) {
      const match = unique(
        directory.findLines({ ...wabaLookup, wabaId, phoneNumberId: ref.phoneNumberId }),
      );
      if (
        !match ||
        !sameOwner(match, owner) ||
        match.wabaId !== wabaId ||
        match.phoneNumberId !== ref.phoneNumberId ||
        match.status !== 'active' ||
        !boundedString(match.lineId, 128) ||
        knownLineIds.has(match.lineId)
      )
        return undefined;
      line = { wabaId, lineId: match.lineId };
      lines.set(ref.phoneNumberId, line);
      knownLineIds.add(match.lineId);
    }
    if (line.wabaId !== wabaId) return undefined;
    contexts.push({ ...context, ...ref, lineId: line.lineId });
  }

  return contexts;
}

/** Resolves a whole signed fixture delivery or rejects it without any partial result. Not mounted. */
export function resolveWhatsAppWebhook(
  directory: WebhookDirectory,
  request: WebhookRequest,
): WebhookResolution {
  const { callbackId, rawBody, signature } = request;
  if (
    !boundedString(callbackId, 128) ||
    /[^A-Za-z0-9_-]/.test(callbackId) ||
    !Buffer.isBuffer(rawBody) ||
    rawBody.length === 0 ||
    rawBody.length > MAX_BODY_BYTES
  ) {
    return { ok: false, code: 'invalid_request' };
  }
  if (
    typeof signature !== 'string' ||
    signature.length !== 71 ||
    !/^sha256=[0-9a-f]{64}$/.test(signature)
  ) {
    return { ok: false, code: 'unauthorized' };
  }

  try {
    const owner = authenticate(directory, callbackId, rawBody, signature);
    if (!owner) return { ok: false, code: 'unauthorized' };
    const refs = changeReferences(parseJson(rawBody));
    if (!refs) return { ok: false, code: 'invalid_payload' };
    const contexts = resolveChanges(directory, owner, refs);
    if (!contexts) return { ok: false, code: 'unresolved_context' };
    return { ok: true, contexts };
  } catch {
    return { ok: false, code: 'directory_unavailable' };
  }
}
