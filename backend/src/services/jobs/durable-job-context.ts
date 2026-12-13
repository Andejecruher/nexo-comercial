import { z } from 'zod';

/**
 * Phase 2.7B.2 — durable execution context.
 *
 * A durable job context describes *where a job came from* and *who owns it*.
 * It is deliberately NOT an authorization token: every consumer must still
 * revalidate the domain permission, capability and resource state before
 * producing an effect. The runtime brand only proves the object was built by
 * one of the factories in this module; it grants nothing by itself.
 *
 * Rules:
 *   - discriminated union, validated at runtime with strict schemas
 *   - frozen objects with a private symbol brand
 *   - no historical default, no optional tenant used as authorization
 *   - no construction by casting JSON: reconstruction goes through a factory
 *   - infrastructure has a closed operation catalog, never commercial powers
 */

const DURABLE_JOB_CONTEXT_BRAND: unique symbol = Symbol('nexo.durable-job-context');

export const JOB_CONTEXT_KINDS = [
  'user',
  'provider',
  'infrastructure',
  'historical',
] as const;
export type JobContextKind = (typeof JOB_CONTEXT_KINDS)[number];

/**
 * Closed catalog of internal operations. A new operation must be added here
 * explicitly and must never imply a commercial domain effect.
 */
export const INFRASTRUCTURE_OPERATIONS = [
  'claim_job',
  'recover_lease',
  'publish_event',
  'retention',
  'reconcile',
] as const;
export type InfrastructureOperation = (typeof INFRASTRUCTURE_OPERATIONS)[number];

export const INFRASTRUCTURE_OPERATION_SET: ReadonlySet<InfrastructureOperation> = new Set(
  INFRASTRUCTURE_OPERATIONS,
);

interface JobContextBase {
  readonly [DURABLE_JOB_CONTEXT_BRAND]: true;
  readonly jobId: string;
  readonly jobType: string;
  readonly correlationId: string;
  readonly authorizedAt: string;
  readonly resourceId?: string;
}

export interface UserJobContext extends JobContextBase {
  readonly kind: 'user';
  readonly ownerTenantId: string;
  readonly actorUserId: string;
  readonly membershipId: string;
  readonly operation: string;
}

export interface ProviderJobContext extends JobContextBase {
  readonly kind: 'provider';
  /** Verified owner line tenant. Null only for a historical legacy line. */
  readonly ownerTenantId: string | null;
  readonly communicationLineId: string | null;
  readonly providerIdentity: string;
  readonly eventType: string;
}

export interface InfrastructureJobContext extends JobContextBase {
  readonly kind: 'infrastructure';
  readonly ownerTenantId: null;
  readonly operation: InfrastructureOperation;
}

export interface HistoricalJobContext extends JobContextBase {
  readonly kind: 'historical';
  readonly ownerTenantId: null;
  readonly scope: 'platform_historical';
}

export type DurableJobContext =
  | UserJobContext
  | ProviderJobContext
  | InfrastructureJobContext
  | HistoricalJobContext;

const uuid = z.string().uuid();
const nonEmpty = z.string().trim().min(1).max(255);
const isoDate = z.string().datetime({ offset: true });

const baseShape = {
  jobId: nonEmpty,
  jobType: nonEmpty,
  correlationId: nonEmpty,
  authorizedAt: isoDate,
  resourceId: uuid.optional(),
};

const userSchema = z
  .object({
    ...baseShape,
    kind: z.literal('user'),
    ownerTenantId: uuid,
    actorUserId: uuid,
    membershipId: uuid,
    operation: nonEmpty,
  })
  .strict();

const providerSchema = z
  .object({
    ...baseShape,
    kind: z.literal('provider'),
    ownerTenantId: uuid.nullable(),
    communicationLineId: uuid.nullable(),
    providerIdentity: nonEmpty,
    eventType: nonEmpty,
  })
  .strict();

const infrastructureSchema = z
  .object({
    ...baseShape,
    kind: z.literal('infrastructure'),
    ownerTenantId: z.null(),
    operation: z.enum(INFRASTRUCTURE_OPERATIONS),
  })
  .strict();

const historicalSchema = z
  .object({
    ...baseShape,
    kind: z.literal('historical'),
    ownerTenantId: z.null(),
    scope: z.literal('platform_historical'),
  })
  .strict();

const durableJobContextSchema = z.discriminatedUnion('kind', [
  userSchema,
  providerSchema,
  infrastructureSchema,
  historicalSchema,
]);

export type DurableJobContextInput = z.input<typeof durableJobContextSchema>;

function freeze<T extends object>(value: T): T {
  Object.freeze(value);
  return value;
}

function build<T extends DurableJobContext>(parsed: Omit<T, typeof DURABLE_JOB_CONTEXT_BRAND>): T {
  // The brand is added AFTER validation, from a symbol the caller cannot forge.
  // It is non-enumerable so spreads/serialization cannot carry it to a copy.
  const value = { ...parsed } as T;
  Object.defineProperty(value, DURABLE_JOB_CONTEXT_BRAND, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return freeze(value);
}

/**
 * Reconstructs a context from untrusted input (broker metadata, JSON column).
 * A plain object without the factory brand never becomes a context by casting.
 */
export function parseDurableJobContext(value: unknown): DurableJobContext {
  const parsed = durableJobContextSchema.parse(value);
  switch (parsed.kind) {
    case 'user':
      return build<UserJobContext>(parsed);
    case 'provider':
      return build<ProviderJobContext>(parsed);
    case 'infrastructure':
      return build<InfrastructureJobContext>(parsed);
    case 'historical':
      return build<HistoricalJobContext>(parsed);
  }
}

export function createUserJobContext(
  input: Omit<UserJobContext, typeof DURABLE_JOB_CONTEXT_BRAND>,
): UserJobContext {
  return build<UserJobContext>(userSchema.parse(input));
}

export function createProviderJobContext(
  input: Omit<ProviderJobContext, typeof DURABLE_JOB_CONTEXT_BRAND>,
): ProviderJobContext {
  return build<ProviderJobContext>(providerSchema.parse(input));
}

export function createInfrastructureJobContext(
  input: Omit<InfrastructureJobContext, typeof DURABLE_JOB_CONTEXT_BRAND>,
): InfrastructureJobContext {
  if (!INFRASTRUCTURE_OPERATION_SET.has(input.operation)) {
    throw new Error(`Unknown infrastructure operation: ${String(input.operation)}`);
  }
  return build<InfrastructureJobContext>(infrastructureSchema.parse(input));
}

export function createHistoricalJobContext(
  input: Omit<HistoricalJobContext, typeof DURABLE_JOB_CONTEXT_BRAND>,
): HistoricalJobContext {
  return build<HistoricalJobContext>(historicalSchema.parse(input));
}

/** Runtime assertion for a value that must have been built by a factory. */
export function assertDurableJobContext(value: unknown): DurableJobContext {
  if (!value || typeof value !== 'object' || !(DURABLE_JOB_CONTEXT_BRAND in value)) {
    throw new Error('Invalid durable job context: not built by a factory');
  }
  return parseDurableJobContext(stripBrand(value));
}

/** JSON-safe projection for persistence. The brand is never serialized. */
export function toPersistedJobContext(context: DurableJobContext): Record<string, unknown> {
  const { [DURABLE_JOB_CONTEXT_BRAND]: _brand, ...rest } = context as DurableJobContext & {
    [DURABLE_JOB_CONTEXT_BRAND]: true;
  };
  void _brand;
  return rest as Record<string, unknown>;
}

function stripBrand(value: object): Record<string, unknown> {
  const entries = Object.entries(value).filter(([key]) => key !== String(DURABLE_JOB_CONTEXT_BRAND));
  return Object.fromEntries(entries);
}
