import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';

import { createWhatsappCredentialOpener } from '../whatsapp-credentials';
import type { ReceiveOnlyWebhookSnapshot } from './receive-only-ingress';
import {
  assertReceiveOnlyWhatsAppDatabaseIdentity,
  createSimulatedWhatsAppWorkerQuery,
} from './worker-db';

interface DirectoryRow {
  tenant_id: string;
  integration_id: string;
  account_id: string;
  line_id: string;
  meta_app_id: string;
  meta_waba_id: string;
  phone_number_id: string;
  tenant_status: string;
  integration_status: string;
  line_status: string;
  app_secret: Buffer | null;
  verify_token: Buffer | null;
  inbound_senders: string[];
  ingress_suspended: boolean;
}

export interface ReceiveOnlyDirectoryLoader {
  load(callbackId: string): Promise<ReceiveOnlyWebhookSnapshot | undefined>;
}

/** Least-privilege SQL port: one callback, one tuple, two credential kinds, no business tables. */
export async function createReceiveOnlyWhatsAppDirectory(
  worker: PrismaClient,
  credentialKey: Buffer | undefined,
): Promise<ReceiveOnlyDirectoryLoader> {
  const open = createWhatsappCredentialOpener(credentialKey);
  if (!open) throw new Error('Receive-only WhatsApp credentials are not configured');
  await assertReceiveOnlyWhatsAppDatabaseIdentity(worker);

  return {
    async load(callbackId) {
      if (!z.uuid().safeParse(callbackId).success) return undefined;
      const query = createSimulatedWhatsAppWorkerQuery(worker);
      const [row] = await query<DirectoryRow[]>`
        SELECT * FROM saas.read_receive_only_whatsapp_directory(${callbackId}::uuid)
      `;
      if (!row) return undefined;
      const owner = {
        tenantId: row.tenant_id,
        integrationId: row.integration_id,
        metaAppId: row.meta_app_id,
      };
      const authority = {
        ...owner,
        callbackId,
        tenantStatus: row.tenant_status,
        integrationStatus: row.integration_status,
        appSecret: row.app_secret
          ? open(row.tenant_id, row.integration_id, 'app_secret', row.app_secret)
          : '',
      };
      const account = {
        ...owner,
        wabaId: row.account_id,
        metaWabaId: row.meta_waba_id,
        status: 'active',
      };
      const line = {
        ...account,
        lineId: row.line_id,
        phoneNumberId: row.phone_number_id,
        status: row.line_status,
      };
      return {
        directory: {
          findAuthorities: (id) => (id === callbackId ? [authority] : []),
          findWabas: (scope) =>
            scope.tenantId === owner.tenantId &&
            scope.integrationId === owner.integrationId &&
            scope.metaAppId === owner.metaAppId &&
            scope.metaWabaId === account.metaWabaId
              ? [account]
              : [],
          findLines: (scope) =>
            scope.tenantId === owner.tenantId &&
            scope.integrationId === owner.integrationId &&
            scope.metaAppId === owner.metaAppId &&
            scope.metaWabaId === account.metaWabaId &&
            scope.wabaId === account.wabaId &&
            scope.phoneNumberId === line.phoneNumberId
              ? [line]
              : [],
        },
        verifyToken: row.verify_token
          ? open(row.tenant_id, row.integration_id, 'verify_token', row.verify_token)
          : undefined,
        verificationEnabled:
          row.tenant_status === 'active' &&
          row.integration_status === 'active' &&
          row.line_status === 'active',
        receptionConfigured: row.app_secret !== null,
        inboundSenders: [...row.inbound_senders],
        ingressSuspended: row.ingress_suspended,
      };
    },
  };
}
