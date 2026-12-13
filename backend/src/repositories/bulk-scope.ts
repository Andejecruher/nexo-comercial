import type { TenantContext } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';
import {
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
  TENANT_MESSAGING_SEND_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
  TENANT_TICKETS_READ_PERMISSION_SLUG,
  TENANT_WORKSPACE_PERMISSION_SLUG,
} from './tenant-membership.repository';

/**
 * Authorized scope for the conversation bulk repositories and worker.
 *
 * Same contract as MessagingRepositoryScope, CrmRepositoryScope,
 * TicketRepositoryScope and CampaignRepositoryScope: a branded, runtime
 * validated object with no optional tenant id and no default.
 *
 *  - `tenant`: issued from a resolved TenantContext. `read` requires a domain
 *    read permission (messaging or tickets); `execute` requires at least one
 *    operation permission. The operation-specific permission and capability
 *    are re-checked by the service/worker, never inferred from the scope.
 *  - `verified-tenant`: issued by the worker after re-reading persisted
 *    authority (job owner, membership, user, tenant). Never built from request
 *    input.
 *  - `platform-historical`: explicit compatibility contract for legacy
 *    platform consumers. It only sees jobs with tenant_id IS NULL.
 *  - `infrastructure`: claim/lease maintenance before a tenant is known. It
 *    cannot read bulk payloads or results.
 *
 * A bulk scope never grants access to messages, tickets, campaigns, templates
 * or CRM records. Those services still require their own domain scope.
 */
export type BulkAccess = 'read' | 'execute';

export interface TenantBulkScope {
  kind: 'tenant';
  context: Extract<TenantContext, { kind: 'tenant' }>;
  access: BulkAccess;
}

export interface VerifiedTenantBulkScope {
  kind: 'verified-tenant';
  tenantId: string;
  operation: string;
  access: BulkAccess;
}

export interface HistoricalPlatformBulkScope {
  kind: 'platform-historical';
  operation: string;
  access: BulkAccess;
}

export interface InfrastructureBulkScope {
  kind: 'infrastructure';
  operation: string;
}

export type ConversationBulkRepositoryScope =
  | TenantBulkScope
  | VerifiedTenantBulkScope
  | HistoricalPlatformBulkScope
  | InfrastructureBulkScope;

type ScopedBulkKind = Exclude<ConversationBulkRepositoryScope['kind'], 'infrastructure'>;

const BULK_SCOPE_BRAND: unique symbol = Symbol('conversation.bulk.repository.scope');

type BrandedScope = { [BULK_SCOPE_BRAND]?: true };

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopeRequired(message = 'Bulk tenant scope is required'): AppError {
  return new AppError(message, 403, 'BULK_SCOPE_REQUIRED');
}

function scopeDenied(message = 'Bulk scope denied'): AppError {
  return new AppError(message, 403, 'BULK_SCOPE_DENIED');
}

function brand<T extends object>(scope: T): T {
  Object.defineProperty(scope, BULK_SCOPE_BRAND, { value: true, enumerable: false });
  return Object.freeze(scope);
}

function isBranded(scope: unknown): scope is ConversationBulkRepositoryScope & BrandedScope {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    Object.isFrozen(scope) &&
    (scope as BrandedScope)[BULK_SCOPE_BRAND] === true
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

function assertAccess(access: unknown): BulkAccess {
  if (access !== 'read' && access !== 'execute') throw scopeDenied();
  return access;
}

const READ_PERMISSIONS = [
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
  TENANT_TICKETS_READ_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
] as const;

const EXECUTE_PERMISSIONS = [
  TENANT_MESSAGING_SEND_PERMISSION_SLUG,
  TENANT_TICKETS_MANAGE_PERMISSION_SLUG,
] as const;

function assertTenantBulkPermission(
  context: Extract<TenantContext, { kind: 'tenant' }>,
  access: BulkAccess,
): void {
  const permissions = Array.isArray(context.permissions) ? context.permissions : [];
  const accepted = access === 'read' ? READ_PERMISSIONS : EXECUTE_PERMISSIONS;
  if (!accepted.some((slug) => permissions.includes(slug))) {
    throw scopeDenied(
      access === 'read' ? 'Bulk read permission is required' : 'Bulk execute permission is required',
    );
  }
}

/** Runtime validation: a plain object or JSON payload cannot impersonate a scope. */
export function assertBulkRepositoryScope(
  scope: unknown,
): asserts scope is ConversationBulkRepositoryScope {
  if (!isBranded(scope)) throw scopeRequired();
  switch (scope.kind) {
    case 'tenant': {
      const context = scope.context as TenantContext | undefined;
      if (!context || context.kind !== 'tenant') throw scopeDenied();
      if (context.membershipStatus !== 'active') throw scopeDenied('Membership is not active');
      if (context.tenantStatus !== 'active') throw scopeDenied('Tenant is not active');
      if (!context.permissions.includes(TENANT_WORKSPACE_PERMISSION_SLUG)) {
        throw scopeDenied('Workspace read permission is required');
      }
      assertTenantId(context.tenantId);
      assertAccess(scope.access);
      assertTenantBulkPermission(context, scope.access);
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

function requireScoped(scope: ConversationBulkRepositoryScope): ScopedBulkKind {
  assertBulkRepositoryScope(scope);
  if (scope.kind === 'infrastructure') {
    throw scopeDenied('Infrastructure scope cannot access bulk records');
  }
  return scope.kind;
}

export function requireBulkRead(scope: ConversationBulkRepositoryScope): void {
  requireScoped(scope);
}

export function requireBulkExecute(scope: ConversationBulkRepositoryScope): void {
  requireScoped(scope);
  if (!('access' in scope) || scope.access !== 'execute') {
    throw scopeDenied('Execute scope requires an execute capability');
  }
}

export function requireBulkInfrastructure(scope: ConversationBulkRepositoryScope): void {
  assertBulkRepositoryScope(scope);
  if (scope.kind !== 'infrastructure') {
    throw scopeDenied('Infrastructure scope is required for this operation');
  }
}

/**
 * Tenant id applied to reads/writes. `null` is the historical partition and is
 * never used as a fallback for a missing tenant.
 */
export function bulkScopeTenantId(scope: ConversationBulkRepositoryScope): string | null {
  requireScoped(scope);
  if (scope.kind === 'tenant') return scope.context.tenantId;
  if (scope.kind === 'verified-tenant') return scope.tenantId;
  return null;
}

/** Tenant scope is merged last so caller filters can never override it. */
export function withBulkScope<T extends object>(
  scope: ConversationBulkRepositoryScope,
  where: T,
): T & { tenantId: string | null } {
  return { ...where, tenantId: bulkScopeTenantId(scope) };
}

export function tenantBulkScope(
  context: TenantContext,
  access: BulkAccess,
): TenantBulkScope {
  if (context.kind !== 'tenant') throw scopeDenied('An active tenant context is required');
  assertTenantBulkPermission(context, assertAccess(access));
  const scope: TenantBulkScope = { kind: 'tenant', context, access };
  const branded = brand(scope);
  assertBulkRepositoryScope(branded);
  return branded;
}

export function verifiedTenantBulkScope(
  tenantId: string,
  operation: string,
  access: BulkAccess,
): VerifiedTenantBulkScope {
  const scope: VerifiedTenantBulkScope = {
    kind: 'verified-tenant',
    tenantId: assertTenantId(tenantId),
    operation: assertOperation(operation),
    access: assertAccess(access),
  };
  return brand(scope);
}

export function historicalPlatformBulkScope(
  operation: string,
  access: BulkAccess = 'read',
): HistoricalPlatformBulkScope {
  const scope: HistoricalPlatformBulkScope = {
    kind: 'platform-historical',
    operation: assertOperation(operation),
    access: assertAccess(access),
  };
  return brand(scope);
}

export function infrastructureBulkScope(operation: string): InfrastructureBulkScope {
  const scope: InfrastructureBulkScope = {
    kind: 'infrastructure',
    operation: assertOperation(operation),
  };
  return brand(scope);
}
