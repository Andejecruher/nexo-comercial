import type { TenantCapabilities } from './tenant-workspace-api';

/**
 * Navigation gating for the tenant workspace.
 *
 * This is a UI affordance only. It never replaces backend authorization: the
 * API still resolves TenantContext, membership, permission and capability on
 * every request. A hidden or disabled link is not an access control boundary.
 */

export type WorkspaceCapability = keyof TenantCapabilities;

export interface NavGate {
  requiredPermissions?: readonly string[];
  requiredRoles?: readonly string[];
  requiredCapabilities?: readonly WorkspaceCapability[];
  /** Module has no implemented screen or backend yet. */
  comingSoon?: boolean;
}

export interface NavGateContext {
  permissions: readonly string[];
  roles: readonly string[];
  capabilities: TenantCapabilities;
  /** A tenant context is selected and ready. */
  hasTenant: boolean;
}

export type NavAvailability = 'visible' | 'disabled' | 'hidden';

export function resolveNavAvailability(gate: NavGate, context: NavGateContext): NavAvailability {
  if (
    gate.requiredPermissions?.length &&
    !gate.requiredPermissions.some((permission) => context.permissions.includes(permission))
  ) {
    return 'hidden';
  }
  if (
    gate.requiredRoles?.length &&
    !gate.requiredRoles.some((role) => context.roles.includes(role))
  ) {
    return 'hidden';
  }
  if (gate.comingSoon) return 'disabled';
  // Capability gating applies only to a real tenant context. Without one there
  // is nothing to evaluate, so the permission result stands.
  if (context.hasTenant && gate.requiredCapabilities?.length) {
    if (gate.requiredCapabilities.some((capability) => !context.capabilities[capability])) {
      return 'disabled';
    }
  }
  return 'visible';
}

/** Explanation shown next to a disabled entry; undefined when it is available. */
export function navDisabledReason(gate: NavGate, context: NavGateContext): string | undefined {
  if (resolveNavAvailability(gate, context) !== 'disabled') return undefined;
  if (gate.comingSoon) return 'Módulo pendiente de implementación';
  return 'Módulo no habilitado para esta empresa';
}
