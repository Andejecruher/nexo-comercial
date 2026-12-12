import type { TenantContext } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';
import {
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_TICKETS_READ_PERMISSION_SLUG,
} from './tenant-membership.repository';

/**
 * Authorized scope for the ticket repositories and services.
 *
 * This follows the same contract as MessagingRepositoryScope and
 * CrmRepositoryScope: a branded, runtime-validated object with no optional
 * tenant id and no default. TypeScript alone is not the boundary.
 *
 *  - `tenant`: issued from a resolved TenantContext plus an explicit ticket
 *    access (`read`/`write`). It proves workspace membership AND ticket RBAC
 *    (`tenant.tickets.read`/`tenant.tickets.manage`); the `tickets` capability
 *    is enforced by the HTTP boundary and by internal producers, not here.
 *  - `verified-tenant`: issued by trusted server code that already resolved the
 *    tenant from a persisted row (verified inbound line, queued event, worker
 *    loading an owned record). Never built from request input.
 *  - `platform-historical`: explicit compatibility contract for legacy
 *    platform consumers. It only sees rows with tenant_id IS NULL.
 *  - `infrastructure`: routing/identity lookups before a tenant is known. It
 *    cannot read or write ticket records.
 */
export type TicketAccess = 'read' | 'write';

export interface TenantTicketScope {
  kind: 'tenant';
  context: Extract<TenantContext, { kind: 'tenant' }>;
  access: TicketAccess;
}

export interface VerifiedTenantTicketScope {
  kind: 'verified-tenant';
  tenantId: string;
  operation: string;
  access: TicketAccess;
}

export interface HistoricalPlatformTicketScope {
  kind: 'platform-historical';
  operation: string;
  access: TicketAccess;
}

export interface InfrastructureTicketScope {
  kind: 'infrastructure';
  operation: string;
}

export type TicketRepositoryScope =
  | TenantTicketScope
  | VerifiedTenantTicketScope
  | HistoricalPlatformTicketScope
  | InfrastructureTicketScope;

type ScopedTicketKind = Exclude<TicketRepositoryScope['kind'], 'infrastructure'>;

const TICKET_SCOPE_BRAND: unique symbol = Symbol('ticket.repository.scope');

type BrandedScope = { [TICKET_SCOPE_BRAND]?: true };

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopeRequired(message = 'Ticket tenant scope is required'): AppError {
  return new AppError(message, 403, 'TICKET_SCOPE_REQUIRED');
}

function scopeDenied(message = 'Ticket scope denied'): AppError {
  return new AppError(message, 403, 'TICKET_SCOPE_DENIED');
}

function brand<T extends object>(scope: T): T {
  Object.defineProperty(scope, TICKET_SCOPE_BRAND, { value: true, enumerable: false });
  return Object.freeze(scope);
}

function isBranded(scope: unknown): scope is TicketRepositoryScope & BrandedScope {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    Object.isFrozen(scope) &&
    (scope as BrandedScope)[TICKET_SCOPE_BRAND] === true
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

function assertAccess(access: unknown): TicketAccess {
  if (access !== 'read' && access !== 'write') throw scopeDenied();
  return access;
}

/**
 * A manage grant implies read for the same tenant: mutations perform internal
 * reads (reload after update, existence checks) with the same scope. The
 * reverse is never true: read never authorizes a write.
 */
function assertTenantTicketPermission(context: Extract<TenantContext, { kind: 'tenant' }>, access: TicketAccess): void {
  const permissions = Array.isArray(context.permissions) ? context.permissions : [];
  const canRead =
    permissions.includes(TENANT_TICKETS_READ_PERMISSION_SLUG) ||
    permissions.includes(TENANT_TICKETS_MANAGE_PERMISSION_SLUG);
  if (!canRead) throw scopeDenied('Ticket read permission is required');
  if (access === 'write' && !permissions.includes(TENANT_TICKETS_MANAGE_PERMISSION_SLUG)) {
    throw scopeDenied('Ticket manage permission is required');
  }
}

/** Runtime validation: a plain object or JSON payload cannot impersonate a scope. */
export function assertTicketRepositoryScope(
  scope: unknown,
): asserts scope is TicketRepositoryScope {
  if (!isBranded(scope)) throw scopeRequired();
  switch (scope.kind) {
    case 'tenant': {
      const context = scope.context as TenantContext | undefined;
      if (!context || context.kind !== 'tenant') throw scopeDenied();
      if (context.membershipStatus !== 'active') throw scopeDenied('Membership is not active');
      if (context.tenantStatus !== 'active') throw scopeDenied('Tenant is not active');
      assertTenantId(context.tenantId);
      assertAccess(scope.access);
      assertTenantTicketPermission(context, scope.access);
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

function requireScoped(scope: TicketRepositoryScope): ScopedTicketKind {
  assertTicketRepositoryScope(scope);
  if (scope.kind === 'infrastructure') {
    throw scopeDenied('Infrastructure scope cannot access ticket records');
  }
  return scope.kind;
}

export function requireTicketRead(scope: TicketRepositoryScope): void {
  requireScoped(scope);
}

export function requireTicketWrite(scope: TicketRepositoryScope): void {
  requireScoped(scope);
  if (!('access' in scope) || scope.access !== 'write') {
    throw scopeDenied('Write scope requires a write capability');
  }
}

export function requireInfrastructureScope(scope: TicketRepositoryScope): void {
  assertTicketRepositoryScope(scope);
  if (scope.kind !== 'infrastructure') {
    throw scopeDenied('Infrastructure scope is required for this operation');
  }
}

/**
 * Tenant id applied to reads/writes. `null` is the historical partition and is
 * never used as a fallback for a missing tenant.
 */
export function ticketScopeTenantId(scope: TicketRepositoryScope): string | null {
  requireScoped(scope);
  if (scope.kind === 'tenant') return scope.context.tenantId;
  if (scope.kind === 'verified-tenant') return scope.tenantId;
  return null;
}

/** Tenant scope is merged last so caller filters can never override it. */
export function withTicketScope<T extends object>(
  scope: TicketRepositoryScope,
  where: T,
): T & { tenantId: string | null } {
  return { ...where, tenantId: ticketScopeTenantId(scope) };
}

/** Relation filter for parent tables that carry their own tenant column. */
export function ticketParentFilter(scope: TicketRepositoryScope): { tenantId: string | null } {
  return { tenantId: ticketScopeTenantId(scope) };
}

export function tenantTicketScope(context: TenantContext, access: TicketAccess): TenantTicketScope {
  if (context.kind !== 'tenant') throw scopeDenied('An active tenant context is required');
  assertTenantTicketPermission(context, assertAccess(access));
  const scope: TenantTicketScope = { kind: 'tenant', context, access };
  const branded = brand(scope);
  assertTicketRepositoryScope(branded);
  return branded;
}

export function verifiedTenantTicketScope(
  tenantId: string,
  operation: string,
  access: TicketAccess,
): VerifiedTenantTicketScope {
  const scope: VerifiedTenantTicketScope = {
    kind: 'verified-tenant',
    tenantId: assertTenantId(tenantId),
    operation: assertOperation(operation),
    access: assertAccess(access),
  };
  return brand(scope);
}

export function historicalPlatformTicketScope(
  operation: string,
  access: TicketAccess = 'read',
): HistoricalPlatformTicketScope {
  const scope: HistoricalPlatformTicketScope = {
    kind: 'platform-historical',
    operation: assertOperation(operation),
    access: assertAccess(access),
  };
  return brand(scope);
}

export function infrastructureTicketScope(operation: string): InfrastructureTicketScope {
  const scope: InfrastructureTicketScope = {
    kind: 'infrastructure',
    operation: assertOperation(operation),
  };
  return brand(scope);
}
