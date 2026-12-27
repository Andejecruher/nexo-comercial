/**
 * Contexto de tenant por request/job (Paso 4 — aislamiento multi-tenant).
 *
 * Usa AsyncLocalStorage para propagar el tenant activo a través de toda la
 * cadena asíncrona (middlewares, servicios, repositorios y transacciones Prisma)
 * sin pasar el tenantId manualmente a cada función.
 *
 * Modos:
 * - `tenant`: contexto normal de una request/job. La extensión Prisma inyecta
 *   y valida `tenantId` en todas las operaciones sobre modelos con tenant.
 * - `system`: bypass explícito y auditable (`runAsSystem`) para tareas de
 *   plataforma (resolución de tenant en webhooks, cron jobs, migraciones).
 *   Cada invocación registra un evento estructurado `tenant.system_context`.
 *
 * Fail-closed: si no hay contexto activo, la extensión Prisma lanza un
 * `TenantSecurityError` (`TENANT_CONTEXT_MISSING`) en lugar de consultar sin
 * filtro.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from '../utils/app-error';
import { createStructuredLogger } from '../utils/structured-logger';

const log = createStructuredLogger('TenantContext');

export type TenantSecurityErrorCode =
  | 'TENANT_CONTEXT_MISSING'
  | 'PLATFORM_NO_TENANT'
  | 'TENANT_CONTEXT_CONFLICT'
  | 'TENANT_ACCESS_DENIED'
  | 'TENANT_ISOLATION_VIOLATION'
  | 'TENANT_REQUIRED'
  | 'TENANT_AMBIGUOUS'
  | 'TENANT_INVALID'
  | 'TENANT_UNSUPPORTED_OPERATION';

/**
 * Error de seguridad del aislamiento por tenant.
 * Extiende AppError para que el errorHandler global lo serialice con status/code.
 */
export class TenantSecurityError extends AppError {
  constructor(message: string, code: TenantSecurityErrorCode, statusCode = 403, details?: unknown) {
    super(message, statusCode, code, details);
    this.name = 'TenantSecurityError';
  }
}

export type TenantContext =
  | { mode: 'tenant'; tenantId: string }
  | { mode: 'system'; tenantId: null; reason: string };

const tenantContextStorage = new AsyncLocalStorage<TenantContext>();

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Ejecuta `fn` dentro de un contexto ALS.
 *
 * Si `fn` devuelve un thenable (p. ej. un `PrismaPromise`, que es lazy), lo
 * asimilamos a una Promise DENTRO del contexto: así la consulta se ejecuta
 * mientras el contexto sigue activo. Sin esto, `runWithTenant(T, () =>
 * prisma.x.findMany())` perdería el contexto antes de que Prisma ejecute la
 * query (el `await` externo adjunta el `.then` fuera del `als.run`).
 */
function runInContext<T>(context: TenantContext, fn: () => T): T {
  return tenantContextStorage.run(context, () => {
    const result = fn();
    if (isPromiseLike(result)) {
      return Promise.resolve(result) as unknown as T;
    }
    return result;
  });
}

/**
 * Ejecuta `fn` dentro de un contexto de tenant. Todas las operaciones Prisma
 * sobre modelos con tenant quedarán filtradas/inyectadas con `tenantId`.
 */
export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  if (typeof tenantId !== 'string' || tenantId.trim().length === 0) {
    throw new TenantSecurityError(
      'A non-empty tenantId is required to run with tenant context',
      'TENANT_INVALID',
      400,
    );
  }
  return runInContext({ mode: 'tenant', tenantId: tenantId.trim() }, fn);
}

/**
 * Ejecuta `fn` con bypass explícito del aislamiento (contexto de sistema).
 *
 * Debe usarse solo cuando no existe un tenant todavía o para tareas de
 * plataforma legítimas (ej. resolver el tenant de un webhook a partir de
 * `communication_lines`, cron jobs, provisión de tenants). El `reason` queda
 * registrado en el log estructurado para auditoría.
 */
export function runAsSystem<T>(fn: () => T, reason = 'unspecified'): T {
  const normalizedReason = reason.trim().length > 0 ? reason.trim() : 'unspecified';
  log('info', 'tenant.system_context', undefined, { reason: normalizedReason });
  return runInContext({ mode: 'system', tenantId: null, reason: normalizedReason }, fn);
}

/** Contexto activo (tenant o system), o `undefined` si no hay ninguno. */
export function getTenantContext(): TenantContext | undefined {
  return tenantContextStorage.getStore();
}

/** Tenant activo, o `null` si no hay contexto o estamos en modo sistema. */
export function getCurrentTenantId(): string | null {
  const context = tenantContextStorage.getStore();
  return context?.mode === 'tenant' ? context.tenantId : null;
}

/** Indica si la ejecución actual está en modo sistema (`runAsSystem`). */
export function isSystemContext(): boolean {
  return tenantContextStorage.getStore()?.mode === 'system';
}

/**
 * Devuelve el tenant activo o lanza `TENANT_CONTEXT_MISSING`.
 * Un contexto de sistema NO satisface `requireTenantId`: el código que necesita
 * un tenant concreto debe usar `runWithTenant` o pedir `runAsSystem` explícito.
 */
export function requireTenantId(): string {
  const context = tenantContextStorage.getStore();
  if (context?.mode !== 'tenant') {
    throw new TenantSecurityError(
      context?.mode === 'system'
        ? 'A tenant context is required (system context is active)'
        : 'A tenant context is required for this operation',
      context?.mode === 'system' ? 'PLATFORM_NO_TENANT' : 'TENANT_CONTEXT_MISSING',
    );
  }
  return context.tenantId;
}
