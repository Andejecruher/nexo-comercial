import { ConversationChannel, Prisma } from '@prisma/client';
import 'dotenv/config';
import { INTERNAL_TOOL_CATALOG } from '../../../src/ai/registry/internal-tool.catalog';
import {
  applyDefaultCommercialAiTemplate,
  type CommercialTemplatePrisma,
} from '../../../src/ai/templates/default-commercial-ai.template';
import { runAsSystem, runWithTenant } from '../../../src/database/tenant-context';
import { encrypt } from '../../../src/utils/crypto';
import type { SeedTenant } from '../core/tenant.seed';
import type { SeedPrisma } from '../shared/utils';

// Retirar únicamente registros históricos de seeds previos, conservando
// historial y FKs. No es identidad de aprovisionamiento: solo limpieza.
const RETIRED_TOOL_IDS = [
  '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f11',
  '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f18',
  '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f1c',
  '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f27',
] as const;

// Defaults de desarrollo local únicamente; el seed jamás corre en producción.
const DEV_WHATSAPP_PHONE = '+1 555-193-9427';
const DEV_WHATSAPP_DISPLAY_NAME = 'Linea AI Smoke (dev)';

async function runSeedStep<T>(label: string, action: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await action();
    console.log(`✓ ${label} (${Date.now() - startedAt}ms)`);
    return result;
  } catch (error) {
    console.error(`✗ ${label} failed after ${Date.now() - startedAt}ms`);
    throw error;
  }
}

export async function seedAiModule(prisma: SeedPrisma, tenant: SeedTenant): Promise<void> {
  await runWithTenant(tenant.id, () => seedAiModuleInTenant(prisma, tenant));
}

async function seedAiModuleInTenant(prisma: SeedPrisma, tenant: SeedTenant): Promise<void> {
  const tenantId = tenant.id;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run seed in production environment.');
  }

  // Catálogo global de tools: sin tenant propietario. Nunca borrar historial.
  // Auto-limpieza: toda tool interna fuera del catálogo vigente se desactiva
  // (sin borrar historial) y sus vínculos de tópico se desactivan abajo.
  // Identidad por (tenantId=null, internalKey): ningún UUID fijo global.
  let obsoleteToolIds: string[] = [...RETIRED_TOOL_IDS];
  await runAsSystem(async () => {
    const obsoleteTools = await prisma.aiTool.findMany({
      where: {
        kind: 'internal',
        internalKey: { notIn: Object.keys(INTERNAL_TOOL_CATALOG) },
      },
      select: { id: true },
    });
    obsoleteToolIds = [
      ...new Set([...RETIRED_TOOL_IDS, ...obsoleteTools.map((tool) => tool.id)]),
    ];
    await prisma.aiTool.updateMany({
      where: { id: { in: obsoleteToolIds } },
      data: { isActive: false },
    });
    for (const [key, contract] of Object.entries(INTERNAL_TOOL_CATALOG)) {
      const body = {
        name: key,
        description: contract.description,
        type: 'internal' as const,
        kind: 'internal' as const,
        executionType: 'function' as const,
        internalKey: key,
        timeoutMs: 8000,
        allowlistDomains: [],
        inputSchema: contract.inputSchema as Prisma.InputJsonValue,
        outputSchema: { type: 'object' },
        config: { type: 'internal', internalKey: key },
        isActive: true,
        tenantId: null,
      };
      const existing = await prisma.aiTool.findFirst({
        where: { tenantId: null, internalKey: key },
        select: { id: true },
      });
      if (existing) {
        await prisma.aiTool.update({ where: { id: existing.id }, data: body });
      } else {
        await prisma.aiTool.create({ data: body });
      }
    }
  }, 'seed:ai-tools-global');

  // Desactivar vínculos a tools obsoletas en todos los tópicos del tenant.
  await prisma.aiTopicTool.updateMany({
    where: { tenantId, toolId: { in: obsoleteToolIds } },
    data: { isActive: false },
  });

  // Agente + tópicos + prompts desde la plantilla comercial genérica.
  // El contenido demo (conocimiento/catálogo neutro) solo va en seed de dev.
  const applied = await runSeedStep('AI agent & topics (commercial template): synchronized', async () =>
    applyDefaultCommercialAiTemplate(prisma as unknown as CommercialTemplatePrisma, tenantId, {
      businessName: process.env.SEED_BUSINESS_NAME?.trim() || undefined,
      includeDemoContent: true,
    }),
  );

  await runSeedStep('AI communication line: 1 synchronized', async () => {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Refusing to seed a dev communication line in production.');
    }
    const activeDepartments = await prisma.department.findMany({
      where: { tenantId, isActive: true },
      select: { id: true },
    });
    const departmentIds = activeDepartments.map((department) => department.id);
    const channel = ConversationChannel.whatsapp;
    const externalIdentifier = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? '';
    const phoneNumber = process.env.SEED_WHATSAPP_PHONE?.trim() || DEV_WHATSAPP_PHONE;
    const displayName =
      process.env.SEED_WHATSAPP_DISPLAY_NAME?.trim() || DEV_WHATSAPP_DISPLAY_NAME;
    const lineData = {
      channel,
      externalIdentifier,
      phoneNumber,
      provider: 'meta-whatsapp',
      displayName,
      isActive: true,
      isDefault: true,
      aiEnabled: true,
      agentId: applied.agentId,
      aiAgentId: applied.agentId,
      whatsappAppSecret: process.env.WHATSAPP_APP_SECRET
        ? encrypt(process.env.WHATSAPP_APP_SECRET)
        : null,
      whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN
        ? encrypt(process.env.WHATSAPP_ACCESS_TOKEN)
        : null,
      whatsappBusinessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID ?? null,
      whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? null,
      whatsappAppId: process.env.WHATSAPP_APP_ID ?? null,
      metadata: { seededBy: 'ai-module.seed.ts', purpose: 'smoke-test', departmentIds },
    } satisfies Prisma.CommunicationLineUncheckedUpdateInput;
    // Resolver primero la clave natural global; si no hay identificador
    // externo, buscar por (tenant, canal, teléfono) sin mover líneas ajenas.
    const line = externalIdentifier
      ? await prisma.communicationLine.findUnique({
          where: { channel_externalIdentifier: { channel, externalIdentifier } },
          select: { id: true },
        })
      : await prisma.communicationLine.findFirst({
          where: { tenantId, channel, phoneNumber },
          select: { id: true },
        });
    if (line) {
      await prisma.communicationLine.update({ where: { id: line.id }, data: lineData });
      return;
    }
    await prisma.communicationLine.create({ data: { tenantId, ...lineData } });
  });
  console.log('✅ AI module seed completed');
}
