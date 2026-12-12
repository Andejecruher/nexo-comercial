import type { TenantContext } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';

/**
 * Authorized scope for template management and template media (Phase 2.6D).
 *
 * Same contract as CampaignRepositoryScope / TicketRepositoryScope: a branded,
 * frozen, runtime-validated object with no optional tenant id and no default.
 *
 *  - `tenant`: issued from a resolved TenantContext plus an explicit template
 *    access (`read`/`write`). The reserved permission slugs below are the 2.6E
 *    contract; they are NOT seeded, so a real membership cannot hold them yet.
 *  - `verified-tenant`: issued only by trusted server code that already
 *    resolved the tenant from a persisted row (conversation, campaign, worker).
 *    Never built from body, query, headers or worker payloads.
 *  - `platform-historical`: explicit compatibility contract for legacy
 *    platform routes. It only sees rows with tenant_id IS NULL.
 *  - `infrastructure`: routing/identity lookups before a tenant is known. It
 *    cannot read or write template records.
 */
export type TemplateAccess = 'read' | 'write';

/**
 * Template permission slugs. They live in the central tenant permission
 * catalogue and are re-exported here for the template scope contract.
 */
export {
  TENANT_TEMPLATES_READ_PERMISSION_SLUG,
  TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG,
} from './tenant-membership.repository';
import {
  TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG,
  TENANT_TEMPLATES_READ_PERMISSION_SLUG,
} from './tenant-membership.repository';

export interface TenantTemplateScope {
  kind: 'tenant';
  context: Extract<TenantContext, { kind: 'tenant' }>;
  access: TemplateAccess;
}

export interface VerifiedTenantTemplateScope {
  kind: 'verified-tenant';
  tenantId: string;
  operation: string;
  access: TemplateAccess;
}

export interface HistoricalPlatformTemplateScope {
  kind: 'platform-historical';
  operation: string;
  access: TemplateAccess;
}

export interface InfrastructureTemplateScope {
  kind: 'infrastructure';
  operation: string;
}

export type TemplateRepositoryScope =
  | TenantTemplateScope
  | VerifiedTenantTemplateScope
  | HistoricalPlatformTemplateScope
  | InfrastructureTemplateScope;

type ScopedTemplateKind = Exclude<TemplateRepositoryScope['kind'], 'infrastructure'>;

const TEMPLATE_SCOPE_BRAND: unique symbol = Symbol('template.repository.scope');

type BrandedScope = { [TEMPLATE_SCOPE_BRAND]?: true };

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopeRequired(message = 'Template tenant scope is required'): AppError {
  return new AppError(message, 403, 'TEMPLATE_SCOPE_REQUIRED');
}

function scopeDenied(message = 'Template scope denied'): AppError {
  return new AppError(message, 403, 'TEMPLATE_SCOPE_DENIED');
}

function brand<T extends object>(scope: T): T {
  Object.defineProperty(scope, TEMPLATE_SCOPE_BRAND, { value: true, enumerable: false });
  return Object.freeze(scope);
}

function isBranded(scope: unknown): scope is TemplateRepositoryScope & BrandedScope {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    Object.isFrozen(scope) &&
    (scope as BrandedScope)[TEMPLATE_SCOPE_BRAND] === true
  );
}

function assertOperation(operation: unknown): string {
  if (typeof operation !== 'string' || operation.trim().length === 0) throw scopeRequired();
  return operation.trim();
}

function assertTenantId(tenantId: unknown): string {
  if (typeof tenantId !== 'string' || !TENANT_ID_RE.test(tenantId)) throw scopeRequired();
  return tenantId;
}

function assertAccess(access: unknown): TemplateAccess {
  if (access !== 'read' && access !== 'write') throw scopeDenied();
  return access;
}

function assertTenantTemplatePermission(
  context: Extract<TenantContext, { kind: 'tenant' }>,
  access: TemplateAccess,
): void {
  const permissions = Array.isArray(context.permissions) ? context.permissions : [];
  const canRead =
    permissions.includes(TENANT_TEMPLATES_READ_PERMISSION_SLUG) ||
    permissions.includes(TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG);
  if (!canRead) throw scopeDenied('Template read permission is required');
  if (access === 'write' && !permissions.includes(TENANT_TEMPLATES_MANAGE_PERMISSION_SLUG)) {
    throw scopeDenied('Template manage permission is required');
  }
}

/** Runtime validation: a plain object or JSON payload cannot impersonate a scope. */
export function assertTemplateRepositoryScope(
  scope: unknown,
): asserts scope is TemplateRepositoryScope {
  if (!isBranded(scope)) throw scopeRequired();
  switch (scope.kind) {
    case 'tenant': {
      const context = scope.context as TenantContext | undefined;
      if (!context || context.kind !== 'tenant') throw scopeDenied();
      if (context.membershipStatus !== 'active') throw scopeDenied('Membership is not active');
      if (context.tenantStatus !== 'active') throw scopeDenied('Tenant is not active');
      assertTenantId(context.tenantId);
      assertAccess(scope.access);
      assertTenantTemplatePermission(context, scope.access);
      return;
    }
    case 'verified-tenant': {
      assertTenantId(scope.tenantId);
      assertOperation(scope.operation);
      assertAccess(scope.access);
      return;
    }
    case 'platform-historical': {
      assertOperation(scope.operation);
      assertAccess(scope.access);
      return;
    }
    case 'infrastructure': {
      assertOperation(scope.operation);
      return;
    }
    default:
      throw scopeDenied();
  }
}

function requireScoped(scope: TemplateRepositoryScope): ScopedTemplateKind {
  assertTemplateRepositoryScope(scope);
  if (scope.kind === 'infrastructure') {
    throw scopeDenied('Infrastructure scope cannot access template records');
  }
  return scope.kind;
}

export function requireTemplateRead(scope: TemplateRepositoryScope): void {
  requireScoped(scope);
}

export function requireTemplateWrite(scope: TemplateRepositoryScope): void {
  requireScoped(scope);
  if (!('access' in scope) || scope.access !== 'write') {
    throw scopeDenied('Write scope requires a write capability');
  }
}

/** True only for an explicit write scope; a read scope never persists. */
export function canWriteTemplateScope(scope: TemplateRepositoryScope): boolean {
  requireScoped(scope);
  return 'access' in scope && scope.access === 'write';
}

export function requireInfrastructureTemplateScope(scope: TemplateRepositoryScope): void {
  assertTemplateRepositoryScope(scope);
  if (scope.kind !== 'infrastructure') {
    throw scopeDenied('Infrastructure scope is required for this operation');
  }
}

/**
 * Tenant id applied to reads/writes. `null` is the historical partition and is
 * never used as a fallback for a missing tenant.
 */
export function templateScopeTenantId(scope: TemplateRepositoryScope): string | null {
  requireScoped(scope);
  if (scope.kind === 'tenant') return scope.context.tenantId;
  if (scope.kind === 'verified-tenant') return scope.tenantId;
  return null;
}

export function isPrivateTemplateScope(scope: TemplateRepositoryScope): boolean {
  return templateScopeTenantId(scope) !== null;
}

/** Tenant scope is merged last so caller filters can never override it. */
export function withTemplateScope<T extends object>(
  scope: TemplateRepositoryScope,
  where: T,
): T & { tenantId: string | null } {
  return { ...where, tenantId: templateScopeTenantId(scope) };
}

export function tenantTemplateScope(
  context: TenantContext,
  access: TemplateAccess,
): TenantTemplateScope {
  if (context.kind !== 'tenant') throw scopeDenied('An active tenant context is required');
  assertTenantTemplatePermission(context, assertAccess(access));
  const scope = brand({ kind: 'tenant', context, access } satisfies TenantTemplateScope);
  assertTemplateRepositoryScope(scope);
  return scope;
}

export function verifiedTenantTemplateScope(
  tenantId: string,
  operation: string,
  access: TemplateAccess,
): VerifiedTenantTemplateScope {
  return brand({
    kind: 'verified-tenant',
    tenantId: assertTenantId(tenantId),
    operation: assertOperation(operation),
    access: assertAccess(access),
  } satisfies VerifiedTenantTemplateScope);
}

export function historicalPlatformTemplateScope(
  operation: string,
  access: TemplateAccess = 'read',
): HistoricalPlatformTemplateScope {
  return brand({
    kind: 'platform-historical',
    operation: assertOperation(operation),
    access: assertAccess(access),
  } satisfies HistoricalPlatformTemplateScope);
}

export function infrastructureTemplateScope(operation: string): InfrastructureTemplateScope {
  return brand({
    kind: 'infrastructure',
    operation: assertOperation(operation),
  } satisfies InfrastructureTemplateScope);
}
