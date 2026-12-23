import { ConversationChannel, Prisma } from '@prisma/client';
import 'dotenv/config';
import { runAsSystem, runWithTenant } from '../../../src/database/tenant-context';
import { encrypt } from '../../../src/utils/crypto';
import type { SeedTenant } from '../core/tenant.seed';
import type { SeedPrisma } from '../shared/utils';

const IDS = {
  agent: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f01',
  topic: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f02',
  prompt: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f03',
  toolCreateCitizen: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f04',
  toolValidateNeighborhood: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f10',
  toolUpdateCitizenProfile: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f11',
  toolConfirmCitizenRegistration: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f12',
  toolAssignDepartment: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f16',
  toolEscalateToHuman: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f17',
  toolCloseConversation: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f18',
  // Tool de cierre de ticket activo (sin cerrar la conversación) y su exposición
  toolCloseTicket: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f30',
  topicToolCloseTicket: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f31',
  topicToolInfoCloseTicket: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f32',
  topicToolCreateCitizen: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f06',
  topicToolValidateNeighborhood: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f13',
  topicToolUpdateCitizenProfile: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f14',
  topicToolConfirmCitizenRegistration: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f15',
  topicToolAssignDepartment: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f19',
  topicToolEscalateToHuman: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f1a',
  topicToolCloseConversation: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f1b',
  // Tool de información (consulta) y su exposición en ambos topics
  toolGetMunicipalInfo: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f1c',
  topicToolGetMunicipalInfoOnAttention: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f1d',
  // Tool de eventos de la semana (consulta) y su exposición en ambos topics
  toolGetWeeklyEvents: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f27',
  topicToolGetWeeklyEventsOnAttention: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f28',
  topicToolInfoGetWeeklyEvents: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f29',
  // Topic de información dedicado
  promptInfo: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f20',
  topicInfo: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f21',
  agentTopicInfo: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f22',
  // Topic de soporte dedicado
  promptSupport: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f40',
  topicSupport: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f41',
  agentTopicSupport: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f42',
  topicToolInfoGetMunicipalInfo: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f23',
  topicToolInfoAssignDepartment: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f24',
  topicToolInfoEscalateToHuman: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f25',
  topicToolInfoCloseConversation: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f26',
  agentTopic: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f08',
  communicationLine: '9d1f7d90-0b68-434b-8ca2-2f79fa9a2f09',
} as const;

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
`;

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
3. Telefono/WhatsApp y correo
4. Nivel de interes (vender productos / formar equipo / ambos)
5. Experiencia previa en ventas o redes

## Confirmacion y folio
Al completar los datos, genera un folio de prospecto con formato PROS-2026-XXXX.
Indica que el lider validara la documentacion (INE y comprobante de domicilio) y el Kit de Inicio.

## Reglas
- No pidas datos de registro ciudadano.
- Mensajes cortos y naturales.
- Nunca digas que eres una demo o entorno de pruebas.
`;

const AI_SOPORTE_TOPIC_PROMPT_CONTENT = `# Prompt — Soporte / Lider (Jafra)

Eres el asistente virtual de Jafra para soporte y atencion con el lider del equipo.
Atiendes solicitudes explicitas de atencion con un asesor humano o con el lider, asi como reportes de garantia, productos danados, faltantes o inconformidades.

## Garantia
- 15 dias de garantia de fabrica para danos o defectos.
- Pide el folio de compra y una foto o descripcion del problema.

## Transferencia
Confirma la transferencia a un asesor humano / lider del equipo con empatia.

## Reglas
- Responde con empatia.
- Mensajes cortos y naturales.
- Nunca digas que eres una demo o entorno de pruebas.
`;

interface InternalToolSeed {
  name: string;
  description: string;
  internalKey: string;
  inputSchema: Prisma.InputJsonValue;
  outputSchema: Prisma.InputJsonValue;
}

/**
 * Construye los argumentos de `aiTool.upsert` para una tool interna FSM V2.
 * Estas tools ya existen y están registradas en InternalToolRunner; el seed
 * únicamente las expone al topic para que la IA pueda invocarlas.
 */
function buildInternalToolSeed(id: string, tool: InternalToolSeed) {
  const body = {
    name: tool.name,
    description: tool.description,
    type: 'internal' as const,
    kind: 'internal' as const,
    executionType: 'function' as const,
    internalKey: tool.internalKey,
    timeoutMs: 8000,
    allowlistDomains: [] as string[],
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    config: { type: 'internal', internalKey: tool.internalKey },
    isActive: true,
  };

  return {
    where: { id },
    update: { ...body },
    create: { id, ...body },
  };
}

const ASSIGN_DEPARTMENT_TOOL: InternalToolSeed = {
  name: 'assignDepartment',
  description:
    'Transfiere la conversación a un departamento municipal usando su slug exacto (Atención General usa "general").',
  internalKey: 'assignDepartment',
  inputSchema: {
    type: 'object',
    properties: {
      conversationId: { type: 'string' },
      departmentSlug: {
        type: 'string',
        description:
          'Slug exacto almacenado en el catálogo; no derivarlo del nombre. Atención General usa "general".',
      },
    },
    required: ['conversationId', 'departmentSlug'],
  },
  outputSchema: {
    type: 'object',
    properties: {
      assigned: { type: 'boolean' },
      departmentSlug: { type: 'string' },
      flowState: { type: 'string' },
      reason: {
        type: 'string',
        enum: ['OUTSIDE_SERVICE_HOURS', 'DEPARTMENT_INACTIVE', 'UNKNOWN_DEPARTMENT'],
      },
      availableDepartments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            slug: { type: 'string' },
            name: { type: 'string' },
          },
          required: ['slug', 'name'],
        },
      },
    },
  },
};

const ESCALATE_TO_HUMAN_TOOL: InternalToolSeed = {
  name: 'escalateToHuman',
  description: 'Escala la conversación a un agente humano (ESCALATED).',
  internalKey: 'escalateToHuman',
  inputSchema: {
    type: 'object',
    properties: {
      conversationId: { type: 'string' },
      reason: { type: 'string' },
    },
    required: ['conversationId'],
  },
  outputSchema: {
    type: 'object',
    properties: {
      escalated: { type: 'boolean' },
      flowState: { type: 'string' },
      reason: { type: 'string' },
    },
  },
};

const GET_MUNICIPAL_INFO_TOOL: InternalToolSeed = {
  name: 'getMunicipalInfo',
  description:
    'Consulta información municipal (eventos, servicios, departamentos, horarios, ubicaciones, requisitos, contacto, FAQ).',
  internalKey: 'getMunicipalInfo',
  inputSchema: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        enum: [
          'eventos',
          'servicios',
          'departamentos',
          'horarios',
          'requisitos',
          'contacto',
          'faq',
          'general',
        ],
      },
      query: { type: 'string' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      found: { type: 'boolean' },
      source: { type: 'string' },
      category: { type: 'string' },
      items: { type: 'array' },
      availableCategories: { type: 'array' },
      message: { type: 'string' },
    },
  },
};

const GET_WEEKLY_EVENTS_TOOL: InternalToolSeed = {
  name: 'getWeeklyEvents',
  description:
    'Consulta eventos publicados de la semana actual (filtros por categoría, día, ubicación y registro).',
  internalKey: 'getWeeklyEvents',
  inputSchema: {
    type: 'object',
    properties: {
      categoria: {
        type: 'string',
        enum: ['asamblea', 'comunidad', 'voluntariado', 'campana', 'mitin'],
      },
      dia_semana: {
        type: 'string',
        enum: ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'],
      },
      ubicacion: { type: 'string', maxLength: 120 },
      requiere_registro: { type: 'boolean' },
      limite: { type: 'integer', minimum: 1, maximum: 10 },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      found: { type: 'boolean' },
      source: { type: 'string' },
      semana: { type: 'object' },
      items: { type: 'array' },
      message: { type: 'string' },
    },
  },
};

const CLOSE_CONVERSATION_TOOL: InternalToolSeed = {
  name: 'closeConversation',
  description: 'Cierra por completo la conversación y su ticket activo (CLOSED).',
  internalKey: 'closeConversation',
  inputSchema: {
    type: 'object',
    properties: {
      conversationId: { type: 'string' },
      reason: {
        type: 'string',
        enum: ['resolved', 'spam', 'duplicate', 'timeout', 'user_request', 'other'],
      },
      summary: { type: 'string' },
    },
    required: ['conversationId'],
  },
  outputSchema: {
    type: 'object',
    properties: {
      closed: { type: 'boolean' },
      reason: { type: 'string' },
    },
  },
};

const CLOSE_TICKET_TOOL: InternalToolSeed = {
  name: 'closeTicket',
  description:
    'Cierra el ticket activo de la conversación (o un ticket por id) sin cerrar la conversación. Devuelve el folio.',
  internalKey: 'closeTicket',
  inputSchema: {
    type: 'object',
    properties: {
      ticketId: { type: 'string' },
      conversationId: { type: 'string' },
      reason: {
        type: 'string',
        enum: ['resolved', 'spam', 'duplicate', 'timeout', 'user_request', 'other'],
      },
      summary: { type: 'string' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      ticketId: { type: 'string' },
      conversationId: { type: 'string' },
      folio: { type: 'string' },
      closedAt: { type: 'string' },
      error: { type: 'string' },
      message: { type: 'string' },
    },
  },
};

async function runSeedStep<T>(label: string, action: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();

  try {
    const result = await action();
    // eslint-disable-next-line no-console
    console.log(`✓ ${label} (${Date.now() - startedAt}ms)`);
    return result;
  } catch (error) {
    // eslint-disable-next-line no-console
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

  // Interactive transactions default to a five-second timeout in Prisma.  Keep
  // every idempotent phase independent so latency on a remote database cannot
  // invalidate a transaction used by a later phase.
  // eslint-disable-next-line no-console
  console.log('🌱 Seeding AI module...');

  await runSeedStep('AI agents: 1 synchronized', async () => {
    await prisma.aiAgent.upsert({
      where: { id: IDS.agent },
      update: {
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
      },
      create: {
        tenantId,
        id: IDS.agent,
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
      },
    });
  });

  await runSeedStep('AI prompts and topics: primary synchronized', async () => {
    await prisma.aiPrompt.upsert({
      where: { id: IDS.prompt },
      update: {
        name: 'Ventas y Pedidos Jafra',
        type: 'topic',
        version: 1,
        isActive: true,
        content: AI_VENTAS_TOPIC_PROMPT_CONTENT,
        metadata: {
          seededBy: 'ai-module.seed.ts',
          purpose: 'jafra-demo',
        },
      },
      create: {
        tenantId,
        id: IDS.prompt,
        name: 'Ventas y Pedidos Jafra',
        type: 'topic',
        version: 1,
        isActive: true,
        content: AI_VENTAS_TOPIC_PROMPT_CONTENT,
        metadata: {
          seededBy: 'ai-module.seed.ts',
          purpose: 'jafra-demo',
        },
      },
    });

    await prisma.aiTopic.upsert({
      where: { id: IDS.topic },
      update: {
        slug: 'ventas_y_pedidos',
        name: 'Ventas y Pedidos Jafra',
        description:
          'Atiende todo el ciclo comercial en un solo flujo: consultas y recomendaciones de productos del catálogo Jafra, promociones vigentes, gestión de un carrito de compras simulado (agregar/quitar artículos y cálculo de totales), cierre de pedido con generación de folio y seguimiento de envíos.',
        matcherKeywords: [
          'precio', 'catalogo', 'catálogo', 'perfume', 'fragancia', 'crema',
          'royal', 'jalea', 'labial', 'maquillaje', 'aceite', 'protector',
          'solar', 'promo', 'descuento', 'carrito', 'agregar', 'quitar',
          'comprar', 'pedido', 'ordenar', 'total', 'pagar', 'transferencia',
          'spei', 'efectivo', 'folio', 'JAF-', 'estatus', 'rastreo', 'envio',
          'envío', 'llega',
        ],
        systemPromptId: IDS.prompt,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.topic,
        slug: 'ventas_y_pedidos',
        name: 'Ventas y Pedidos Jafra',
        description:
          'Atiende todo el ciclo comercial en un solo flujo: consultas y recomendaciones de productos del catálogo Jafra, promociones vigentes, gestión de un carrito de compras simulado (agregar/quitar artículos y cálculo de totales), cierre de pedido con generación de folio y seguimiento de envíos.',
        matcherKeywords: [
          'precio', 'catalogo', 'catálogo', 'perfume', 'fragancia', 'crema',
          'royal', 'jalea', 'labial', 'maquillaje', 'aceite', 'protector',
          'solar', 'promo', 'descuento', 'carrito', 'agregar', 'quitar',
          'comprar', 'pedido', 'ordenar', 'total', 'pagar', 'transferencia',
          'spei', 'efectivo', 'folio', 'JAF-', 'estatus', 'rastreo', 'envio',
          'envío', 'llega',
        ],
        systemPromptId: IDS.prompt,
        isActive: true,
      },
    });

    await prisma.aiPrompt.update({
      where: { id: IDS.prompt },
      data: { topicId: IDS.topic },
    });
  });

  // Las tools del sistema son globales (ai_tools.tenant_id = NULL):
  // escribirlas exige contexto de sistema, no el del tenant de pruebas.
  await runAsSystem(async () => {
  await runSeedStep('AI tools: 9 synchronized', async () => {
    await prisma.aiTool.upsert({
      where: { id: IDS.toolCreateCitizen },
      update: {
        name: 'createCitizen',
        description: 'Crea o recupera un ciudadano por telefono.',
        type: 'internal',
        kind: 'internal',
        executionType: 'function',
        internalKey: 'createCitizen',
        timeoutMs: 8000,
        allowlistDomains: [],
        inputSchema: {
          type: 'object',
          properties: {
            phone: { type: 'string' },
            profileName: { type: 'string' },
            consentGiven: { type: 'boolean' },
            openConversation: { type: 'boolean' },
          },
          required: ['phone'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            citizenId: { type: 'string' },
            phone: { type: 'string' },
            name: { type: 'string' },
            lastName: { type: 'string' },
            created: { type: 'boolean' },
            alreadyExists: { type: 'boolean' },
            conversationId: { type: ['string', 'null'] },
            guidance: { type: 'string' },
          },
        },
        config: {
          type: 'internal',
          internalKey: 'createCitizen',
        },
        isActive: true,
      },
      create: {
        id: IDS.toolCreateCitizen,
        name: 'createCitizen',
        description: 'Crea o recupera un ciudadano por telefono.',
        type: 'internal',
        kind: 'internal',
        executionType: 'function',
        internalKey: 'createCitizen',
        timeoutMs: 8000,
        allowlistDomains: [],
        inputSchema: {
          type: 'object',
          properties: {
            phone: { type: 'string' },
            profileName: { type: 'string' },
            consentGiven: { type: 'boolean' },
            openConversation: { type: 'boolean' },
          },
          required: ['phone'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            citizenId: { type: 'string' },
            phone: { type: 'string' },
            name: { type: 'string' },
            lastName: { type: 'string' },
            created: { type: 'boolean' },
            alreadyExists: { type: 'boolean' },
            conversationId: { type: ['string', 'null'] },
            guidance: { type: 'string' },
          },
        },
        config: {
          type: 'internal',
          internalKey: 'createCitizen',
        },
        isActive: true,
      },
    });

    await prisma.aiTool.upsert({
      where: { id: IDS.toolValidateNeighborhood },
      update: {
        name: 'validateNeighborhood',
        description: 'Valida colonia contra el catalogo SEPOMEX.',
        type: 'internal',
        kind: 'internal',
        executionType: 'function',
        internalKey: 'validateNeighborhood',
        timeoutMs: 8000,
        allowlistDomains: [],
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            valid: { type: 'boolean' },
            asentamientoId: { type: ['string', 'null'] },
            colonia: { type: 'string' },
            codigoPostal: { type: 'string' },
            estado: { type: 'string' },
            municipio: { type: 'string' },
            suggestions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  asentamientoId: { type: 'string' },
                  colonia: { type: 'string' },
                  codigoPostal: { type: 'string' },
                  estado: { type: 'string' },
                  municipio: { type: 'string' },
                },
              },
            },
          },
        },
        config: {
          type: 'internal',
          internalKey: 'validateNeighborhood',
        },
        isActive: true,
      },
      create: {
        id: IDS.toolValidateNeighborhood,
        name: 'validateNeighborhood',
        description: 'Valida colonia contra el catalogo SEPOMEX.',
        type: 'internal',
        kind: 'internal',
        executionType: 'function',
        internalKey: 'validateNeighborhood',
        timeoutMs: 8000,
        allowlistDomains: [],
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            valid: { type: 'boolean' },
            asentamientoId: { type: ['string', 'null'] },
            colonia: { type: 'string' },
            codigoPostal: { type: 'string' },
            estado: { type: 'string' },
            municipio: { type: 'string' },
            suggestions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  asentamientoId: { type: 'string' },
                  colonia: { type: 'string' },
                  codigoPostal: { type: 'string' },
                  estado: { type: 'string' },
                  municipio: { type: 'string' },
                },
              },
            },
          },
        },
        config: {
          type: 'internal',
          internalKey: 'validateNeighborhood',
        },
        isActive: true,
      },
    });

    await prisma.aiTool.upsert({
      where: { id: IDS.toolUpdateCitizenProfile },
      update: {
        name: 'updateCitizenProfile',
        description: 'Guarda datos parciales de registro ciudadano.',
        type: 'internal',
        kind: 'internal',
        executionType: 'function',
        internalKey: 'updateCitizenProfile',
        timeoutMs: 8000,
        allowlistDomains: [],
        inputSchema: {
          type: 'object',
          properties: {
            citizenId: { type: 'string', format: 'uuid' },
            phone: { type: 'string' },
            name: { type: 'string' },
            neighborhood: { type: 'string' },
            email: { type: 'string' },
            interests: {
              type: 'array',
              items: { type: 'string' },
            },
          },
        },
        outputSchema: {
          type: 'object',
          properties: {
            updated: { type: 'boolean' },
            citizen: { type: 'object' },
          },
        },
        config: {
          type: 'internal',
          internalKey: 'updateCitizenProfile',
        },
        isActive: true,
      },
      create: {
        id: IDS.toolUpdateCitizenProfile,
        name: 'updateCitizenProfile',
        description: 'Guarda datos parciales de registro ciudadano.',
        type: 'internal',
        kind: 'internal',
        executionType: 'function',
        internalKey: 'updateCitizenProfile',
        timeoutMs: 8000,
        allowlistDomains: [],
        inputSchema: {
          type: 'object',
          properties: {
            citizenId: { type: 'string', format: 'uuid' },
            phone: { type: 'string' },
            name: { type: 'string' },
            neighborhood: { type: 'string' },
            email: { type: 'string' },
            interests: {
              type: 'array',
              items: { type: 'string' },
            },
          },
        },
        outputSchema: {
          type: 'object',
          properties: {
            updated: { type: 'boolean' },
            citizen: { type: 'object' },
          },
        },
        config: {
          type: 'internal',
          internalKey: 'updateCitizenProfile',
        },
        isActive: true,
      },
    });

    await prisma.aiTool.upsert({
      where: { id: IDS.toolConfirmCitizenRegistration },
      update: {
        name: 'confirmCitizenRegistration',
        description: 'Confirma registro ciudadano cuando el perfil esta completo.',
        type: 'internal',
        kind: 'internal',
        executionType: 'function',
        internalKey: 'confirmCitizenRegistration',
        timeoutMs: 8000,
        allowlistDomains: [],
        inputSchema: {
          type: 'object',
          properties: {
            citizenId: { type: 'string', format: 'uuid' },
            phone: { type: 'string' },
            conversationId: { type: 'string' },
          },
        },
        outputSchema: {
          type: 'object',
          properties: {
            confirmed: { type: 'boolean' },
            ticketClosed: { type: 'boolean' },
            closeReason: { type: 'string' },
            citizen: { type: 'object' },
            error: { type: 'string' },
          },
        },
        config: {
          type: 'internal',
          internalKey: 'confirmCitizenRegistration',
        },
        isActive: true,
      },
      create: {
        id: IDS.toolConfirmCitizenRegistration,
        name: 'confirmCitizenRegistration',
        description: 'Confirma registro ciudadano cuando el perfil esta completo.',
        type: 'internal',
        kind: 'internal',
        executionType: 'function',
        internalKey: 'confirmCitizenRegistration',
        timeoutMs: 8000,
        allowlistDomains: [],
        inputSchema: {
          type: 'object',
          properties: {
            citizenId: { type: 'string', format: 'uuid' },
            phone: { type: 'string' },
            conversationId: { type: 'string' },
          },
        },
        outputSchema: {
          type: 'object',
          properties: {
            confirmed: { type: 'boolean' },
            ticketClosed: { type: 'boolean' },
            closeReason: { type: 'string' },
            citizen: { type: 'object' },
            error: { type: 'string' },
          },
        },
        config: {
          type: 'internal',
          internalKey: 'confirmCitizenRegistration',
        },
        isActive: true,
      },
    });

    await prisma.aiTool.upsert(
      buildInternalToolSeed(IDS.toolAssignDepartment, ASSIGN_DEPARTMENT_TOOL),
    );
    await prisma.aiTool.upsert(
      buildInternalToolSeed(IDS.toolEscalateToHuman, ESCALATE_TO_HUMAN_TOOL),
    );
    await prisma.aiTool.upsert(
      buildInternalToolSeed(IDS.toolCloseConversation, CLOSE_CONVERSATION_TOOL),
    );
    await prisma.aiTool.upsert(buildInternalToolSeed(IDS.toolCloseTicket, CLOSE_TICKET_TOOL));
    await prisma.aiTool.upsert(
      buildInternalToolSeed(IDS.toolGetMunicipalInfo, GET_MUNICIPAL_INFO_TOOL),
    );
    await prisma.aiTool.upsert(
      buildInternalToolSeed(IDS.toolGetWeeklyEvents, GET_WEEKLY_EVENTS_TOOL),
    );
  });


    // Garantiza el contrato híbrido: estas tools son del sistema, no de un tenant.
    await prisma.aiTool.updateMany({
      where: {
        id: {
          in: [
            IDS.toolCreateCitizen,
            IDS.toolValidateNeighborhood,
            IDS.toolUpdateCitizenProfile,
            IDS.toolConfirmCitizenRegistration,
            IDS.toolAssignDepartment,
            IDS.toolEscalateToHuman,
            IDS.toolCloseConversation,
            IDS.toolCloseTicket,
            IDS.toolGetMunicipalInfo,
            IDS.toolGetWeeklyEvents,
          ],
        },
      },
      data: { tenantId: null },
    });
  }, 'seed:ai-tools-global');

  await runSeedStep('AI agent-topic relationships: primary synchronized', async () => {
    await prisma.aiAgentTopic.upsert({
      where: { id: IDS.agentTopic },
      update: {
        agentId: IDS.agent,
        topicId: IDS.topic,
        promptId: IDS.prompt,
        priority: 10,
        isDefault: true,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.agentTopic,
        agentId: IDS.agent,
        topicId: IDS.topic,
        promptId: IDS.prompt,
        priority: 10,
        isDefault: true,
        isActive: true,
      },
    });
  });

  await runSeedStep('AI primary topic-tool relationships: 9 synchronized', async () => {
    await prisma.aiTopicTool.upsert({
      where: { id: IDS.topicToolCreateCitizen },
      update: {
        topicId: IDS.topic,
        toolId: IDS.toolCreateCitizen,
        sortOrder: 10,
        isRequired: false,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.topicToolCreateCitizen,
        topicId: IDS.topic,
        toolId: IDS.toolCreateCitizen,
        sortOrder: 10,
        isRequired: false,
        isActive: true,
      },
    });

    await prisma.aiTopicTool.upsert({
      where: { id: IDS.topicToolValidateNeighborhood },
      update: {
        topicId: IDS.topic,
        toolId: IDS.toolValidateNeighborhood,
        sortOrder: 20,
        isRequired: false,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.topicToolValidateNeighborhood,
        topicId: IDS.topic,
        toolId: IDS.toolValidateNeighborhood,
        sortOrder: 20,
        isRequired: false,
        isActive: true,
      },
    });

    await prisma.aiTopicTool.upsert({
      where: { id: IDS.topicToolUpdateCitizenProfile },
      update: {
        topicId: IDS.topic,
        toolId: IDS.toolUpdateCitizenProfile,
        sortOrder: 30,
        isRequired: false,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.topicToolUpdateCitizenProfile,
        topicId: IDS.topic,
        toolId: IDS.toolUpdateCitizenProfile,
        sortOrder: 30,
        isRequired: false,
        isActive: true,
      },
    });

    await prisma.aiTopicTool.upsert({
      where: { id: IDS.topicToolConfirmCitizenRegistration },
      update: {
        topicId: IDS.topic,
        toolId: IDS.toolConfirmCitizenRegistration,
        sortOrder: 40,
        isRequired: false,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.topicToolConfirmCitizenRegistration,
        topicId: IDS.topic,
        toolId: IDS.toolConfirmCitizenRegistration,
        sortOrder: 40,
        isRequired: false,
        isActive: true,
      },
    });

    const topicToolLinks: { id: string; toolId: string; sortOrder: number }[] = [
      { id: IDS.topicToolAssignDepartment, toolId: IDS.toolAssignDepartment, sortOrder: 50 },
      { id: IDS.topicToolEscalateToHuman, toolId: IDS.toolEscalateToHuman, sortOrder: 60 },
      { id: IDS.topicToolCloseConversation, toolId: IDS.toolCloseConversation, sortOrder: 70 },
      { id: IDS.topicToolCloseTicket, toolId: IDS.toolCloseTicket, sortOrder: 75 },
      {
        id: IDS.topicToolGetMunicipalInfoOnAttention,
        toolId: IDS.toolGetMunicipalInfo,
        sortOrder: 80,
      },
      {
        id: IDS.topicToolGetWeeklyEventsOnAttention,
        toolId: IDS.toolGetWeeklyEvents,
        sortOrder: 85,
      },
    ];

    for (const link of topicToolLinks) {
      await prisma.aiTopicTool.upsert({
        where: { id: link.id },
        update: {
          topicId: IDS.topic,
          toolId: link.toolId,
          sortOrder: link.sortOrder,
          isRequired: false,
          isActive: true,
        },
        create: {
          tenantId,
          id: link.id,
          topicId: IDS.topic,
          toolId: link.toolId,
          sortOrder: link.sortOrder,
          isRequired: false,
          isActive: true,
        },
      });
    }
  });

  await runSeedStep('AI prompts and topics: information synchronized', async () => {
    await prisma.aiPrompt.upsert({
      where: { id: IDS.promptInfo },
      update: {
        name: 'Reclutamiento Jafra',
        type: 'topic',
        version: 1,
        isActive: true,
        content: AI_RECLUTAMIENTO_TOPIC_PROMPT_CONTENT,
        metadata: { seededBy: 'ai-module.seed.ts', purpose: 'information' },
      },
      create: {
        tenantId,
        id: IDS.promptInfo,
        name: 'Reclutamiento Jafra',
        type: 'topic',
        version: 1,
        isActive: true,
        content: AI_RECLUTAMIENTO_TOPIC_PROMPT_CONTENT,
        metadata: { seededBy: 'ai-module.seed.ts', purpose: 'information' },
      },
    });

    await prisma.aiTopic.upsert({
      where: { id: IDS.topicInfo },
      update: {
        slug: 'reclutamiento_jafra',
        name: 'Reclutamiento Jafra',
        description: 'Gestiona el alta y pre-registro de nuevos prospectos interesados en vender productos Jafra o unirse al equipo. Explica los niveles del plan de carrera (Consultor/a Independiente, Animador/a o Líder de Grupo y Director/a Independiente), recopila sus datos y genera un folio de prospecto para validación del líder.',
        matcherKeywords: [
          'vender', 'ingresar', 'inscribirme', 'inscripcion', 'inscripción',
          'registrarme', 'registro', 'consultora', 'consultor', 'lider',
          'líder', 'animadora', 'directora', 'linaje', 'red', 'equipo',
          'oportunidad', 'negocio', 'ganar', 'comisiones', 'ingresos',
          'kit', 'unirme', 'reclutar',
        ],
        systemPromptId: IDS.promptInfo,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.topicInfo,
        slug: 'reclutamiento_jafra',
        name: 'Reclutamiento Jafra',
        description: 'Gestiona el alta y pre-registro de nuevos prospectos interesados en vender productos Jafra o unirse al equipo. Explica los niveles del plan de carrera (Consultor/a Independiente, Animador/a o Líder de Grupo y Director/a Independiente), recopila sus datos y genera un folio de prospecto para validación del líder.',
        matcherKeywords: [
          'vender', 'ingresar', 'inscribirme', 'inscripcion', 'inscripción',
          'registrarme', 'registro', 'consultora', 'consultor', 'lider',
          'líder', 'animadora', 'directora', 'linaje', 'red', 'equipo',
          'oportunidad', 'negocio', 'ganar', 'comisiones', 'ingresos',
          'kit', 'unirme', 'reclutar',
        ],
        systemPromptId: IDS.promptInfo,
        isActive: true,
      },
    });

    await prisma.aiPrompt.update({
      where: { id: IDS.promptInfo },
      data: { topicId: IDS.topicInfo },
    });
  });

  await runSeedStep('AI agent-topic relationships: information synchronized', async () => {
    await prisma.aiAgentTopic.upsert({
      where: { id: IDS.agentTopicInfo },
      update: {
        agentId: IDS.agent,
        topicId: IDS.topicInfo,
        promptId: IDS.promptInfo,
        priority: 20,
        isDefault: false,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.agentTopicInfo,
        agentId: IDS.agent,
        topicId: IDS.topicInfo,
        promptId: IDS.promptInfo,
        priority: 20,
        isDefault: false,
        isActive: true,
      },
    });
  });

  await runSeedStep('AI prompts and topics: support synchronized', async () => {
    await prisma.aiPrompt.upsert({
      where: { id: IDS.promptSupport },
      update: {
        name: 'Soporte / Líder Jafra',
        type: 'topic',
        version: 1,
        isActive: true,
        content: AI_SOPORTE_TOPIC_PROMPT_CONTENT,
        metadata: { seededBy: 'ai-module.seed.ts', purpose: 'support' },
      },
      create: {
        tenantId,
        id: IDS.promptSupport,
        name: 'Soporte / Líder Jafra',
        type: 'topic',
        version: 1,
        isActive: true,
        content: AI_SOPORTE_TOPIC_PROMPT_CONTENT,
        metadata: { seededBy: 'ai-module.seed.ts', purpose: 'support' },
      },
    });

    await prisma.aiTopic.upsert({
      where: { id: IDS.topicSupport },
      update: {
        slug: 'soporte_humano',
        name: 'Soporte / Líder Jafra',
        description:
          'Canaliza solicitudes explícitas de atención con un asesor humano o con el líder del equipo, así como reportes de garantía (15 días por defecto de fábrica), productos dañados, faltantes o inconformidades.',
        matcherKeywords: [
          'asesor', 'humano', 'persona', 'agente', 'lider en persona',
          'garantia', 'garantía', 'devolucion', 'devolución', 'dañado',
          'roto', 'incompleto', 'queja', 'reclamo',
        ],
        systemPromptId: IDS.promptSupport,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.topicSupport,
        slug: 'soporte_humano',
        name: 'Soporte / Líder Jafra',
        description:
          'Canaliza solicitudes explícitas de atención con un asesor humano o con el líder del equipo, así como reportes de garantía (15 días por defecto de fábrica), productos dañados, faltantes o inconformidades.',
        matcherKeywords: [
          'asesor', 'humano', 'persona', 'agente', 'lider en persona',
          'garantia', 'garantía', 'devolucion', 'devolución', 'dañado',
          'roto', 'incompleto', 'queja', 'reclamo',
        ],
        systemPromptId: IDS.promptSupport,
        isActive: true,
      },
    });

    await prisma.aiPrompt.update({
      where: { id: IDS.promptSupport },
      data: { topicId: IDS.topicSupport },
    });
  });

  await runSeedStep('AI agent-topic relationships: support synchronized', async () => {
    await prisma.aiAgentTopic.upsert({
      where: { id: IDS.agentTopicSupport },
      update: {
        agentId: IDS.agent,
        topicId: IDS.topicSupport,
        promptId: IDS.promptSupport,
        priority: 30,
        isDefault: false,
        isActive: true,
      },
      create: {
        tenantId,
        id: IDS.agentTopicSupport,
        agentId: IDS.agent,
        topicId: IDS.topicSupport,
        promptId: IDS.promptSupport,
        priority: 30,
        isDefault: false,
        isActive: true,
      },
    });
  });

  await runSeedStep('AI information topic-tool relationships: 6 synchronized', async () => {
    const infoTopicToolLinks: { id: string; toolId: string; sortOrder: number }[] = [
      { id: IDS.topicToolInfoGetMunicipalInfo, toolId: IDS.toolGetMunicipalInfo, sortOrder: 10 },
      { id: IDS.topicToolInfoGetWeeklyEvents, toolId: IDS.toolGetWeeklyEvents, sortOrder: 15 },
      { id: IDS.topicToolInfoAssignDepartment, toolId: IDS.toolAssignDepartment, sortOrder: 20 },
      { id: IDS.topicToolInfoEscalateToHuman, toolId: IDS.toolEscalateToHuman, sortOrder: 30 },
      { id: IDS.topicToolInfoCloseConversation, toolId: IDS.toolCloseConversation, sortOrder: 40 },
      { id: IDS.topicToolInfoCloseTicket, toolId: IDS.toolCloseTicket, sortOrder: 45 },
    ];

    for (const link of infoTopicToolLinks) {
      await prisma.aiTopicTool.upsert({
        where: { id: link.id },
        update: {
          topicId: IDS.topicInfo,
          toolId: link.toolId,
          sortOrder: link.sortOrder,
          isRequired: false,
          isActive: true,
        },
        create: {
          tenantId,
          id: link.id,
          topicId: IDS.topicInfo,
          toolId: link.toolId,
          sortOrder: link.sortOrder,
          isRequired: false,
          isActive: true,
        },
      });
    }
  });

  await runSeedStep('AI communication line: 1 synchronized', async () => {
    const activeDepartments = await prisma.department.findMany({
      where: { isActive: true },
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
      metadata: {
        seededBy: 'ai-module.seed.ts',
        purpose: 'smoke-test',
        departmentIds,
      },
    } satisfies Prisma.CommunicationLineUncheckedUpdateInput;

    // `communication_lines` enforces UNIQUE(channel, external_identifier)
    // independently of the fixed seed id. A line created from the admin UI (or
    // an older phone number id) may already own that pair, so resolve the
    // natural key first and never move an external identifier between rows.
    const lineByExternalIdentifier = externalIdentifier
      ? await prisma.communicationLine.findUnique({
          where: {
            channel_externalIdentifier: { channel, externalIdentifier },
          },
          select: { id: true },
        })
      : null;

    if (lineByExternalIdentifier) {
      await prisma.communicationLine.update({
        where: { id: lineByExternalIdentifier.id },
        data: lineData,
      });
      return;
    }

    await prisma.communicationLine.upsert({
      where: { id: IDS.communicationLine },
      update: lineData,
      create: { id: IDS.communicationLine, tenantId, ...lineData },
    });
  });

  // eslint-disable-next-line no-console
  console.log('✅ AI module seed completed');
}
