import type { TenantContext } from '../services/tenants/tenant-context.service';
import { AppError } from '../utils/app-error';
import {
  TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG,
  TENANT_MESSAGING_READ_PERMISSION_SLUG,
  TENANT_MESSAGING_SEND_PERMISSION_SLUG,
} from './tenant-membership.repository';

/**
 * Authorized scope for the messaging repositories.
 *
 * Four mutually exclusive kinds are supported. There is intentionally no
 * optional `tenantId` fallback and no default scope: a repository cannot be
 * constructed without a scope, and every data method validates the scope at
 * runtime before touching Prisma.
 *
 *  - `tenant`: issued from a resolved `TenantContext` plus an access capability
 *    (`read`/`write`/`send`). It is the only scope a tenant HTTP handler may
 *    build. `send` is a write that additionally requires the outbound send
 *    permission instead of inferring it from the conversation-manage grant.
 *  - `verified-tenant`: issued by trusted server code that already resolved the
 *    tenant from a verified row (an inbound line, a queued event, a worker
 *    loading an owned record). Never built from request input.
 *  - `platform-historical`: explicit compatibility contract for legacy
 *    platform-guarded consumers. It only ever sees rows with `tenant_id IS NULL`.
 *  - `infrastructure`: routing/identity lookups that run before a tenant is
 *    known (line resolution). It cannot read or write tenant-owned data.
 */
export type MessagingAccess = 'read' | 'write' | 'send';

export interface TenantMessagingScope {
  kind: 'tenant';
  context: Extract<TenantContext, { kind: 'tenant' }>;
  access: MessagingAccess;
}

export interface VerifiedTenantMessagingScope {
  kind: 'verified-tenant';
  tenantId: string;
  operation: string;
  access: MessagingAccess;
}

export interface HistoricalPlatformMessagingScope {
  kind: 'platform-historical';
  operation: string;
  access: MessagingAccess;
}

export interface InfrastructureMessagingScope {
  kind: 'infrastructure';
  operation: string;
}

export type MessagingRepositoryScope =
  | TenantMessagingScope
  | VerifiedTenantMessagingScope
  | HistoricalPlatformMessagingScope
  | InfrastructureMessagingScope;

type ScopedMessagingKind = Exclude<MessagingRepositoryScope['kind'], 'infrastructure'>;

const MESSAGING_SCOPE_BRAND: unique symbol = Symbol('messaging.repository.scope');

type BrandedScope = { [MESSAGING_SCOPE_BRAND]?: true };

const TENANT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopeRequired(message = 'Messaging tenant scope is required'): AppError {
  return new AppError(message, 403, 'MESSAGING_SCOPE_REQUIRED');
}

function scopeDenied(message = 'Messaging scope denied'): AppError {
  return new AppError(message, 403, 'MESSAGING_SCOPE_DENIED');
}

function brand<T extends object>(scope: T): T {
  Object.defineProperty(scope, MESSAGING_SCOPE_BRAND, { value: true, enumerable: false });
  return scope;
}

function isBranded(scope: unknown): scope is MessagingRepositoryScope & BrandedScope {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    (scope as BrandedScope)[MESSAGING_SCOPE_BRAND] === true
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

/**
 * Runtime validation. TypeScript types are not a security boundary: a plain
 * object or JSON payload cannot impersonate a scope because only the factories
 * in this module attach the private brand.
 */
export function assertMessagingRepositoryScope(
  scope: unknown,
): asserts scope is MessagingRepositoryScope {
  if (!isBranded(scope)) throw scopeRequired();
  switch (scope.kind) {
    case 'tenant': {
      const context = scope.context as TenantContext | undefined;
      if (!context || context.kind !== 'tenant') throw scopeDenied();
      if (context.membershipStatus !== 'active') throw scopeDenied('Membership is not active');
      if (context.tenantStatus !== 'active') throw scopeDenied('Tenant is not active');
      assertTenantId(context.tenantId);
      if (!Array.isArray(context.permissions) || !context.permissions.includes(TENANT_MESSAGING_READ_PERMISSION_SLUG)) {
        throw scopeDenied('Messaging read permission is required');
      }
      if (scope.access === 'write' &&
          !context.permissions.includes(TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG)) {
        throw scopeDenied('Messaging write permission is required');
      }
      if (scope.access === 'send' &&
          !context.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)) {
        throw scopeDenied('Messaging send permission is required');
      }
      if (scope.access !== 'read' && scope.access !== 'write' && scope.access !== 'send') {
        throw scopeDenied();
      }
      return;
    }
    case 'verified-tenant': {
      assertTenantId(scope.tenantId);
      assertOperation(scope.operation);
      if (scope.access !== 'read' && scope.access !== 'write' && scope.access !== 'send') {
        throw scopeDenied();
      }
      return;
    }
    case 'platform-historical': {
      assertOperation(scope.operation);
      // Historical compatibility can never originate a send: outbound sends
      // must carry a tenant owner.
      if (scope.access !== 'read' && scope.access !== 'write') throw scopeDenied();
      return;
    }
    case 'infrastructure': {
      assertOperation(scope.operation);
      return;
    }
    default: {
      throw scopeDenied();
    }
  }
}

function requireScoped(scope: MessagingRepositoryScope): ScopedMessagingKind {
  assertMessagingRepositoryScope(scope);
  if (scope.kind === 'infrastructure') {
    throw scopeDenied('Infrastructure scope cannot access messaging records');
  }
  return scope.kind;
}

export function requireMessagingRead(scope: MessagingRepositoryScope): void {
  requireScoped(scope);
}

export function requireMessagingWrite(scope: MessagingRepositoryScope): void {
  requireScoped(scope);
  if (scope.kind === 'infrastructure' || (scope.access !== 'write' && scope.access !== 'send')) {
    throw scopeDenied('Write scope requires a write capability');
  }
}

export function requireInfrastructureScope(scope: MessagingRepositoryScope): void {
  assertMessagingRepositoryScope(scope);
  if (scope.kind !== 'infrastructure') {
    throw scopeDenied('Infrastructure scope is required for this operation');
  }
}

/**
 * Tenant id applied to reads/writes. `null` is the historical partition
 * (`tenant_id IS NULL`) and is never used as a fallback for a missing tenant.
 */
export function messagingScopeTenantId(scope: MessagingRepositoryScope): string | null {
  requireScoped(scope);
  if (scope.kind === 'tenant') return scope.context.tenantId;
  if (scope.kind === 'verified-tenant') return scope.tenantId;
  return null;
}

/** Tenant scope is merged last so caller filters can never override it. */
export function withMessagingScope<T extends object>(
  scope: MessagingRepositoryScope,
  where: T,
): T & { tenantId: string | null } {
  return { ...where, tenantId: messagingScopeTenantId(scope) };
}

export function tenantMessagingScope(
  context: TenantContext,
  access: MessagingAccess,
): TenantMessagingScope {
  if (context.kind !== 'tenant') throw scopeDenied('An active tenant context is required');
  if (!context.permissions.includes(TENANT_MESSAGING_READ_PERMISSION_SLUG)) {
    throw scopeDenied('Messaging read permission is required');
  }
  if (access === 'write' &&
      !context.permissions.includes(TENANT_CONVERSATIONS_MANAGE_PERMISSION_SLUG)) {
    throw scopeDenied('Messaging write permission is required');
  }
  if (access === 'send' &&
      !context.permissions.includes(TENANT_MESSAGING_SEND_PERMISSION_SLUG)) {
    throw scopeDenied('Messaging send permission is required');
  }
  if (access !== 'read' && access !== 'write' && access !== 'send') throw scopeDenied();
  const scope = brand<TenantMessagingScope>({ kind: 'tenant', context, access });
  assertMessagingRepositoryScope(scope);
  return scope;
}

export function verifiedTenantMessagingScope(
  tenantId: string,
  operation: string,
  access: MessagingAccess,
): VerifiedTenantMessagingScope {
  const scope: VerifiedTenantMessagingScope = {
    kind: 'verified-tenant',
    tenantId: assertTenantId(tenantId),
    operation: assertOperation(operation),
    access,
  };
  return brand(scope);
}

export function historicalPlatformMessagingScope(
  operation: string,
  access: MessagingAccess = 'read',
): HistoricalPlatformMessagingScope {
  const scope: HistoricalPlatformMessagingScope = {
    kind: 'platform-historical',
    operation: assertOperation(operation),
    access,
  };
  return brand(scope);
}

export function infrastructureMessagingScope(operation: string): InfrastructureMessagingScope {
  const scope: InfrastructureMessagingScope = {
    kind: 'infrastructure',
    operation: assertOperation(operation),
  };
  return brand(scope);
}
