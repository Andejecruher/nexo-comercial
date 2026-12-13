import type { TenantContext } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';

/**
 * Authorized scope for the campaign repositories and services (Phase 2.6C).
 *
 * Same contract as TicketRepositoryScope, MessagingRepositoryScope and
 * CrmRepositoryScope: a branded, frozen, runtime-validated object with no
 * optional tenant id and no default. TypeScript alone is not the boundary.
 *
 *  - `tenant`: issued from a resolved TenantContext plus an explicit campaign
 *    access (`read`/`write`). The reserved permission slugs below are the
 *    2.6E contract; they are NOT seeded, so a real membership cannot hold them
 *    yet and this scope cannot be issued from an HTTP request until 2.6E.
 *  - `verified-tenant`: issued only by trusted server code that already
 *    resolved the tenant from a persisted row (queued job, internal worker,
 *    owned record). Never built from body, query, headers or worker payloads.
 *  - `platform-historical`: explicit compatibility contract for legacy
 *    platform consumers. It only sees rows with tenant_id IS NULL.
 *  - `infrastructure`: routing/identity lookups before a tenant is known. It
 *    cannot read or write campaign records.
 */
export type CampaignAccess = 'read' | 'write' | 'execute';

/**
 * Campaign permission slugs. They live in the central tenant permission
 * catalogue and are re-exported here for the campaign scope contract.
 */
export {
  TENANT_CAMPAIGNS_READ_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG,
} from './tenant-membership.repository';
import {
  TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG,
  TENANT_CAMPAIGNS_READ_PERMISSION_SLUG,
} from './tenant-membership.repository';

export interface TenantCampaignScope {
  kind: 'tenant';
  context: Extract<TenantContext, { kind: 'tenant' }>;
  access: CampaignAccess;
}

export interface VerifiedTenantCampaignScope {
  kind: 'verified-tenant';
  tenantId: string;
  operation: string;
  access: CampaignAccess;
}

export interface HistoricalPlatformCampaignScope {
  kind: 'platform-historical';
  operation: string;
  access: CampaignAccess;
}

export interface InfrastructureCampaignScope {
  kind: 'infrastructure';
  operation: string;
}

export type CampaignRepositoryScope =
  | TenantCampaignScope
  | VerifiedTenantCampaignScope
  | HistoricalPlatformCampaignScope
  | InfrastructureCampaignScope;

type ScopedCampaignKind = Exclude<CampaignRepositoryScope['kind'], 'infrastructure'>;

const CAMPAIGN_SCOPE_BRAND: unique symbol = Symbol('campaign.repository.scope');

type BrandedScope = { [CAMPAIGN_SCOPE_BRAND]?: true };

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopeRequired(message = 'Campaign tenant scope is required'): AppError {
  return new AppError(message, 403, 'CAMPAIGN_SCOPE_REQUIRED');
}

function scopeDenied(message = 'Campaign scope denied'): AppError {
  return new AppError(message, 403, 'CAMPAIGN_SCOPE_DENIED');
}

function brand<T extends object>(scope: T): T {
  Object.defineProperty(scope, CAMPAIGN_SCOPE_BRAND, { value: true, enumerable: false });
  return Object.freeze(scope);
}

function isBranded(scope: unknown): scope is CampaignRepositoryScope & BrandedScope {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    Object.isFrozen(scope) &&
    (scope as BrandedScope)[CAMPAIGN_SCOPE_BRAND] === true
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

function assertAccess(access: unknown): CampaignAccess {
  if (access !== 'read' && access !== 'write' && access !== 'execute') throw scopeDenied();
  return access;
}

/**
 * A manage grant implies read for the same tenant: mutations perform internal
 * reads (existence checks, reload after update) with the same scope. The
 * reverse is never true: read never authorizes a write.
 */
function assertTenantCampaignPermission(
  context: Extract<TenantContext, { kind: 'tenant' }>,
  access: CampaignAccess,
): void {
  const permissions = Array.isArray(context.permissions) ? context.permissions : [];
  if (access === 'execute') {
    // Execution is its own grant: manage/read never imply it and it never
    // substitutes for the messaging send permission checked by the service.
    if (!permissions.includes(TENANT_CAMPAIGNS_EXECUTE_PERMISSION_SLUG)) {
      throw scopeDenied('Campaign execute permission is required');
    }
    return;
  }
  const canRead =
    permissions.includes(TENANT_CAMPAIGNS_READ_PERMISSION_SLUG) ||
    permissions.includes(TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG);
  if (!canRead) throw scopeDenied('Campaign read permission is required');
  if (access === 'write' && !permissions.includes(TENANT_CAMPAIGNS_MANAGE_PERMISSION_SLUG)) {
    throw scopeDenied('Campaign manage permission is required');
  }
}

/** Runtime validation: a plain object or JSON payload cannot impersonate a scope. */
export function assertCampaignRepositoryScope(
  scope: unknown,
): asserts scope is CampaignRepositoryScope {
  if (!isBranded(scope)) throw scopeRequired();
  switch (scope.kind) {
    case 'tenant': {
      const context = scope.context as TenantContext | undefined;
      if (!context || context.kind !== 'tenant') throw scopeDenied();
      if (context.membershipStatus !== 'active') throw scopeDenied('Membership is not active');
      if (context.tenantStatus !== 'active') throw scopeDenied('Tenant is not active');
      assertTenantId(context.tenantId);
      assertAccess(scope.access);
      assertTenantCampaignPermission(context, scope.access);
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

function requireScoped(scope: CampaignRepositoryScope): ScopedCampaignKind {
  assertCampaignRepositoryScope(scope);
  if (scope.kind === 'infrastructure') {
    throw scopeDenied('Infrastructure scope cannot access campaign records');
  }
  return scope.kind;
}

export function requireCampaignRead(scope: CampaignRepositoryScope): void {
  const kind = requireScoped(scope);
  if ('access' in scope && scope.access === 'execute') {
    throw scopeDenied('Campaign read access is required');
  }
  void kind;
}

export function requireCampaignWrite(scope: CampaignRepositoryScope): void {
  requireScoped(scope);
  if (!('access' in scope) || scope.access !== 'write') {
    throw scopeDenied('Write scope requires a write capability');
  }
}

/** Execution is a separate grant: it is never implied by read or manage. */
export function requireCampaignExecute(scope: CampaignRepositoryScope): void {
  requireScoped(scope);
  if (!('access' in scope) || scope.access !== 'execute') {
    throw scopeDenied('Campaign execute scope is required');
  }
}

export function requireInfrastructureCampaignScope(scope: CampaignRepositoryScope): void {
  assertCampaignRepositoryScope(scope);
  if (scope.kind !== 'infrastructure') {
    throw scopeDenied('Infrastructure scope is required for this operation');
  }
}

/**
 * Tenant id applied to reads/writes. `null` is the historical partition and is
 * never used as a fallback for a missing tenant.
 */
export function campaignScopeTenantId(scope: CampaignRepositoryScope): string | null {
  requireScoped(scope);
  if (scope.kind === 'tenant') return scope.context.tenantId;
  if (scope.kind === 'verified-tenant') return scope.tenantId;
  return null;
}

/** True only for an explicit tenant scope; infrastructure and historical are false. */
export function isPrivateCampaignScope(scope: CampaignRepositoryScope): boolean {
  return campaignScopeTenantId(scope) !== null;
}

/** Tenant scope is merged last so caller filters can never override it. */
export function withCampaignScope<T extends object>(
  scope: CampaignRepositoryScope,
  where: T,
): T & { tenantId: string | null } {
  return { ...where, tenantId: campaignScopeTenantId(scope) };
}

/** Relation filter for child tables (recipients, attachments) without a tenant column. */
export function campaignParentFilter(scope: CampaignRepositoryScope): {
  tenantId: string | null;
} {
  return { tenantId: campaignScopeTenantId(scope) };
}

export function tenantCampaignScope(
  context: TenantContext,
  access: CampaignAccess,
): TenantCampaignScope {
  if (context.kind !== 'tenant') throw scopeDenied('An active tenant context is required');
  assertTenantCampaignPermission(context, assertAccess(access));
  const scope: TenantCampaignScope = { kind: 'tenant', context, access };
  const branded = brand(scope);
  assertCampaignRepositoryScope(branded);
  return branded;
}

export function verifiedTenantCampaignScope(
  tenantId: string,
  operation: string,
  access: CampaignAccess,
): VerifiedTenantCampaignScope {
  const scope: VerifiedTenantCampaignScope = {
    kind: 'verified-tenant',
    tenantId: assertTenantId(tenantId),
    operation: assertOperation(operation),
    access: assertAccess(access),
  };
  return brand(scope);
}

export function historicalPlatformCampaignScope(
  operation: string,
  access: CampaignAccess = 'read',
): HistoricalPlatformCampaignScope {
  const scope: HistoricalPlatformCampaignScope = {
    kind: 'platform-historical',
    operation: assertOperation(operation),
    access: assertAccess(access),
  };
  return brand(scope);
}

export function infrastructureCampaignScope(operation: string): InfrastructureCampaignScope {
  const scope: InfrastructureCampaignScope = {
    kind: 'infrastructure',
    operation: assertOperation(operation),
  };
  return brand(scope);
}
