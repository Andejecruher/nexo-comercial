import { assertObjectPath } from './object-path';

/**
 * Storage orphan inventory and safe compensation (Phase 2.7G).
 *
 * It is deliberately adapter-based: tests use a fake storage and no real
 * bucket is listed or modified. Deletion is conservative:
 *
 *  - only keys inside an allowed namespace are candidates;
 *  - protected (historical/public) prefixes are never deleted in this phase;
 *  - a referenced key is protected regardless of which tenant references it;
 *  - an upload in progress and an object younger than the minimum age are kept;
 *  - absence of a reference at listing time is NOT authorization to delete:
 *    references are refreshed immediately before each delete;
 *  - when the adapter exposes a generation precondition it is passed, so a
 *    concurrently replaced object is not deleted;
 *  - any uncertainty keeps the object and records the reason.
 */
export interface StorageInventoryObject {
  key: string;
  generation?: string;
  createdAt?: Date;
  sizeBytes?: number;
}

export interface StorageInventoryAdapter {
  list(prefix: string): Promise<StorageInventoryObject[]>;
  /** Preconditioned delete. Returns false when the object changed or vanished. */
  delete(key: string, precondition?: { generation?: string }): Promise<boolean>;
}

export type StorageOwnerType = 'attachment' | 'campaign_attachment' | 'export' | 'tenant_logo';

export interface StorageObjectReference {
  key: string;
  ownerType: StorageOwnerType;
  ownerId: string;
  tenantId: string | null;
  createdAt: Date;
}

export interface OrphanPolicy {
  /** Object-name namespaces this cleaner may ever consider. */
  allowedPrefixes: readonly string[];
  /** Historical/public namespaces: never deleted in this phase. */
  protectedPrefixes: readonly string[];
  minAgeMs: number;
  batchSize: number;
}

export type OrphanClassification =
  | 'referenced'
  | 'protected_namespace'
  | 'invalid_namespace'
  | 'in_flight'
  | 'too_new'
  | 'no_age_evidence'
  | 'orphan_eligible';

export interface OrphanInventoryEntry {
  key: string;
  classification: OrphanClassification;
  generation?: string;
  ageMs?: number;
  reason: string;
}

export interface OrphanCleanupReport {
  dryRun: boolean;
  scanned: number;
  eligible: number;
  deleted: number;
  entries: OrphanInventoryEntry[];
  errors: string[];
}

export interface OrphanCleanupInput {
  prefix: string;
  references: readonly StorageObjectReference[];
  inFlightKeys?: ReadonlySet<string>;
  dryRun: boolean;
  /** Re-reads persisted references right before each deletion. */
  refreshReferences?: () => Promise<readonly StorageObjectReference[]>;
}

function classify(
  object: StorageInventoryObject,
  references: ReadonlySet<string>,
  inFlight: ReadonlySet<string>,
  policy: OrphanPolicy,
  now: Date,
): OrphanInventoryEntry {
  try {
    assertObjectPath(object.key);
  } catch {
    return { key: object.key, classification: 'invalid_namespace', reason: 'object_name_invalid' };
  }
  if (policy.protectedPrefixes.some((prefix) => object.key.startsWith(prefix))) {
    return {
      key: object.key,
      classification: 'protected_namespace',
      generation: object.generation,
      reason: 'historical_or_public_namespace',
    };
  }
  if (!policy.allowedPrefixes.some((prefix) => object.key.startsWith(prefix))) {
    return {
      key: object.key,
      classification: 'invalid_namespace',
      generation: object.generation,
      reason: 'namespace_not_allowed',
    };
  }
  if (references.has(object.key)) {
    return {
      key: object.key,
      classification: 'referenced',
      generation: object.generation,
      reason: 'persisted_reference',
    };
  }
  if (inFlight.has(object.key)) {
    return {
      key: object.key,
      classification: 'in_flight',
      generation: object.generation,
      reason: 'upload_in_progress',
    };
  }
  if (!object.createdAt) {
    return {
      key: object.key,
      classification: 'no_age_evidence',
      generation: object.generation,
      reason: 'age_unknown',
    };
  }
  const ageMs = Math.max(0, now.getTime() - object.createdAt.getTime());
  if (ageMs < policy.minAgeMs) {
    return {
      key: object.key,
      classification: 'too_new',
      generation: object.generation,
      ageMs,
      reason: 'below_min_age',
    };
  }
  return {
    key: object.key,
    classification: 'orphan_eligible',
    generation: object.generation,
    ageMs,
    reason: 'no_reference_after_min_age',
  };
}

export class OrphanObjectCleanupService {
  constructor(
    private readonly storage: StorageInventoryAdapter,
    private readonly policy: OrphanPolicy,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async cleanup(input: OrphanCleanupInput): Promise<OrphanCleanupReport> {
    const report: OrphanCleanupReport = {
      dryRun: input.dryRun,
      scanned: 0,
      eligible: 0,
      deleted: 0,
      entries: [],
      errors: [],
    };
    let objects: StorageInventoryObject[];
    try {
      objects = await this.storage.list(input.prefix);
    } catch (error: unknown) {
      report.errors.push(error instanceof Error ? error.name : 'UnknownError');
      return report;
    }
    const now = this.now();
    const references = new Set(input.references.map((reference) => reference.key));
    const inFlight = input.inFlightKeys ?? new Set<string>();
    report.scanned = objects.length;
    report.entries = objects.map((object) =>
      classify(object, references, inFlight, this.policy, now),
    );
    const candidates = report.entries.filter(
      (entry) => entry.classification === 'orphan_eligible',
    );
    report.eligible = candidates.length;
    if (input.dryRun) return report;

    for (const candidate of candidates.slice(0, this.policy.batchSize)) {
      try {
        const fresh = input.refreshReferences
          ? new Set((await input.refreshReferences()).map((reference) => reference.key))
          : references;
        if (fresh.has(candidate.key)) {
          candidate.classification = 'referenced';
          candidate.reason = 'reference_appeared_before_delete';
          continue;
        }
        const deleted = await this.storage.delete(
          candidate.key,
          candidate.generation ? { generation: candidate.generation } : undefined,
        );
        if (deleted) {
          report.deleted += 1;
        } else {
          candidate.reason = 'precondition_failed_or_object_replaced';
          report.errors.push(`${candidate.key}:precondition_failed`);
        }
      } catch (error: unknown) {
        report.errors.push(
          `${candidate.key}:${error instanceof Error ? error.name : 'UnknownError'}`,
        );
      }
    }
    return report;
  }
}
