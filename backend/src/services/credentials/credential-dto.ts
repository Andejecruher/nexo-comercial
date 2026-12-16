/**
 * Phase 2.8F.1 - credential metadata DTOs.
 *
 * These DTOs are the only shape an HTTP/controller or a model-facing surface may
 * receive. They deliberately omit the external reference, the backend version,
 * any secret value and any authentication header.
 */

import type { CredentialOwnerScopeKey, CredentialPurposeKey } from './credential-catalog';
import type { CredentialVersionState } from '@prisma/client';

export interface CredentialVersionMetadataDto {
  readonly version: number;
  readonly state: CredentialVersionState;
  readonly activatedAt: string | null;
  readonly revokedAt: string | null;
}

export interface CredentialReferenceDto {
  readonly id: string;
  readonly ownerScope: CredentialOwnerScopeKey;
  readonly tenantId: string | null;
  readonly lineId: string | null;
  readonly providerId: string;
  readonly purpose: CredentialPurposeKey;
  readonly credentialKind: string;
  readonly activeVersion: CredentialVersionMetadataDto | null;
}

export function toCredentialReferenceDto(input: {
  id: string;
  ownerScope: CredentialOwnerScopeKey;
  tenantId: string | null;
  lineId: string | null;
  providerId: string;
  purpose: CredentialPurposeKey;
  credentialKind: string;
  activeVersion: {
    version: number;
    state: CredentialVersionState;
    activatedAt: Date | null;
    revokedAt: Date | null;
  } | null;
}): CredentialReferenceDto {
  return {
    id: input.id,
    ownerScope: input.ownerScope,
    tenantId: input.tenantId,
    lineId: input.lineId,
    providerId: input.providerId,
    purpose: input.purpose,
    credentialKind: input.credentialKind,
    activeVersion: input.activeVersion
      ? {
          version: input.activeVersion.version,
          state: input.activeVersion.state,
          activatedAt: input.activeVersion.activatedAt?.toISOString() ?? null,
          revokedAt: input.activeVersion.revokedAt?.toISOString() ?? null,
        }
      : null,
  };
}
