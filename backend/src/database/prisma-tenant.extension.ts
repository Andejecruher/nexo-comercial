/**
 * Extensión Prisma de aislamiento multi-tenant (Paso 4).
 *
 * Se aplica con:
 *   const prisma = new PrismaClient().$extends(tenantIsolationExtension);
 *
 * Reglas:
 * - Modelos con tenant obligatorio (`TENANT_SCOPED_MODELS`): toda lectura /
 *   filtro inyecta `tenantId` del contexto; toda escritura inyecta o valida
 *   `tenantId`; cualquier `tenantId` explícito distinto lanza
 *   `TenantSecurityError` (`TENANT_ISOLATION_VIOLATION`).
 * - Modelos híbridos (`HYBRID_TENANT_MODELS` = `ai_tools`, `audit_logs`,
 *   `tenantId` nullable):
 *   - Lecturas ven los registros del tenant activo MÁS los globales
 *     (`tenantId = null`), nunca los de otro tenant.
 *   - Escrituras/actualizaciones solo pueden tocar registros del tenant activo;
 *     crear/editar registros globales (`null`) requiere `runAsSystem`.
 * - Modelos globales (Tenant, User, Role, Permission, Neighborhood,
 *   RefreshSession, RateLimitCounter, IdentityLockout, etc.) pasan sin cambios.
 * - Fail-closed: sin contexto activo (`runWithTenant`) ni bypass explícito
 *   (`runAsSystem`), toda operación sobre modelos con tenant lanza
 *   `TenantSecurityError` (`TENANT_CONTEXT_MISSING`).
 *
 * Conectada en el Paso 5 a `PrismaService` y `prismaClient`, junto con el
 * middleware de resolución de tenant en las rutas protegidas.
 */
import { Prisma } from '@prisma/client';
import { visibleAiTools } from './ai-tool-scope';
import { getTenantContext, TenantSecurityError, type TenantContext } from './tenant-context';

/**
 * Tablas operativas con `tenant_id NOT NULL`.
 */
export const TENANT_OPERATIONAL_MODELS = [
  'Contact',
  'Board',
  'BoardColumn',
  'BoardItem',
  'BoardItemHistory',
  'BoardFile',
  'BoardView',
  'Product',
  'Order',
  'OrderItem',
  'StockMovement',
  'ExportJob',
  'UserInvitation',
  'UserRole',
  'Citizen',
  'Conversation',
  'ConversationRead',
  'Message',
  'Attachment',
  'Tag',
  'CitizenTag',
  'ConversationMeta',
  'MessageStatus',
  'InboxEvent',
  'BatchWindow',
  'BatchWindowClaim',
  'OutboxEvent',
  'RealtimeOutboxEvent',
  'Notification',
  'WebhookEventLog',
  'Department',
  'Event',
  'EventRegistration',
  'EventCheckin',
  'Assignment',
  'CommunicationLine',
  'AiAgent',
  'AiTopic',
  'AiPrompt',
  'AiTopicTool',
  'AiAgentTopic',
  'AiRun',
  'NewsletterSubscriber',
  'Ticket',
  'TicketMessage',
  'AiToolCall',
  'AiTraceStep',
  'TemplateStatusEvent',
  'ManagedTemplate',
  'Campaign',
  'CampaignRecipient',
  'CampaignAttachment',
  'ConversationBulkJob',
  'ConversationBulkItem',
  'KnowledgeArticle',
  'CatalogItem',
  'CommercialLead',
  'WhatsAppSendReservation',
] as const;

/**
 * Tablas de administración de tenants con `tenant_id NOT NULL` (migraciones
 * 60/62). Se aíslan igual que las operativas; sus consultas de resolución de
 * membresía deben ejecutarse dentro de `runAsSystem`.
 */
export const TENANT_MANAGEMENT_MODELS = ['TenantMembership', 'TenantBranding'] as const;

/** Todos los modelos con `tenantId` obligatorio (52 operativos + 2 de gestión). */
export const TENANT_SCOPED_MODELS = [
  ...TENANT_OPERATIONAL_MODELS,
  ...TENANT_MANAGEMENT_MODELS,
] as const;

/** Modelos con `tenantId` nullable: registros del tenant + registros globales. */
export const HYBRID_TENANT_MODELS = ['AiTool', 'AuditLog'] as const;

const TENANT_SCOPED_SET = new Set<string>(TENANT_SCOPED_MODELS);
const HYBRID_SET = new Set<string>(HYBRID_TENANT_MODELS);

/** Campos JSON/opacos cuyo contenido no debe interpretarse como filtros de tenant. */
const OPAQUE_PAYLOAD_KEYS = new Set([
  'customFields',
  'metadata',
  'config',
  'payload',
  'inputSchema',
  'outputSchema',
  'externalHeaders',
  'variables',
]);

const READ_OPERATIONS = new Set([
  'findMany',
  'findFirst',
  'findUnique',
  'findFirstOrThrow',
  'findUniqueOrThrow',
  'count',
  'aggregate',
  'groupBy',
]);

const SUPPORTED_OPERATIONS = new Set([
  ...READ_OPERATIONS,
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'upsert',
]);

type ArgsRecord = Record<string, unknown>;

function isRecord(value: unknown): value is ArgsRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function violation(
  model: string,
  operation: string,
  activeTenantId: string,
  suppliedTenantId: unknown,
): TenantSecurityError {
  return new TenantSecurityError(
    `Cross-tenant ${operation} blocked on ${model}: active tenant does not match supplied tenantId`,
    'TENANT_ISOLATION_VIOLATION',
    403,
    {
      model,
      operation,
      activeTenantId,
      suppliedTenantId: suppliedTenantId === undefined ? 'undefined' : suppliedTenantId,
    },
  );
}

/**
 * Valida un valor explícito de `tenantId` (escalar, null o filtro Prisma
 * `{ equals, in, not }`) contra el predicado de valores permitidos.
 */
function validateTenantScalar(
  value: unknown,
  allowed: (value: string | null) => boolean,
  model: string,
  operation: string,
  tenantId: string,
): void {
  if (value === undefined) return;
  if (value === null) {
    if (!allowed(null)) throw violation(model, operation, tenantId, null);
    return;
  }
  if (typeof value === 'string') {
    if (!allowed(value)) throw violation(model, operation, tenantId, value);
    return;
  }
  throw violation(model, operation, tenantId, value);
}

function validateTenantValue(
  value: unknown,
  allowed: (value: string | null) => boolean,
  model: string,
  operation: string,
  tenantId: string,
): void {
  if (value === undefined) return;
  if (value === null || typeof value === 'string') {
    validateTenantScalar(value, allowed, model, operation, tenantId);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string' && item !== null) {
        throw violation(model, operation, tenantId, value);
      }
      validateTenantScalar(item, allowed, model, operation, tenantId);
    }
    return;
  }
  if (isRecord(value)) {
    let recognized = false;
    for (const [operator, operand] of Object.entries(value)) {
      if (operand === undefined) continue;
      if (operator === 'equals') {
        recognized = true;
        validateTenantScalar(operand, allowed, model, operation, tenantId);
      } else if (operator === 'in' || operator === 'notIn') {
        recognized = true;
        if (!Array.isArray(operand)) throw violation(model, operation, tenantId, value);
        validateTenantValue(operand, allowed, model, operation, tenantId);
      } else if (operator === 'not') {
        recognized = true;
        // `not: otherTenant` no es una restricción segura para inyectar.
        validateTenantScalar(operand, allowed, model, operation, tenantId);
      }
    }
    if (!recognized) throw violation(model, operation, tenantId, value);
    return;
  }
  throw violation(model, operation, tenantId, value);
}

/**
 * Recorre `where`/`data` buscando cualquier clave `tenantId` explícita y
 * valida que pertenezca al conjunto permitido. Se omiten payloads JSON opacos.
 */
function assertAllowedTenantValues(
  value: unknown,
  allowed: (value: string | null) => boolean,
  model: string,
  operation: string,
  tenantId: string,
): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      assertAllowedTenantValues(item, allowed, model, operation, tenantId);
    }
    return;
  }
  if (!isRecord(value)) return;

  for (const [key, child] of Object.entries(value)) {
    if (key === 'tenantId') {
      validateTenantValue(child, allowed, model, operation, tenantId);
      continue;
    }
    if (OPAQUE_PAYLOAD_KEYS.has(key)) continue;
    assertAllowedTenantValues(child, allowed, model, operation, tenantId);
  }
}

function assertNoForeignTenantValues(
  args: ArgsRecord,
  allowed: (value: string | null) => boolean,
  model: string,
  operation: string,
  tenantId: string,
): void {
  for (const field of ['where', 'data', 'create', 'update'] as const) {
    if (field in args) {
      assertAllowedTenantValues(args[field], allowed, model, operation, tenantId);
    }
  }
}

function mergeTenantWhere(where: unknown, tenantId: string): ArgsRecord {
  const base = isRecord(where) ? where : {};
  return { ...base, tenantId };
}

function mergeHybridReadWhere(model: string, where: unknown, tenantId: string): ArgsRecord {
  const base = isRecord(where) ? where : {};
  const scope =
    model === 'AiTool' ? visibleAiTools(tenantId) : { OR: [{ tenantId }, { tenantId: null }] };
  const existingAnd = base['AND'];
  const and = Array.isArray(existingAnd)
    ? [...existingAnd, scope]
    : existingAnd !== undefined
      ? [existingAnd, scope]
      : [scope];
  return { ...base, AND: and };
}

function assertNoInternalToolWrite(
  data: unknown,
  operation: string,
  tenantId: string,
): void {
  if (Array.isArray(data)) {
    for (const row of data) assertNoInternalToolWrite(row, operation, tenantId);
    return;
  }
  if (!isRecord(data)) return;
  const kind = data['kind'];
  if (kind === 'internal' || (isRecord(kind) && kind['set'] === 'internal')) {
    throw new TenantSecurityError(
      'Only the system catalog can write internal AI tools',
      'TENANT_ISOLATION_VIOLATION',
      403,
      { model: 'AiTool', operation, tenantId },
    );
  }
}

/**
 * Valida que una relación `tenant` en `data` no apunte a otro tenant.
 * Si se usa la relación checked (`tenant.connect`), el llamador debe referenciar
 * exactamente el tenant activo; no se inyecta el escalar para evitar mezclar
 * input checked + unchecked en Prisma.
 */
function assertTenantRelationMatches(
  relation: unknown,
  model: string,
  operation: string,
  tenantId: string,
): boolean {
  if (relation === undefined) return false;
  if (!isRecord(relation)) throw violation(model, operation, tenantId, relation);

  const connect = relation['connect'];
  if (isRecord(connect)) {
    if (connect['id'] !== tenantId) {
      throw violation(model, operation, tenantId, connect['id'] ?? connect);
    }
    return true;
  }
  const connectOrCreate = relation['connectOrCreate'];
  if (isRecord(connectOrCreate)) {
    const where = connectOrCreate['where'];
    if (!isRecord(where) || where['id'] !== tenantId) {
      throw violation(model, operation, tenantId, where);
    }
    return true;
  }
  // create/update/delete/disconnect sobre el tenant desde su propio contexto
  // no están permitidos: la gestión de tenants es de plataforma (runAsSystem).
  throw violation(model, operation, tenantId, relation);
}

function injectTenantIntoCreateData(
  data: unknown,
  model: string,
  operation: string,
  tenantId: string,
): unknown {
  if (Array.isArray(data)) {
    return data.map((item) => injectTenantIntoCreateData(item, model, operation, tenantId));
  }
  if (!isRecord(data)) return data;

  const hasTenantRelation = assertTenantRelationMatches(data['tenant'], model, operation, tenantId);
  if (data['tenantId'] !== undefined) return data;
  if (hasTenantRelation) return data;
  return { ...data, tenantId };
}

function scopeArgsForModel(
  model: string,
  operation: string,
  rawArgs: unknown,
  context: TenantContext,
): unknown {
  if (context.mode === 'system') return rawArgs;
  if (!SUPPORTED_OPERATIONS.has(operation)) {
    throw new TenantSecurityError(
      `Unsupported tenant-scoped operation ${model}.${operation}`,
      'TENANT_UNSUPPORTED_OPERATION',
      500,
      { model, operation },
    );
  }

  const tenantId = context.tenantId;
  const args: ArgsRecord = isRecord(rawArgs) ? { ...rawArgs } : {};
  const isHybrid = HYBRID_SET.has(model);
  const isRead = READ_OPERATIONS.has(operation);

  if (isHybrid && isRead) {
    // Lecturas híbridas: tenant activo + registros globales (tenantId null).
    assertNoForeignTenantValues(
      args,
      (value) => value === tenantId || value === null,
      model,
      operation,
      tenantId,
    );
    args['where'] = mergeHybridReadWhere(model, args['where'], tenantId);
    return args;
  }

  // Tenant-scoped (lecturas y escrituras) e híbridos en escritura: solo el
  // tenant activo. Cualquier valor distinto (incluido null en híbridos) falla.
  assertNoForeignTenantValues(args, (value) => value === tenantId, model, operation, tenantId);
  if (model === 'AiTool') {
    for (const field of ['data', 'create', 'update'] as const) {
      assertNoInternalToolWrite(args[field], operation, tenantId);
    }
  }

  if (operation === 'create' || operation === 'createMany' || operation === 'createManyAndReturn') {
    if ('data' in args) {
      args['data'] = injectTenantIntoCreateData(args['data'], model, operation, tenantId);
    }
    return args;
  }

  if (operation === 'upsert') {
    if ('create' in args) {
      args['create'] = injectTenantIntoCreateData(args['create'], model, operation, tenantId);
    }
    if (!('where' in args)) {
      args['where'] = { tenantId };
    } else {
      args['where'] = mergeTenantWhere(args['where'], tenantId);
    }
    return args;
  }

  if (
    isRead ||
    operation === 'update' ||
    operation === 'delete' ||
    operation === 'updateMany' ||
    operation === 'deleteMany'
  ) {
    args['where'] = mergeTenantWhere(args['where'], tenantId);
    return args;
  }

  throw new TenantSecurityError(
    `Unsupported tenant-scoped operation ${model}.${operation}`,
    'TENANT_UNSUPPORTED_OPERATION',
    500,
    { model, operation },
  );
}

/**
 * Transformación pura usada por la extensión y testeable aisladamente.
 * Exportada para pruebas unitarias/integración del alcance sin Prisma.
 */
export function applyTenantScopeToArgs(model: string, operation: string, args: unknown): unknown {
  const context = getTenantContext();
  if (context === undefined) {
    if (TENANT_SCOPED_SET.has(model) || HYBRID_SET.has(model)) {
      throw new TenantSecurityError(
        `No tenant context for ${model}.${operation} (use runWithTenant or runAsSystem)`,
        'TENANT_CONTEXT_MISSING',
        403,
        { model, operation },
      );
    }
    return args;
  }

  if (!TENANT_SCOPED_SET.has(model) && !HYBRID_SET.has(model)) {
    return args;
  }

  return scopeArgsForModel(model, operation, args, context);
}

/**
 * Extensión Prisma lista para conectar:
 *   const isolated = prisma.$extends(tenantIsolationExtension);
 */
export const tenantIsolationExtension = Prisma.defineExtension((client) =>
  client.$extends({
    name: 'tenant-isolation',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          const scopedArgs = model ? applyTenantScopeToArgs(model, operation, args) : args;
          return query(scopedArgs as unknown as typeof args);
        },
      },
    },
  }),
);
