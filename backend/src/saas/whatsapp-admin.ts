import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import { SaasError } from './errors';
import { whatsappCredentialKinds, type WhatsappCredentialSealer } from './whatsapp-credentials';

const identifier = z.string().regex(/^[1-9][0-9]{0,31}$/);
const name = z.string().trim().min(1).max(120);
const displayPhone = z
  .string()
  .trim()
  .max(32)
  .regex(/^(?:[+0-9 ().-]*[0-9][+0-9 ().-]*|)$/);
const secret = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => Buffer.byteLength(value) <= 4096);
const nonempty = (fields: Record<string, unknown>) =>
  Object.values(fields).some((value) => value !== undefined);

const createIntegrationInput = z.object({ metaAppId: identifier, name }).strict();
const updateIntegrationInput = z
  .object({ name: name.optional(), enabled: z.boolean().optional() })
  .strict()
  .refine(nonempty);
const createAccountInput = z.object({ integrationId: z.uuid(), wabaId: identifier }).strict();
const createLineInput = z
  .object({
    accountId: z.uuid(),
    phoneNumberId: identifier,
    name,
    displayPhone: displayPhone.optional(),
  })
  .strict();
const updateLineInput = z
  .object({
    name: name.optional(),
    displayPhone: displayPhone.optional(),
    enabled: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  })
  .strict()
  .refine(nonempty);
const credentialsInput = z
  .object({
    appSecret: secret.optional(),
    accessToken: secret.optional(),
    verifyToken: secret.optional(),
  })
  .strict()
  .refine(nonempty);

function required<T>(result: T | undefined): T {
  if (!result) throw new Error('Expected WhatsApp database result');
  return result;
}

export const whatsapp = {
  async configuration(tx: Prisma.TransactionClient, tenant: string): Promise<Prisma.JsonObject> {
    const [row] = await tx.$queryRaw<{ configuration: Prisma.JsonObject }[]>`
      SELECT saas.whatsapp_configuration(${tenant}::uuid) AS configuration
    `;
    return required(row).configuration;
  },
  async createIntegration(
    tx: Prisma.TransactionClient,
    tenant: string,
    input: unknown,
  ): Promise<{ id: string }> {
    const { metaAppId, name } = createIntegrationInput.parse(input);
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT saas.create_whatsapp_integration(${tenant}::uuid, ${metaAppId}, ${name}) AS id
    `;
    return required(row);
  },
  async updateIntegration(
    tx: Prisma.TransactionClient,
    tenant: string,
    id: string,
    input: unknown,
  ): Promise<void> {
    const { name, enabled } = updateIntegrationInput.parse(input);
    await tx.$queryRaw`
      SELECT saas.update_whatsapp_integration(
        ${tenant}::uuid, ${id}::uuid, nullif(${name ?? ''}, ''),
        CASE WHEN ${enabled !== undefined} THEN ${enabled ?? false} END
      )::text
    `;
  },
  async createAccount(
    tx: Prisma.TransactionClient,
    tenant: string,
    input: unknown,
  ): Promise<{ id: string }> {
    const { integrationId, wabaId } = createAccountInput.parse(input);
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT saas.create_whatsapp_account(${tenant}::uuid, ${integrationId}::uuid, ${wabaId}) AS id
    `;
    return required(row);
  },
  async createLine(
    tx: Prisma.TransactionClient,
    tenant: string,
    input: unknown,
  ): Promise<{ id: string }> {
    const { accountId, phoneNumberId, name, displayPhone } = createLineInput.parse(input);
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT saas.create_whatsapp_line(
        ${tenant}::uuid, ${accountId}::uuid, ${phoneNumberId}, ${name}, nullif(${displayPhone ?? ''}, '')
      ) AS id
    `;
    return required(row);
  },
  async updateLine(
    tx: Prisma.TransactionClient,
    tenant: string,
    lineId: string,
    input: unknown,
  ): Promise<void> {
    const { name, displayPhone, enabled, isDefault } = updateLineInput.parse(input);
    await tx.$queryRaw`
      SELECT saas.update_whatsapp_line(
        ${tenant}::uuid, ${lineId}::uuid, nullif(${name ?? ''}, ''),
        ${displayPhone !== undefined}, nullif(${displayPhone ?? ''}, ''),
        CASE WHEN ${enabled !== undefined} THEN ${enabled ?? false} END,
        CASE WHEN ${isDefault !== undefined} THEN ${isDefault ?? false} END
      )::text
    `;
  },
  async rotateCredentials(
    tx: Prisma.TransactionClient,
    tenant: string,
    integrationId: string,
    input: unknown,
    seal: WhatsappCredentialSealer | undefined,
  ): Promise<void> {
    const credentials = credentialsInput.parse(input);
    if (!seal) throw new SaasError(503, 'whatsapp_credentials_unavailable');
    const encrypted = (field: keyof typeof whatsappCredentialKinds) => {
      const value = credentials[field];
      return value === undefined
        ? Buffer.alloc(0)
        : seal(tenant, integrationId, whatsappCredentialKinds[field], value);
    };
    await tx.$queryRaw`
      SELECT saas.rotate_whatsapp_credentials(
        ${tenant}::uuid, ${integrationId}::uuid,
        nullif(${encrypted('appSecret')}::bytea, ''::bytea),
        nullif(${encrypted('accessToken')}::bytea, ''::bytea),
        nullif(${encrypted('verifyToken')}::bytea, ''::bytea)
      )::text
    `;
  },
};
