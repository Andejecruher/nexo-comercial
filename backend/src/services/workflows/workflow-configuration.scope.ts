import type { TenantContext } from '../tenants/tenant-context.service';
import { AppError } from '../../utils/app-error';
import {
  TENANT_WORKFLOWS_CONFIGURATION_MANAGE_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_PUBLISH_PERMISSION_SLUG,
  TENANT_WORKFLOWS_CONFIGURATION_READ_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';

/**
 * Phase 2.8D.1C — mandatory configuration scope for workflow definitions and
 * versions.
 *
 * A scope is an ownership statement, never an execution grant. A definition or
 * version UUID never selects a row on its own: the repository merges the scope
 * predicate last, so a caller-supplied filter cannot widen it.
 *
 * There is no historical fallback. A tenant scope can only reach rows whose
 * `tenant_id` equals the resolved context. The infrastructure never has
 * commercial authority: no scope kind other than `tenant` exists.
 */
export type WorkflowConfigurationAccess = 'read' | 'write' | 'publish';

export interface TenantWorkflowConfigurationScope {
  kind: 'tenant';
  tenantId: string;
  actorUserId: string;
  permissions: readonly string[];
  access: WorkflowConfigurationAccess;
}

const BRAND = Symbol('WorkflowConfigurationRepositoryScope');

interface Branded {
  readonly [BRAND]: true;
}

type BrandedScope = TenantWorkflowConfigurationScope & Branded;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scopeRequired(): AppError {
  return new AppError(
    'Workflow configuration scope is required',
    403,
    'WORKFLOW_CONFIGURATION_SCOPE_REQUIRED',
  );
}

function scopeDenied(message = 'Workflow configuration access denied'): AppError {
  return new AppError(message, 403, 'WORKFLOW_CONFIGURATION_SCOPE_DENIED');
}

export function brandWorkflowScope(
  scope: TenantWorkflowConfigurationScope,
): TenantWorkflowConfigurationScope {
  if (!UUID_RE.test(scope.tenantId) || !UUID_RE.test(scope.actorUserId)) {
    throw scopeDenied('Workflow configuration actor is invalid');
  }
  return { ...scope, [BRAND]: true } as BrandedScope;
}

export function assertWorkflowConfigurationScope(
  scope: unknown,
): asserts scope is BrandedScope {
  if (
    typeof scope !== 'object' ||
    scope === null ||
    (scope as Record<symbol, unknown>)[BRAND] !== true
  ) {
    throw scopeRequired();
  }
  const candidate = scope as TenantWorkflowConfigurationScope;
  if (candidate.kind !== 'tenant') throw scopeRequired();
  if (!UUID_RE.test(candidate.tenantId)) throw scopeDenied();
  if (!UUID_RE.test(candidate.actorUserId)) throw scopeDenied();
}

const ACCESS_PERMISSION: Readonly<Record<WorkflowConfigurationAccess, string>> = {
  read: TENANT_WORKFLOWS_CONFIGURATION_READ_PERMISSION_SLUG,
  write: TENANT_WORKFLOWS_CONFIGURATION_MANAGE_PERMISSION_SLUG,
  publish: TENANT_WORKFLOWS_CONFIGURATION_PUBLISH_PERMISSION_SLUG,
};

/** Publishing validates and freezes a version: it demands its own permission. */
export function requireWorkflowAccess(
  scope: TenantWorkflowConfigurationScope,
  access: WorkflowConfigurationAccess,
): void {
  assertWorkflowConfigurationScope(scope);
  // Read is implied by manage/publish for the same tenant, never the reverse.
  const accepted =
    access === 'read'
      ? [
          TENANT_WORKFLOWS_CONFIGURATION_READ_PERMISSION_SLUG,
          TENANT_WORKFLOWS_CONFIGURATION_MANAGE_PERMISSION_SLUG,
          TENANT_WORKFLOWS_CONFIGURATION_PUBLISH_PERMISSION_SLUG,
        ]
      : [ACCESS_PERMISSION[access]];
  if (!accepted.some((slug) => scope.permissions.includes(slug))) throw scopeDenied();
}

/**
 * Builds a tenant workflow scope from an already authenticated TenantContext.
 *
 * `onboarding` contexts are rejected: a pending workspace has no authority over
 * workflow configuration.
 */
export function tenantWorkflowConfigurationScope(
  context: TenantContext,
  access: WorkflowConfigurationAccess,
): TenantWorkflowConfigurationScope {
  if (context.kind !== 'tenant') throw scopeDenied('Active workspace required');
  const scope = brandWorkflowScope({
    kind: 'tenant',
    tenantId: context.tenantId,
    actorUserId: context.userId,
    permissions: Object.freeze([...context.permissions]),
    access,
  });
  requireWorkflowAccess(scope, access);
  return scope;
}
