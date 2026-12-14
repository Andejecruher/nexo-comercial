import type { AiConfigurationOwnerScope } from '@prisma/client';
import type { TenantContext } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';
import {
  TENANT_AI_CONFIGURATION_MANAGE_PERMISSION_SLUG,
  TENANT_AI_CONFIGURATION_READ_PERMISSION_SLUG,
} from './tenant-membership.repository';

/**
 * Mandatory context for every AI configuration read or write (Phase 2.8B).
 *
 * There is no default scope and no fallback: a repository call without one of
 * these values is rejected. The scope is an ownership statement, never an
 * execution grant: it does not authorize running an agent or a tool.
 */
export type AiConfigurationAccess = 'read' | 'write';

export interface TenantAiConfigurationScope {
  kind: 'tenant';
  context: Extract<TenantContext, { kind: 'tenant' }>;
  access: AiConfigurationAccess;
}

/**
 * Explicit contract for the legacy platform surface and historical workers.
 * It can only reach rows in the historical partition (tenant_id NULL), never a
 * tenant configuration and never a platform catalogue row.
 */
export interface PlatformHistoricalAiConfigurationScope {
  kind: 'platform-historical';
  operation: string;
  access: AiConfigurationAccess;
}

/**
 * Reusable platform definitions. No HTTP surface creates them in 2.8B and
 * membership in the catalogue never authorizes execution.
 */
export interface PlatformCatalogAiConfigurationScope {
  kind: 'platform-catalog';
  operation: string;
  access: 'read' | 'admin';
}

export type AiConfigurationRepositoryScope =
  | TenantAiConfigurationScope
  | PlatformHistoricalAiConfigurationScope
  | PlatformCatalogAiConfigurationScope;

const BRAND = Symbol('AiConfigurationRepositoryScope');

interface Branded {
  readonly [BRAND]: true;
}

type BrandedScope = AiConfigurationRepositoryScope & Branded;

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopeRequired(): AppError {
  return new AppError(
    'AI configuration scope is required',
    403,
    'AI_CONFIGURATION_SCOPE_REQUIRED',
  );
}

function scopeDenied(message = 'AI configuration access denied'): AppError {
  return new AppError(message, 403, 'AI_CONFIGURATION_SCOPE_DENIED');
}

function brand<T extends AiConfigurationRepositoryScope>(scope: T): T & Branded {
  return { ...scope, [BRAND]: true } as T & Branded;
}

function isBranded(scope: unknown): scope is BrandedScope {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    (scope as Record<symbol, unknown>)[BRAND] === true
  );
}

function assertAccess(access: unknown): asserts access is AiConfigurationAccess {
  if (access !== 'read' && access !== 'write') throw scopeDenied('Invalid AI configuration access');
}

export function tenantAiConfigurationScope(
  context: TenantContext,
  access: AiConfigurationAccess,
): TenantAiConfigurationScope {
  assertAccess(access);
  if (context.kind !== 'tenant') throw scopeDenied('An active tenant context is required');
  if (context.membershipStatus !== 'active' || context.tenantStatus !== 'active') {
    throw scopeDenied('Workspace access denied');
  }
  const required =
    access === 'write'
      ? TENANT_AI_CONFIGURATION_MANAGE_PERMISSION_SLUG
      : TENANT_AI_CONFIGURATION_READ_PERMISSION_SLUG;
  const granted =
    context.permissions.includes(required) ||
    (access === 'read' &&
      context.permissions.includes(TENANT_AI_CONFIGURATION_MANAGE_PERMISSION_SLUG));
  if (!granted) throw scopeDenied('AI configuration permission denied');
  return brand({ kind: 'tenant', context, access });
}

export function platformHistoricalAiConfigurationScope(
  operation: string,
  access: AiConfigurationAccess,
): PlatformHistoricalAiConfigurationScope {
  if (operation.trim().length === 0) throw scopeRequired();
  assertAccess(access);
  return brand({ kind: 'platform-historical', operation, access });
}

export function platformCatalogAiConfigurationScope(
  operation: string,
  access: 'read' | 'admin',
): PlatformCatalogAiConfigurationScope {
  if (operation.trim().length === 0) throw scopeRequired();
  if (access !== 'read' && access !== 'admin') throw scopeDenied('Invalid catalogue access');
  return brand({ kind: 'platform-catalog', operation, access });
}

/**
 * Runtime validation: a plain object or JSON payload cannot impersonate a
 * scope because only the factories above attach the private brand.
 */
export function assertAiConfigurationScope(
  scope: unknown,
): asserts scope is AiConfigurationRepositoryScope {
  if (!isBranded(scope)) throw scopeRequired();
  switch (scope.kind) {
    case 'tenant': {
      const context = scope.context as TenantContext | undefined;
      if (!context || context.kind !== 'tenant') throw scopeDenied();
      if (context.membershipStatus !== 'active') throw scopeDenied('Membership is not active');
      if (context.tenantStatus !== 'active') throw scopeDenied('Tenant is not active');
      if (typeof context.tenantId !== 'string' || !TENANT_ID_RE.test(context.tenantId)) {
        throw scopeDenied();
      }
      assertAccess(scope.access);
      const required =
        scope.access === 'write'
          ? TENANT_AI_CONFIGURATION_MANAGE_PERMISSION_SLUG
          : TENANT_AI_CONFIGURATION_READ_PERMISSION_SLUG;
      if (!context.permissions.includes(required)) throw scopeDenied();
      return;
    }
    case 'platform-historical': {
      if (typeof scope.operation !== 'string' || scope.operation.trim().length === 0) {
        throw scopeRequired();
      }
      assertAccess(scope.access);
      return;
    }
    case 'platform-catalog': {
      if (typeof scope.operation !== 'string' || scope.operation.trim().length === 0) {
        throw scopeRequired();
      }
      if (scope.access !== 'read' && scope.access !== 'admin') throw scopeDenied();
      return;
    }
    default:
      throw scopeDenied();
  }
}

export function requireAiConfigurationWrite(scope: AiConfigurationRepositoryScope): void {
  assertAiConfigurationScope(scope);
  if (scope.kind === 'platform-catalog') {
    if (scope.access !== 'admin') throw scopeDenied('Catalogue write requires admin access');
    return;
  }
  if (scope.access !== 'write') throw scopeDenied('Write scope requires write access');
}

export interface AiConfigurationOwnerFilter {
  ownerScope: AiConfigurationOwnerScope;
  tenantId: string | null;
}

/** Authoritative owner filter. It is always merged last into a where clause. */
export function aiConfigurationOwnerFilter(
  scope: AiConfigurationRepositoryScope,
): AiConfigurationOwnerFilter {
  assertAiConfigurationScope(scope);
  switch (scope.kind) {
    case 'tenant':
      return { ownerScope: 'tenant', tenantId: scope.context.tenantId };
    case 'platform-historical':
      return { ownerScope: 'platform_historical', tenantId: null };
    case 'platform-catalog':
      return { ownerScope: 'platform_catalog', tenantId: null };
    default:
      throw scopeDenied();
  }
}

/**
 * Tenant scope is merged last so caller filters can never override it.
 */
export function withAiConfigurationOwner<T extends object>(
  scope: AiConfigurationRepositoryScope,
  where: T,
): T & AiConfigurationOwnerFilter {
  return { ...where, ...aiConfigurationOwnerFilter(scope) };
}

/** Write payload owner fields. A caller can never provide them. */
export function aiConfigurationOwnerData(
  scope: AiConfigurationRepositoryScope,
): AiConfigurationOwnerFilter {
  return aiConfigurationOwnerFilter(scope);
}
