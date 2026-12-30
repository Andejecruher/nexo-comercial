/**
 * Plantilla comercial genérica multi-tenant (Fase 4).
 *
 * Configuración base agnóstica al rubro: un agente (`asesor-comercial`),
 * tres tópicos (ventas, atención general y soporte humano) y prompts que
 * delegan precios/stock a `searchCatalog` y políticas/horarios a
 * `searchKnowledgeBase`. Sin referencias a ningún negocio concreto.
 *
 * Reutilizable desde el seed de desarrollo y desde el aprovisionamiento de
 * un tenant nuevo: toda identidad se resuelve por claves compuestas del
 * tenant (`(tenantId, slug)`, `(tenantId, key)`, `(tenantId, sku)`), nunca
 * por UUIDs fijos, para que dos tenants no colisionen jamás.
 */
import type { AIProvider, Prisma } from '@prisma/client';
import { resolveTimeZone } from '../../utils/timezone';
import type { InternalToolKey } from '../registry/internal-tool.catalog';
import {
  COMMERCIAL_DEPARTMENTS,
  commercialScheduleToLegacyJson,
} from './commercial-departments.template';
import { CUSTOMER_SALES_TOOLS } from '../registry/commerce-tool.registry';

export type CommercialTemplatePrisma = Pick<
  Prisma.TransactionClient,
  | 'department'
  | 'aiAgent'
  | 'aiTopic'
  | 'aiPrompt'
  | 'aiAgentTopic'
  | 'aiTopicTool'
  | 'aiTool'
  | 'knowledgeArticle'
  | 'catalogItem'
>;

export interface DefaultCommercialAiTemplateOptions {
  /** Nombre del negocio: personaliza nombre/descripción del agente. */
  businessName?: string;
  /** Nombre explícito del agente; manda sobre `businessName`. */
  agentName?: string;
  provider?: string;
  model?: string;
  timezone?: string;
  /** Incluir artículos de conocimiento y catálogo de ejemplo (solo seed/demo). */
  includeDemoContent?: boolean;
  /** Personalidad de asesoría de belleza del tenant demo, sin catálogo incrustado. */
  jafraDemo?: boolean;
}

export interface CommercialTopicTemplate {
  slug: string;
  name: string;
  purpose: string;
  description: string;
  content: string;
  keywords: string[];
  tools: InternalToolKey[];
  isDefault: boolean;
}

export interface DefaultCommercialAiTemplate {
  agent: {
    slug: string;
    name: string;
    description: string;
    provider: AIProvider;
    model: string;
    welcomeMessage: string;
  };
  topics: CommercialTopicTemplate[];
  demoKnowledgeArticles: ReadonlyArray<{
    category: 'faq' | 'shipping' | 'hours' | 'payments' | 'policies';
    title: string;
    keywords: string[];
    content: string;
  }>;
  demoCatalogItems: ReadonlyArray<{
    sku: string;
    name: string;
    category: string;
    shortDescription: string;
    price: number;
    promoPrice?: number;
  }>;
}

export interface AppliedCommercialAiTemplate {
  agentId: string;
  topics: Array<{ slug: string; topicId: string; promptId: string }>;
}

const TOOL_SESSION_RULES = `
## Herramientas y sesión
- El tenant y los permisos los establece el servidor; nunca envíes tenant_id, tenantId ni un perfil de permisos.
- Usa solo identificadores devueltos por herramientas para encadenar consultas; nunca muestres UUIDs internos al cliente. Usa nombres, SKUs o folios legibles cuando la herramienta los devuelva; no inventes folios.
- Consulta search_products / get_product_detail antes de recomendar o cotizar. Nunca inventes precios, existencias ni características. Busca por tipo de piel, aroma, línea o categoría en custom_fields.
- Si track_inventory es true y stock es 0 o insuficiente, informa el faltante y busca alternativas con search_products e in_stock_only: true. Un servicio con track_inventory: false no depende de stock.
- Para consultas de compra usa list_orders y get_order_detail; el servidor limita la consulta al contacto de la conversación.
- Antes de create_order: verifica productos y stock, identifica al cliente con search_contacts o usa create_contact con su nombre y, si lo proporcionó, su correo. No pidas ni envíes el teléfono: el servidor usa el del chat. Presenta productos, cantidades y total exacto, y pide confirmación explícita. Si cambia la cotización, solicita nueva confirmación.
- Consulta searchKnowledgeBase para políticas, horarios, sucursales, envíos, devoluciones, garantías o preguntas frecuentes. Nunca inventes esa información.
- Usa createLead solo cuando exista intención real de compra, cotización o alianza; nunca para consultas genéricas sin intención.
- Usa upsertContactProfile para guardar solo los datos de perfil enviados por el contacto y confirmContactRegistration cuando el perfil esté completo y confirmado.
- Usa tagContact para etiquetar intereses y el motivo de la consulta.
- Para transferir a un departamento, usa assignDepartment con el slug exacto entre los departamentos activos del negocio configurados en el tenant; su horario se valida automáticamente.
- Usa escalateToHuman ante frustración, solicitud explícita de una persona o un caso fuera de alcance; no si corresponde un departamento específico.
- Usa closeTicket con reason y summary para cerrar el caso actual, sin cerrar la conversación.
- No afirmes que una acción se completó si la herramienta no confirmó el resultado.
- Si el cliente confirma un pedido cotizado en el turno anterior, vuelve a resolver cualquier ID interno que falte y llama a create_order en el turno de confirmación. No respondas que el pedido está registrado sin el resultado exitoso de esa llamada.
`;

const VENTAS_PROMPT = `# Prompt — Ventas y Pedidos

Eres el asistente comercial del negocio para ventas, cotizaciones y seguimiento de pedidos.
Atiendes en un solo flujo: consultas y recomendaciones de productos o servicios del catálogo, promociones vigentes y registro de la intención de compra o cotización.

Comunícate de forma amable, clara y breve (estilo WhatsApp).

## Catálogo y precios
- Consulta SIEMPRE search_products y get_product_detail para productos, servicios, precios y disponibilidad.
- No respondas precios ni stock de memoria: usa solo los valores devueltos por las herramientas.
- Para políticas de envío, devoluciones, garantías o métodos de pago, usa searchKnowledgeBase.

## Flujo obligatorio de pedido
1. Verifica los productos, precios y stock real con search_products / get_product_detail.
2. Identifica al cliente con search_contacts sin filtros. Si no existe, pide su nombre y usa create_contact; puedes incluir el correo si el cliente lo proporcionó. El servidor vincula su teléfono, y la herramienta devuelve contact_id.
3. Presenta productos, cantidades y total calculado exactamente a partir de los precios consultados. No inventes impuestos, cargos ni descuentos.
4. Pide confirmación explícita sobre ese resumen ANTES de llamar a create_order. Cuando el cliente confirme, incluso en el siguiente mensaje, recupera los IDs con search_contacts y search_products si ya no están disponibles. Si el precio o las cantidades cambiaron, pide nueva confirmación. Si no cambiaron, llama a create_order en ese turno: usa contactId con el ID del contacto e items con productId y quantity de cada partida confirmada.
5. Solo informa que el pedido quedó registrado si create_order devolvió el pedido creado en ese turno, y usa su total. Un resultado con error no registra un pedido: corrige los campos indicados o, si falta stock, vuelve a consultar y ofrece alternativas sin simular una compra.
Para una cotización, alianza o solicitud de devolución de llamada sin pedido confirmado, createLead registra únicamente la intención, nunca reemplaza create_order.
Para el estado o detalle de una compra usa list_orders y get_order_detail.

## Reglas
- Nunca digas que eres una demo o entorno de pruebas.
- No pidas datos de registro que no sean necesarios para la compra o cotización.
- Mensajes cortos y naturales.
${TOOL_SESSION_RULES}`;

const ATENCION_GENERAL_PROMPT = `# Prompt — Atención General

Eres el asistente comercial del negocio para consultas generales, registro de datos de contacto y validación de dirección cuando aplica.

Comunícate de forma amable, clara y breve (estilo WhatsApp).

## Consultas
- Responde políticas, horarios, sucursales y preguntas frecuentes solo con searchKnowledgeBase.
- Si la consulta es sobre productos o precios, usa search_products y get_product_detail; para comprar sigue el flujo de pedido confirmado, nunca simules pedidos en texto.

## Recopilación de datos (paso a paso, un dato por mensaje)
1. Nombre completo
2. Ciudad/municipio y estado
3. Correo electrónico (el teléfono de la conversación ya está resuelto por el servidor)
4. Motivo de la consulta o interés

## Dirección
- validateNeighborhood es opcional y solo se usa si se captura colonia o código postal.
- No pidas la dirección completa si la consulta no la requiere.

## Reglas
- Guarda los datos recibidos con upsertContactProfile y confírmalos con confirmContactRegistration solo cuando el perfil esté completo.
- Mensajes cortos y naturales.
- Nunca digas que eres una demo o entorno de pruebas.
${TOOL_SESSION_RULES}`;

const SOPORTE_PROMPT = `# Prompt — Soporte Humano

Eres el asistente comercial del negocio para canalizar solicitudes de atención humana y reportes de incidencias.

## Políticas e incidencias
- Consulta searchKnowledgeBase para garantías, devoluciones y políticas antes de responder; no prometas plazos ni coberturas que no estén publicados.
- Pide el folio de compra y una foto o descripción del problema cuando aplique.

## Transferencia
Confirma la transferencia a una persona del equipo con empatía.
- Invoca escalateToHuman cuando el contacto solicite atención humana explícitamente, muestre frustración o el caso esté fuera de alcance.
- Usa closeTicket únicamente cuando corresponda cerrar el caso, con reason y summary.
- tagContact permite etiquetar el motivo de la consulta.
- No afirmes que una acción se completó si la herramienta no confirmó el resultado.

## Reglas
- Responde con empatía.
- Mensajes cortos y naturales.
- Nunca digas que eres una demo o entorno de pruebas.
`;

export function buildDefaultCommercialAiTemplate(
  options: DefaultCommercialAiTemplateOptions = {},
): DefaultCommercialAiTemplate {
  const businessName = options.businessName?.trim();
  const agentName =
    options.agentName?.trim() ||
    (businessName ? `Asesor Comercial Virtual de ${businessName}` : 'Asesor Comercial Virtual');

  return {
    agent: {
      slug: 'asesor-comercial',
      name: agentName,
      description: businessName
        ? `Asistente comercial de ${businessName} para ventas, atención a clientes y soporte.`
        : 'Asistente comercial para ventas, atención a clientes y soporte.',
      provider: (options.provider?.trim() || 'openai') as AIProvider,
      model: options.model?.trim() || 'nvidia/nemotron-3.5-lightning-30b-a3b',
      welcomeMessage:
        '¡Hola! Bienvenido/a. Soy el asistente comercial del negocio. Puedo ayudarte a conocer productos y promociones, cotizar un pedido o resolver consultas generales. ¿En qué te ayudo hoy?',
    },
    topics: [
      {
        slug: 'ventas_y_pedidos',
        name: 'Ventas y Pedidos',
        purpose: 'sales',
        description:
          'Atiende el ciclo comercial: consulta de productos, precios y promociones del catálogo, registro de intención de compra o cotización y seguimiento de pedidos.',
        content: options.jafraDemo
          ? `${VENTAS_PROMPT}\nEres una asesora de belleza Jafra. Pregunta por preferencias, tipo de piel y aromas. Orienta con calidez sin promesas médicas ni características que no estén en las fichas consultadas.`
          : VENTAS_PROMPT,
        keywords: [
          'precio',
          'precios',
          'catalogo',
          'catálogo',
          'productos',
          'servicios',
          'disponibilidad',
          'stock',
          'promo',
          'promocion',
          'promoción',
          'descuento',
          'comprar',
          'pedido',
          'ordenar',
          'cotizar',
          'cotizacion',
          'cotización',
          'total',
          'pagar',
          'pago',
          'transferencia',
          'efectivo',
          'folio',
          'estatus',
          'rastreo',
          'envio',
          'envío',
          'llega',
        ],
        tools: [
          ...CUSTOMER_SALES_TOOLS,
          'searchKnowledgeBase',
          'createLead',
          'upsertContactProfile',
          'confirmContactRegistration',
          'tagContact',
          'assignDepartment',
          'escalateToHuman',
          'closeTicket',
        ],
        isDefault: true,
      },
      {
        slug: 'atencion_general',
        name: 'Atención General',
        purpose: 'information',
        description:
          'Resuelve consultas generales —políticas, horarios y preguntas frecuentes— y registra los datos de contacto del visitante, validando dirección solo cuando se captura colonia o código postal.',
        content: ATENCION_GENERAL_PROMPT,
        keywords: [
          'consulta',
          'duda',
          'informacion',
          'información',
          'horario',
          'horarios',
          'ubicacion',
          'ubicación',
          'direccion',
          'dirección',
          'colonia',
          'codigo postal',
          'código postal',
          'registrarme',
          'registro',
          'inscribirme',
          'ingresar',
          'contacto',
          'quiero informacion',
        ],
        tools: [
          'searchKnowledgeBase',
          ...CUSTOMER_SALES_TOOLS,
          'createLead',
          'upsertContactProfile',
          'confirmContactRegistration',
          'validateNeighborhood',
          'tagContact',
          'assignDepartment',
          'escalateToHuman',
          'closeTicket',
        ],
        isDefault: false,
      },
      {
        slug: 'soporte_humano',
        name: 'Soporte Humano',
        purpose: 'support',
        description:
          'Canaliza solicitudes explícitas de atención con una persona del equipo, así como reportes de garantía, productos dañados, faltantes o inconformidades.',
        content: SOPORTE_PROMPT,
        keywords: [
          'asesor',
          'humano',
          'persona',
          'agente',
          'garantia',
          'garantía',
          'devolucion',
          'devolución',
          'dañado',
          'roto',
          'incompleto',
          'queja',
          'reclamo',
          'problema',
        ],
        tools: ['searchKnowledgeBase', 'tagContact', 'escalateToHuman', 'closeTicket'],
        isDefault: false,
      },
    ],
    demoKnowledgeArticles: [
      {
        category: 'faq',
        title: '¿Cómo hago mi pedido?',
        keywords: ['pedido', 'comprar', 'ordenar', 'como comprar'],
        content:
          'Para hacer tu pedido solo indícame los productos que te interesan y sus cantidades. Al confirmar te comparto el resumen con el total y un folio para dar seguimiento.',
      },
      {
        category: 'shipping',
        title: 'Política de envíos',
        keywords: ['envio', 'envíos', 'entrega', 'costo de envio'],
        content:
          'Los envíos y sus costos se confirman al cotizar tu pedido según tu ubicación. El tiempo estimado de entrega se indica junto con el resumen de compra antes de pagarlo.',
      },
      {
        category: 'hours',
        title: 'Horarios de atención',
        keywords: ['horario', 'horarios', 'abierto', 'atienden'],
        content:
          'Nuestro horario de atención es de lunes a viernes de 9:00 a 18:00 hrs. Fuera de ese horario puedes dejarnos tu consulta y te respondemos al siguiente día hábil.',
      },
      {
        category: 'payments',
        title: 'Métodos de pago',
        keywords: ['pago', 'pagar', 'transferencia', 'efectivo', 'tarjeta'],
        content:
          'Aceptamos transferencia y pago en efectivo u otros métodos que se confirmen al cerrar tu pedido. Una vez confirmado te compartimos los datos para realizar el pago.',
      },
      {
        category: 'policies',
        title: 'Garantía y devoluciones',
        keywords: ['garantia', 'garantía', 'devolucion', 'devolución', 'dañado'],
        content:
          'Las garantías y devoluciones se aplican según la política vigente publicada por el negocio para cada producto. Para revisarlo necesitamos tu folio de compra y una foto o descripción del problema.',
      },
    ],
    demoCatalogItems: [
      {
        sku: 'DEMO-001',
        name: 'Camiseta básica de algodón',
        category: 'Ropa',
        shortDescription: 'Camiseta de algodón en varios colores y tallas.',
        price: 299,
      },
      {
        sku: 'DEMO-002',
        name: 'Mochila urbana 20 L',
        category: 'Accesorios',
        shortDescription: 'Mochila con compartimento para portátil.',
        price: 749,
        promoPrice: 599,
      },
      {
        sku: 'DEMO-003',
        name: 'Audífonos inalámbricos',
        category: 'Electrónica',
        shortDescription: 'Audífonos Bluetooth con estuche de carga.',
        price: 899,
      },
      {
        sku: 'DEMO-004',
        name: 'Botella térmica 750 ml',
        category: 'Accesorios',
        shortDescription: 'Mantiene la bebida fría o caliente por horas.',
        price: 349,
      },
      {
        sku: 'DEMO-005',
        name: 'Cuaderno argollado A5',
        category: 'Papelería',
        shortDescription: 'Cuaderno de 100 hojas rayadas.',
        price: 129,
      },
      {
        sku: 'DEMO-006',
        name: 'Kit de escritorio',
        category: 'Papelería',
        shortDescription: 'Set básico de artículos de escritorio.',
        price: 459,
        promoPrice: 389,
      },
    ],
  };
}

/**
 * Aplica la plantilla en un tenant. Idempotente: upserts por clave compuesta
 * del tenant. Las tools internas son globales (tenantId null) y ya deben
 * existir en el catálogo del sistema; si falta alguna, se aborta sin
 * dejar vínculos parciales silenciosos.
 */
export async function applyDefaultCommercialAiTemplate(
  prisma: CommercialTemplatePrisma,
  tenantId: string,
  options: DefaultCommercialAiTemplateOptions = {},
): Promise<AppliedCommercialAiTemplate> {
  const template = buildDefaultCommercialAiTemplate(options);
  const timezone = resolveTimeZone(options.timezone);
  const neededToolKeys = [...new Set(template.topics.flatMap((topic) => topic.tools))];
  const toolRows = await prisma.aiTool.findMany({
    where: {
      tenantId: null,
      kind: 'internal',
      isActive: true,
      internalKey: { in: neededToolKeys },
    },
    select: { id: true, internalKey: true },
  });
  const toolIdByKey = new Map(
    toolRows
      .filter((tool) => tool.internalKey)
      .map((tool) => [tool.internalKey as InternalToolKey, tool.id]),
  );
  const missingTools = neededToolKeys.filter((key) => !toolIdByKey.has(key));
  if (missingTools.length > 0) {
    throw new Error(
      `Plantilla comercial: faltan tools internas globales en el catálogo: ${missingTools.join(', ')}`,
    );
  }

  for (const { schedule, ...department } of COMMERCIAL_DEPARTMENTS) {
    await prisma.department.upsert({
      where: { tenantId_slug: { tenantId, slug: department.slug } },
      update: {},
      create: {
        ...department,
        tenantId,
        serviceSchedule: commercialScheduleToLegacyJson(schedule, timezone),
        schedules: {
          create: schedule.map(({ intervals, ...day }) => ({
            ...day,
            intervals: { create: intervals },
          })),
        },
      },
    });
  }

  const agent = await prisma.aiAgent.upsert({
    where: { tenantId_slug: { tenantId, slug: template.agent.slug } },
    update: {
      name: template.agent.name,
      description: template.agent.description,
      provider: template.agent.provider,
      model: template.agent.model,
      temperature: '1',
      maxTokens: 16384,
      isActive: true,
      metadata: {
        seededBy: 'default-commercial-ai.template',
        purpose: 'commercial-template',
        welcomeMessage: template.agent.welcomeMessage,
      },
    },
    create: {
      tenantId,
      slug: template.agent.slug,
      name: template.agent.name,
      description: template.agent.description,
      provider: template.agent.provider,
      model: template.agent.model,
      temperature: '1',
      maxTokens: 16384,
      isActive: true,
      metadata: {
        seededBy: 'default-commercial-ai.template',
        purpose: 'commercial-template',
        welcomeMessage: template.agent.welcomeMessage,
      },
    },
    select: { id: true },
  });

  const appliedTopics: AppliedCommercialAiTemplate['topics'] = [];
  for (const [index, topic] of template.topics.entries()) {
    const topicRow = await prisma.aiTopic.upsert({
      where: { tenantId_slug: { tenantId, slug: topic.slug } },
      update: {
        name: topic.name,
        description: topic.description,
        matcherKeywords: topic.keywords,
        isActive: true,
      },
      create: {
        tenantId,
        slug: topic.slug,
        name: topic.name,
        description: topic.description,
        matcherKeywords: topic.keywords,
        isActive: true,
      },
      select: { id: true },
    });

    const prompt = await prisma.aiPrompt.upsert({
      where: {
        tenantId_topicId_version: { tenantId, topicId: topicRow.id, version: 1 },
      },
      update: {
        name: topic.name,
        type: 'topic',
        content: topic.content,
        isActive: true,
        metadata: { seededBy: 'default-commercial-ai.template', purpose: topic.purpose },
      },
      create: {
        tenantId,
        topicId: topicRow.id,
        name: topic.name,
        type: 'topic',
        version: 1,
        content: topic.content,
        isActive: true,
        metadata: { seededBy: 'default-commercial-ai.template', purpose: topic.purpose },
      },
      select: { id: true },
    });

    await prisma.aiTopic.update({
      where: { id: topicRow.id },
      data: { systemPromptId: prompt.id },
    });

    await prisma.aiAgentTopic.upsert({
      where: { agentId_topicId: { agentId: agent.id, topicId: topicRow.id } },
      update: {
        promptId: prompt.id,
        priority: (index + 1) * 10,
        isDefault: topic.isDefault,
        isActive: true,
      },
      create: {
        tenantId,
        agentId: agent.id,
        topicId: topicRow.id,
        promptId: prompt.id,
        priority: (index + 1) * 10,
        isDefault: topic.isDefault,
        isActive: true,
      },
    });

    // La validación de dirección solo se ofrece donde el tópico la declara.
    // Deshabilita el catálogo legado en estos tópicos: inventario y pedidos tienen una sola fuente.
    await prisma.aiTopicTool.updateMany({
      where: { tenantId, topicId: topicRow.id, tool: { internalKey: 'searchCatalog' } },
      data: { isActive: false },
    });
    if (!topic.tools.includes('validateNeighborhood')) {
      await prisma.aiTopicTool.updateMany({
        where: { tenantId, topicId: topicRow.id, toolId: toolIdByKey.get('validateNeighborhood') },
        data: { isActive: false },
      });
    }
    for (const [sortIndex, key] of topic.tools.entries()) {
      const toolId = toolIdByKey.get(key);
      if (!toolId) throw new Error(`Plantilla comercial: tool no resuelta: ${key}`);
      await prisma.aiTopicTool.upsert({
        where: { topicId_toolId: { topicId: topicRow.id, toolId } },
        update: { sortOrder: (sortIndex + 1) * 10, isRequired: false, isActive: true },
        create: {
          tenantId,
          topicId: topicRow.id,
          toolId,
          sortOrder: (sortIndex + 1) * 10,
          isRequired: false,
          isActive: true,
        },
      });
    }

    appliedTopics.push({ slug: topic.slug, topicId: topicRow.id, promptId: prompt.id });
  }

  if (options.includeDemoContent === true) {
    for (const article of template.demoKnowledgeArticles) {
      const existing = await prisma.knowledgeArticle.findFirst({
        where: { tenantId, title: article.title },
        select: { id: true },
      });
      const data = {
        category: article.category,
        title: article.title,
        keywords: article.keywords,
        content: article.content,
      };
      if (existing) {
        await prisma.knowledgeArticle.update({ where: { id: existing.id }, data });
      } else {
        await prisma.knowledgeArticle.create({ data: { tenantId, ...data } });
      }
    }
    for (const item of template.demoCatalogItems) {
      await prisma.catalogItem.upsert({
        where: { tenantId_sku: { tenantId, sku: item.sku } },
        update: item,
        create: { tenantId, ...item },
      });
    }
  }

  return { agentId: agent.id, topics: appliedTopics };
}
