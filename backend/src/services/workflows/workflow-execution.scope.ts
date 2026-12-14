import type { TenantContext } from '../tenants/tenant-context.service';
import { AppError } from '../../utils/app-error';
import {
  TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_RESUME_PERMISSION_SLUG,
  TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
} from '../../repositories/tenant-membership.repository';

/**
 * Phase 2.8D.2C - mandatory execution scope.
 *
 * A scope is an authority statement for one actor in one tenant, never a
 * snapshot of permissions to persist. Starting additionally requires the
 * `workflows_execution` capability (which already ANDs the global
 * TENANT_WORKFLOW_EXECUTION_ENABLED gate). Reads and cancellation keep working
 * when the operational gate is off: stopping or inspecting admitted work must
 * not depend on the module that admitted it.
 */
export type WorkflowExecutionAccess = 'start' | 'read' | 'cancel' | 'resume';

export interface TenantWorkflowExecutionScope {
  kind: 'tenant';
  tenantId: string;
  actorUserId: string;
  permissions: readonly string[];
  access: WorkflowExecutionAccess;
}

const BRAND = Symbol('WorkflowExecutionRepositoryScope');

interface Branded {
  readonly [BRAND]: true;
}

type BrandedScope = TenantWorkflowExecutionScope & Branded;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ACCESS_PERMISSION: Readonly<Record<WorkflowExecutionAccess, string>> = {
  start: TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
  read: TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
  cancel: TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
  resume: TENANT_WORKFLOWS_EXECUTION_RESUME_PERMISSION_SLUG,
};

function scopeRequired(): AppError {
  return new AppError('Workflow execution scope is required', 403, 'WORKFLOW_EXECUTION_SCOPE_REQUIRED');
}

function scopeDenied(message = 'Workflow execution access denied'): AppError {
  return new AppError(message, 403, 'WORKFLOW_EXECUTION_SCOPE_DENIED');
}

function capabilityDisabled(): AppError {
  return new AppError('Workflow execution is not enabled', 403, 'TENANT_CAPABILITY_DISABLED');
}

export function brandWorkflowExecutionScope(
  scope: TenantWorkflowExecutionScope,
): TenantWorkflowExecutionScope {
  if (!UUID_RE.test(scope.tenantId) || !UUID_RE.test(scope.actorUserId)) {
    throw scopeDenied('Workflow execution actor is invalid');
  }
  return { ...scope, [BRAND]: true } as BrandedScope;
}

export function assertWorkflowExecutionScope(scope: unknown): asserts scope is BrandedScope {
  if (
    typeof scope !== 'object' ||
    scope === null ||
    (scope as Record<symbol, unknown>)[BRAND] !== true
  ) {
    throw scopeRequired();
  }
  const candidate = scope as TenantWorkflowExecutionScope;
  if (candidate.kind !== 'tenant') throw scopeRequired();
  if (!UUID_RE.test(candidate.tenantId)) throw scopeDenied();
  if (!UUID_RE.test(candidate.actorUserId)) throw scopeDenied();
}

export function requireWorkflowExecutionAccess(
  scope: TenantWorkflowExecutionScope,
  access: WorkflowExecutionAccess,
): void {
  assertWorkflowExecutionScope(scope);
  // Reading is implied by starting or cancelling; the reverse is never true.
  const accepted =
    access === 'read'
      ? [
          TENANT_WORKFLOWS_EXECUTION_READ_PERMISSION_SLUG,
          TENANT_WORKFLOWS_EXECUTION_START_PERMISSION_SLUG,
          TENANT_WORKFLOWS_EXECUTION_CANCEL_PERMISSION_SLUG,
        ]
      : [ACCESS_PERMISSION[access]];
  if (!accepted.some((slug) => scope.permissions.includes(slug))) throw scopeDenied();
}

export function tenantWorkflowExecutionScope(
  context: TenantContext,
  access: WorkflowExecutionAccess,
): TenantWorkflowExecutionScope {
  if (context.kind !== 'tenant') throw scopeDenied('Active workspace required');
  // Starting and resuming continue execution: both require the operational
  // capability (which ANDs the global gate). Reads and cancellation do not.
  if ((access === 'start' || access === 'resume') && !context.capabilities.workflowsExecution) {
    throw capabilityDisabled();
  }
  const scope = brandWorkflowExecutionScope({
    kind: 'tenant',
    tenantId: context.tenantId,
    actorUserId: context.userId,
    permissions: Object.freeze([...context.permissions]),
    access,
  });
  requireWorkflowExecutionAccess(scope, access);
  return scope;
}
