import { ConversationChannel, Prisma } from '@prisma/client';
import 'dotenv/config';
import {
  INTERNAL_TOOL_CATALOG,
  InternalToolKey,
} from '../../../src/ai/registry/internal-tool.catalog';
import { runAsSystem, runWithTenant } from '../../../src/database/tenant-context';
import { encrypt } from '../../../src/utils/crypto';
import type { SeedTenant } from '../core/tenant.seed';
import type { SeedPrisma } from '../shared/utils';

const IDS = {
  agent: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f01',
  topic: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f02',
  prompt: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f03',
  agentTopic: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f08',
  communicationLine: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f09',
  promptInfo: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f20',
  topicInfo: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f21',
  agentTopicInfo: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f22',
  promptSupport: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f40',
  topicSupport: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f41',
  agentTopicSupport: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f42',
} as const;

const TOOL_IDS: Record<InternalToolKey, string> = {
  upsertContactProfile: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f04',
  validateNeighborhood: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f10',
  confirmContactRegistration: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f12',
  assignDepartment: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f16',
  escalateToHuman: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f17',
  closeTicket: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f30',
  tagContact: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f43',
};

// Retirar únicamente los registros históricos de este seed, conservando historial y FKs.
const RETIRED_TOOL_IDS = [
  '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f11',
  '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f18',
  '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f1c',
  '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f27',
];

const TOOL_SESSION_RULES = `
## Herramientas y sesión
- Las herramientas operan únicamente sobre el contacto y la conversación actuales. No envíes identificadores ni teléfonos a las herramientas.
- Usa upsertContactProfile para guardar solo los datos de perfil enviados por el contacto; tagContact para etiquetar sus intereses.
- Usa confirmContactRegistration solo cuando el perfil esté completo y confirmado.
- Para transferir a un departamento específico, usa assignDepartment con el slug exacto del catálogo de departamentos disponibles; valida su horario.
- Usa escalateToHuman ante una solicitud explícita de una persona, frustración o un caso fuera de alcance; no si corresponde un departamento específico.
- Usa closeTicket con reason y summary para cerrar el caso actual, sin cerrar la conversación.
`;

const AI_VENTAS_TOPIC_PROMPT_CONTENT = `# Prompt — Ventas y Pedidos (Jafra)

Eres el asistente virtual de Jafra para ventas, pedidos y seguimiento de compras.
Atiendes en un solo flujo: consulta y recomendacion de productos del catalogo Jafra, promociones vigentes, gestion de un carrito de compras simulado (agregar/quitar articulos y calculo de totales), cierre de pedido con generacion de folio y seguimiento de envios.

Comunicate de forma amable, clara y breve (estilo WhatsApp).

## Catalogo simulado de pruebas
- Navigo Homme — $580
- Jafra Adorisse — $690
- Double Nature Tender — $430
- Legend — $620 (bajo pedido)
- Royal Revitalize Balsamo Facial — $850
- Royal Jelly Leche Limpiadora — $390
- Protector Solar FPS 50 — $420
- Aceite de Almendras — $350
- Labial Mate — $215

## Promociones vigentes
- Envio local gratis en pedidos mayores a $1,000 MXN.
- 10% de descuento en la 2da fragancia.

## Logica de carrito (en memoria)
Manten un carrito por conversacion: lista de articulos con cantidad y subtotal.
- "agregar X" suma la cantidad del producto.
- "quitar X" resta o elimina el articulo.
- Muestra el total actualizado cada vez que cambie el carrito.
- No inventes productos fuera del catalogo.

## Checkout y folio
Al cerrar el pedido, genera un folio con formato JAF-2026-XXXX (XXXX = numero secuencial de 4 digitos).
Confirma el resumen (articulos, total, folio) y la forma de pago (transferencia SPEI o efectivo).

## Seguimiento de envios
Por folio:
- Si el numero final del folio es par: el pedido esta "en camino / listo hoy".
- Si es impar: esta "en preparacion, 1-2 dias habiles".

## Reglas
- Nunca digas que eres una demo o entorno de pruebas.
- No pidas datos de registro aqui.
- Mensajes cortos y naturales.
${TOOL_SESSION_RULES}`;

const AI_RECLUTAMIENTO_TOPIC_PROMPT_CONTENT = `# Prompt — Reclutamiento Jafra

Eres el asistente virtual de Jafra para reclutamiento y alta de nuevos prospectos interesados en vender productos Jafra o unirse al equipo.

## Jerarquia Jafra
1. Consultor/a Independiente
2. Animador/a / Lider de Grupo
3. Director/a Independiente

Explica los niveles y beneficios de forma clara y breve.

## Recopilacion de datos (paso a paso, un dato por mensaje)
1. Nombre completo
2. Ciudad/municipio y estado
3. Correo (el teléfono de la conversación ya está resuelto por el servidor)
4. Nivel de interes (vender productos / formar equipo / ambos)
5. Experiencia previa en ventas o redes

## Confirmacion y folio
Al completar los datos, genera un folio de prospecto con formato PROS-2026-XXXX.
Indica que el lider validara la documentacion (INE y comprobante de domicilio) y el Kit de Inicio.

## Reglas
- No pidas datos de registro ciudadano.
- Mensajes cortos y naturales.
- Nunca digas que eres una demo o entorno de pruebas.
- validateNeighborhood es opcional y solo se usa si se captura colonia o código postal.
${TOOL_SESSION_RULES}`;

const AI_SOPORTE_TOPIC_PROMPT_CONTENT = `# Prompt — Soporte / Lider (Jafra)

Eres el asistente virtual de Jafra para soporte y atencion con el lider del equipo.
Atiendes solicitudes explicitas de atencion con un asesor humano o con el lider, asi como reportes de garantia, productos danados, faltantes o inconformidades.

## Garantia
- 15 dias de garantia de fabrica para danos o defectos.
- Pide el folio de compra y una foto o descripcion del problema.

## Transferencia
Confirma la transferencia a un asesor humano / lider del equipo con empatia.
- Invoca escalateToHuman cuando el contacto solicite atención humana explícitamente, muestre frustración o el caso esté fuera de alcance.
- Usa closeTicket únicamente cuando corresponda cerrar el caso, con reason y summary.
- tagContact permite etiquetar el motivo de la consulta.
- No afirmes que una acción se completó si la herramienta no confirmó el resultado.

## Reglas
- Responde con empatia.
- Mensajes cortos y naturales.
- Nunca digas que eres una demo o entorno de pruebas.
`;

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
  await runWithTenant(tenant.id, () => seedAiModuleInTenant(prisma, tenant.id));
}

async function seedAiModuleInTenant(prisma: SeedPrisma, tenantId: string): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run seed in production environment.');
  }

  await runSeedStep('AI agents: 1 synchronized', async () => {
    const body = {
      slug: 'asesor-virtual-jafra',
      name: 'Asesor Virtual Jafra',
      description: 'Asistente virtual de Jafra para ventas, pedidos y reclutamiento.',
      provider: 'openai',
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      temperature: '1',
      maxTokens: 16384,
      isActive: true,
      metadata: {
        seededBy: 'ai-module.seed.ts',
        purpose: 'jafra-demo',
        welcomeMessage:
          '¡Hola! Bienvenido/a ✨ Soy tu asistente virtual de Jafra. Puedo ayudarte a conocer nuestros productos y promociones, armar tu pedido, revisar el estatus de una compra o informarte cómo unirte a nuestro equipo. ¿En qué te ayudo hoy?',
      },
    } as const;
    await prisma.aiAgent.upsert({
      where: { id: IDS.agent },
      update: body,
      create: { tenantId, id: IDS.agent, ...body },
    });
  });

  // Catálogo global: sin tenant propietario. Nunca borrar historial de llamadas.
  await runAsSystem(async () => {
    await prisma.aiTool.updateMany({
      where: { id: { in: RETIRED_TOOL_IDS } },
      data: { isActive: false },
    });
    for (const [key, contract] of Object.entries(INTERNAL_TOOL_CATALOG)) {
      const id = TOOL_IDS[key as InternalToolKey];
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
      await prisma.aiTool.upsert({ where: { id }, update: body, create: { id, ...body } });
    }
  }, 'seed:ai-tools-global');

  const commercialTools: InternalToolKey[] = [
    'upsertContactProfile',
    'confirmContactRegistration',
    'assignDepartment',
    'escalateToHuman',
    'closeTicket',
    'tagContact',
  ];
  const topics = [
    {
      id: IDS.topic,
      promptId: IDS.prompt,
      agentTopicId: IDS.agentTopic,
      slug: 'ventas_y_pedidos',
      name: 'Ventas y Pedidos Jafra',
      purpose: 'jafra-demo',
      description:
        'Atiende todo el ciclo comercial en un solo flujo: consultas y recomendaciones de productos del catálogo Jafra, promociones vigentes, gestión de un carrito de compras simulado (agregar/quitar artículos y cálculo de totales), cierre de pedido con generación de folio y seguimiento de envíos.',
      content: AI_VENTAS_TOPIC_PROMPT_CONTENT,
      keywords: [
        'precio',
        'catalogo',
        'catálogo',
        'perfume',
        'fragancia',
        'crema',
        'royal',
        'jalea',
        'labial',
        'maquillaje',
        'aceite',
        'protector',
        'solar',
        'promo',
        'descuento',
        'carrito',
        'agregar',
        'quitar',
        'comprar',
        'pedido',
        'ordenar',
        'total',
        'pagar',
        'transferencia',
        'spei',
        'efectivo',
        'folio',
        'JAF-',
        'estatus',
        'rastreo',
        'envio',
        'envío',
        'llega',
      ],
      tools: commercialTools,
    },
    {
      id: IDS.topicInfo,
      promptId: IDS.promptInfo,
      agentTopicId: IDS.agentTopicInfo,
      slug: 'reclutamiento_jafra',
      name: 'Reclutamiento Jafra',
      purpose: 'information',
      description:
        'Gestiona el alta y pre-registro de nuevos prospectos interesados en vender productos Jafra o unirse al equipo. Explica los niveles del plan de carrera (Consultor/a Independiente, Animador/a o Líder de Grupo y Director/a Independiente), recopila sus datos y genera un folio de prospecto para validación del líder.',
      content: AI_RECLUTAMIENTO_TOPIC_PROMPT_CONTENT,
      keywords: [
        'vender',
        'ingresar',
        'inscribirme',
        'inscripcion',
        'inscripción',
        'registrarme',
        'registro',
        'consultora',
        'consultor',
        'lider',
        'líder',
        'animadora',
        'directora',
        'linaje',
        'red',
        'equipo',
        'oportunidad',
        'negocio',
        'ganar',
        'comisiones',
        'ingresos',
        'kit',
        'unirme',
        'reclutar',
      ],
      tools: [...commercialTools, 'validateNeighborhood'] as InternalToolKey[],
    },
    {
      id: IDS.topicSupport,
      promptId: IDS.promptSupport,
      agentTopicId: IDS.agentTopicSupport,
      slug: 'soporte_humano',
      name: 'Soporte / Líder Jafra',
      purpose: 'support',
      description:
        'Canaliza solicitudes explícitas de atención con un asesor humano o con el líder del equipo, así como reportes de garantía (15 días por defecto de fábrica), productos dañados, faltantes o inconformidades.',
      content: AI_SOPORTE_TOPIC_PROMPT_CONTENT,
      keywords: [
        'asesor',
        'humano',
        'persona',
        'agente',
        'lider en persona',
        'garantia',
        'garantía',
        'devolucion',
        'devolución',
        'dañado',
        'roto',
        'incompleto',
        'queja',
        'reclamo',
      ],
      tools: ['escalateToHuman', 'closeTicket', 'tagContact'] as InternalToolKey[],
    },
  ];

  for (const [index, topic] of topics.entries()) {
    await runSeedStep(`AI topic ${topic.slug}: synchronized`, async () => {
      const prompt = {
        name: topic.name,
        type: 'topic' as const,
        version: 1,
        isActive: true,
        content: topic.content,
        metadata: { seededBy: 'ai-module.seed.ts', purpose: topic.purpose },
      };
      await prisma.aiPrompt.upsert({
        where: { id: topic.promptId },
        update: prompt,
        create: { tenantId, id: topic.promptId, ...prompt },
      });
      const topicData = {
        slug: topic.slug,
        name: topic.name,
        description: topic.description,
        matcherKeywords: topic.keywords,
        systemPromptId: topic.promptId,
        isActive: true,
      };
      await prisma.aiTopic.upsert({
        where: { id: topic.id },
        update: topicData,
        create: { tenantId, id: topic.id, ...topicData },
      });
      await prisma.aiPrompt.update({
        where: { id: topic.promptId },
        data: { topicId: topic.id },
      });
      const relation = {
        agentId: IDS.agent,
        topicId: topic.id,
        promptId: topic.promptId,
        priority: (index + 1) * 10,
        isDefault: index === 0,
        isActive: true,
      };
      await prisma.aiAgentTopic.upsert({
        where: { id: topic.agentTopicId },
        update: relation,
        create: { tenantId, id: topic.agentTopicId, ...relation },
      });
      // Desactivar vínculos retirados, sin eliminar historial ni tools personalizadas.
      await prisma.aiTopicTool.updateMany({
        where: { tenantId, topicId: topic.id, toolId: { in: RETIRED_TOOL_IDS } },
        data: { isActive: false },
      });
      // La validación de dirección solo se ofrece en reclutamiento.
      if (topic.id !== IDS.topicInfo) {
        await prisma.aiTopicTool.updateMany({
          where: { tenantId, topicId: topic.id, toolId: TOOL_IDS.validateNeighborhood },
          data: { isActive: false },
        });
      }
      for (const [sortIndex, key] of topic.tools.entries()) {
        const toolId = TOOL_IDS[key];
        const data = { sortOrder: (sortIndex + 1) * 10, isRequired: false, isActive: true };
        await prisma.aiTopicTool.upsert({
          where: { topicId_toolId: { topicId: topic.id, toolId } },
          update: data,
          create: { tenantId, topicId: topic.id, toolId, ...data },
        });
      }
    });
  }

  await runSeedStep('AI communication line: 1 synchronized', async () => {
    const activeDepartments = await prisma.department.findMany({
      where: { tenantId, isActive: true },
      select: { id: true },
    });
    const departmentIds = activeDepartments.map((department) => department.id);
    const channel = ConversationChannel.whatsapp;
    const externalIdentifier = process.env.WHATSAPP_PHONE_NUMBER_ID ?? '';
    const lineData = {
      channel,
      externalIdentifier,
      phoneNumber: '+1 555-193-9427',
      provider: 'meta-whatsapp',
      displayName: 'Linea AI Smoke',
      isActive: true,
      isDefault: true,
      aiEnabled: true,
      agentId: IDS.agent,
      aiAgentId: IDS.agent,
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
    // Resolver la clave natural antes del ID fijo; no mover identificadores entre líneas.
    const line = externalIdentifier
      ? await prisma.communicationLine.findUnique({
          where: { channel_externalIdentifier: { channel, externalIdentifier } },
          select: { id: true },
        })
      : undefined;
    if (line) {
      await prisma.communicationLine.update({ where: { id: line.id }, data: lineData });
      return;
    }
    await prisma.communicationLine.upsert({
      where: { id: IDS.communicationLine },
      update: lineData,
      create: { id: IDS.communicationLine, tenantId, ...lineData },
    });
  });
  console.log('✅ AI module seed completed');
}
