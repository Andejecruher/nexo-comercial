import { Prisma, type PrismaClient } from '@prisma/client';

import type { TenantContext } from '../context';
import { SaasError } from '../errors';
import { createSimulatedWhatsAppWorkerQuery } from './worker-db';

export const simulationMediaReadPermission = 'communications.simulation.media.read';

interface MediaScope {
  tenantId: string;
  integrationId: string;
  lineId: string;
  accountId: string;
  phoneNumberId: string;
  mediaId: string;
}

interface MediaFixture extends MediaScope {
  bytes: Buffer;
  mimeType: string;
}

function key(item: MediaScope) {
  return JSON.stringify([
    item.tenantId,
    item.integrationId,
    item.lineId,
    item.accountId,
    item.phoneNumberId,
    item.mediaId,
  ]);
}

/** Local fixture data only: this adapter has no URL, credentials, or transport. */
class SimulatedWhatsAppMediaSource {
  readonly #files = new Map<string, { bytes: Buffer; mimeType: string }>();

  constructor(fixtures: readonly MediaFixture[]) {
    for (const fixture of fixtures) {
      const id = key(fixture);
      if (this.#files.has(id)) throw new Error('Duplicate simulation media fixture');
      this.#files.set(id, { bytes: Buffer.from(fixture.bytes), mimeType: fixture.mimeType });
    }
  }

  read(scope: MediaScope): { bytes: Buffer; mimeType: string } | undefined {
    const file = this.#files.get(key(scope));
    return file && { bytes: Buffer.from(file.bytes), mimeType: file.mimeType };
  }
}

export type { MediaFixture, SimulatedWhatsAppMediaSource };

export function createSimulatedWhatsAppMediaSource(
  fixtures: readonly MediaFixture[] = [],
): SimulatedWhatsAppMediaSource {
  const source = new SimulatedWhatsAppMediaSource(fixtures);
  Object.freeze(source);
  return source;
}

interface MediaClaim {
  job_id: string;
  token: string;
  tenant_id: string;
  integration_id: string;
  line_id: string;
  account_id: string;
  phone_number_id: string;
  media_id: string;
}

type MediaTick = 'idle' | 'stale' | 'pending' | 'available' | 'failed' | 'blocked';

export function createSimulatedWhatsAppMediaRunner(
  worker: PrismaClient,
  source: SimulatedWhatsAppMediaSource,
): { tick(hint?: string): Promise<MediaTick> } {
  if (!(source instanceof SimulatedWhatsAppMediaSource))
    throw new Error('Only simulation media fixtures are available');
  const query = createSimulatedWhatsAppWorkerQuery(worker);
  async function tick(hint?: string): Promise<MediaTick> {
    const [claim] = await query<MediaClaim[]>`
      SELECT * FROM saas.claim_simulated_whatsapp_media(NULLIF(${hint ?? ''}, '')::uuid)
    `;
    if (!claim) return 'idle';
    const file = source.read({
      tenantId: claim.tenant_id,
      integrationId: claim.integration_id,
      lineId: claim.line_id,
      accountId: claim.account_id,
      phoneNumberId: claim.phone_number_id,
      mediaId: claim.media_id,
    });
    const content = file
      ? Prisma.sql`${file.mimeType}::text, ${file.bytes}::bytea`
      : Prisma.sql`NULL::text, NULL::bytea`;
    const [row] = await query<{ state: MediaTick }[]>`
      SELECT saas.finish_simulated_whatsapp_media(${claim.job_id}::uuid, ${claim.token}::uuid,
        ${content}) AS state
    `;
    return row?.state ?? 'stale';
  }
  return { tick };
}

export async function readSimulatedWhatsAppAttachment(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  lineId: string,
  conversationId: string,
  messageId: string,
  attachmentId: string,
): Promise<{ bytes: Buffer; mimeType: string; fileName: string }> {
  const [row] = await tx.$queryRaw<{ content: Uint8Array; mime_type: string; file_name: string }[]>`
    SELECT * FROM saas.read_simulated_whatsapp_attachment(
      ${context.tenantId}::uuid, ${lineId}::uuid, ${conversationId}::uuid,
      ${messageId}::uuid, ${attachmentId}::uuid)
  `;
  if (!row) throw new SaasError(404, 'not_found');
  return { bytes: Buffer.from(row.content), mimeType: row.mime_type, fileName: row.file_name };
}
