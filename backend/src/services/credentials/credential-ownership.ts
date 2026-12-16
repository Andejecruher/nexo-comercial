/**
 * Phase 2.8F.1 - explicit credential ownership.
 *
 * Ownership is a tagged union, never an optional tenant id: "no tenant" and
 * "tenant unknown" must not be representable by the same value. The owner is
 * part of every lookup key, and a lookup never tries a second scope.
 */

import { CredentialOwnerScope } from '@prisma/client';
import type { CredentialOwnerScopeKey } from './credential-catalog';

export const HISTORICAL_OWNER = 'platform';

export type CredentialOwner =
  | { readonly scope: 'platform' }
  | { readonly scope: 'tenant'; readonly tenantId: string }
  | { readonly scope: 'line'; readonly tenantId: string; readonly lineId: string };

export interface CredentialOwnerColumns {
  readonly ownerScope: CredentialOwnerScope;
  readonly tenantId: string | null;
  readonly lineId: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/**
 * Validates a runtime value that claims to be an owner. A malformed owner is a
 * denial, not a reason to fall back to another scope.
 */
export function parseCredentialOwner(value: unknown): CredentialOwner | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  switch (record.scope) {
    case 'platform':
      return { scope: 'platform' };
    case 'tenant':
      return typeof record.tenantId === 'string' && isUuid(record.tenantId)
        ? { scope: 'tenant', tenantId: record.tenantId }
        : null;
    case 'line':
      return typeof record.tenantId === 'string' &&
        isUuid(record.tenantId) &&
        typeof record.lineId === 'string' &&
        isUuid(record.lineId)
        ? { scope: 'line', tenantId: record.tenantId, lineId: record.lineId }
        : null;
    default:
      return null;
  }
}

export function ownerScopeKey(owner: CredentialOwner): CredentialOwnerScopeKey {
  return owner.scope;
}

export function ownerColumns(owner: CredentialOwner): CredentialOwnerColumns {
  switch (owner.scope) {
    case 'platform':
      return {
        ownerScope: CredentialOwnerScope.platform,
        tenantId: null,
        lineId: null,
      };
    case 'tenant':
      return {
        ownerScope: CredentialOwnerScope.tenant,
        tenantId: owner.tenantId,
        lineId: null,
      };
    case 'line':
      return {
        ownerScope: CredentialOwnerScope.line,
        tenantId: owner.tenantId,
        lineId: owner.lineId,
      };
  }
}

/** Stable, non-secret key used in logs and cache keys. */
export function ownerKey(owner: CredentialOwner): string {
  switch (owner.scope) {
    case 'platform':
      return 'platform';
    case 'tenant':
      return `tenant:${owner.tenantId}`;
    case 'line':
      return `line:${owner.tenantId}:${owner.lineId}`;
  }
}

/**
 * Two owners are equal only when the scope and every dimension match. A tenant
 * owner never equals a line owner even if the tenant id is the same.
 */
export function ownersEqual(a: CredentialOwner, b: CredentialOwner): boolean {
  if (a.scope !== b.scope) return false;
  if (a.scope === 'platform') return true;
  if (a.scope === 'tenant') return b.scope === 'tenant' && a.tenantId === b.tenantId;
  return b.scope === 'line' && a.tenantId === b.tenantId && a.lineId === b.lineId;
}

/** A resource binding must agree with the owner; it never widens it. */
export function ownerBindsResource(
  owner: CredentialOwner,
  resource: { kind: string; id: string } | undefined,
): boolean {
  if (resource === undefined) return true;
  switch (owner.scope) {
    case 'platform':
      return false;
    case 'tenant':
      return resource.kind === 'tenant' && resource.id === owner.tenantId;
    case 'line':
      return (
        (resource.kind === 'communication_line' && resource.id === owner.lineId) ||
        (resource.kind === 'tenant' && resource.id === owner.tenantId)
      );
  }
}
