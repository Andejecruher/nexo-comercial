import type { TenantContext } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';
import {
  TENANT_CRM_READ_PERMISSION_SLUG,
  TENANT_CRM_WRITE_PERMISSION_SLUG,
} from './tenant-membership.repository';

export type TenantCrmPermission =
  | typeof TENANT_CRM_READ_PERMISSION_SLUG
  | typeof TENANT_CRM_WRITE_PERMISSION_SLUG;

export interface TenantCrmScope {
  kind: 'tenant';
  context: Extract<TenantContext, { kind: 'tenant' }>;
  permission: TenantCrmPermission;
}

/**
 * Explicit compatibility contract for already platform-guarded legacy paths and
 * trusted historical workers. It never comes from an Owner TenantContext.
 */
export interface HistoricalPlatformCrmScope {
  kind: 'platform-historical';
  operation: string;
}

/**
 * Server-derived tenant scope. It is created only from trusted data that was
 * already bound to a tenant by the platform (a verified inbound line, a queued
 * event, or a worker loading an owned row). It must NEVER be built from request
 * input: HTTP handlers must use `tenantCrmScope` so membership and permission
 * checks run first.
 */
export interface VerifiedTenantCrmScope {
  kind: 'verified-tenant';
  tenantId: string;
  operation: string;
}

export type CrmRepositoryScope =
  | TenantCrmScope
  | HistoricalPlatformCrmScope
  | VerifiedTenantCrmScope;

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopeRequired(): AppError {
  return new AppError('CRM tenant scope is required', 403, 'CRM_TENANT_SCOPE_REQUIRED');
}

/**
 * A write grant implies read for the same tenant: mutating services perform
 * internal reads (uniqueness checks, reload after update) with the same scope.
 * The reverse is never true.
 */
function authorizes(granted: TenantCrmPermission, required: TenantCrmPermission): boolean {
  return (
    granted === required ||
    (granted === TENANT_CRM_WRITE_PERMISSION_SLUG && required === TENANT_CRM_READ_PERMISSION_SLUG)
  );
}

export function tenantCrmScope(
  context: TenantContext,
  permission: TenantCrmPermission,
): TenantCrmScope {
  if (context.kind !== 'tenant' || !context.permissions.includes(permission)) {
    throw new AppError('CRM permission denied', 403, 'CRM_PERMISSION_DENIED');
  }
  return { kind: 'tenant', context, permission };
}

export function historicalPlatformCrmScope(operation: string): HistoricalPlatformCrmScope {
  if (operation.trim().length === 0) throw scopeRequired();
  return { kind: 'platform-historical', operation };
}

export function verifiedTenantCrmScope(
  tenantId: string,
  operation: string,
): VerifiedTenantCrmScope {
  if (typeof tenantId !== 'string' || !TENANT_ID_RE.test(tenantId)) throw scopeRequired();
  if (operation.trim().length === 0) throw scopeRequired();
  return { kind: 'verified-tenant', tenantId, operation };
}

export function crmScopeTenantId(
  scope: CrmRepositoryScope,
  permission: TenantCrmPermission,
): string | null {
  if (scope === undefined || scope === null) throw scopeRequired();
  if (scope.kind === 'platform-historical') {
    if (typeof scope.operation !== 'string' || scope.operation.trim().length === 0) {
      throw scopeRequired();
    }
    return null;
  }
  if (scope.kind === 'verified-tenant') {
    if (typeof scope.tenantId !== 'string' || !TENANT_ID_RE.test(scope.tenantId)) {
      throw scopeRequired();
    }
    return scope.tenantId;
  }
  if (scope.kind !== 'tenant' || !authorizes(scope.permission, permission)) {
    throw new AppError('CRM permission denied', 403, 'CRM_PERMISSION_DENIED');
  }
  if (
    scope.context.kind !== 'tenant' ||
    !(
      scope.context.permissions.includes(permission) ||
      (permission === TENANT_CRM_READ_PERMISSION_SLUG &&
        scope.context.permissions.includes(TENANT_CRM_WRITE_PERMISSION_SLUG))
    )
  ) {
    throw new AppError('CRM permission denied', 403, 'CRM_PERMISSION_DENIED');
  }
  return scope.context.tenantId;
}

/**
 * Tenant scope is merged last so caller filters can never override it.
 * Historical compatibility is restricted to unassigned rows, never all tenants.
 */
export function withCrmScope<T extends object>(
  scope: CrmRepositoryScope,
  permission: TenantCrmPermission,
  where: T,
): T & { tenantId: string | null } {
  return { ...where, tenantId: crmScopeTenantId(scope, permission) };
}
