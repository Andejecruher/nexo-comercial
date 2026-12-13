/**
 * Phase 2.7E — closed contract for internal authorization invalidations.
 *
 * An invalidation says "derived authorization for this subject may be stale;
 * re-evaluate it". It NEVER carries effective permissions, a token, a
 * credential, a message body or personal data, and it can never grant access.
 */
import { z } from 'zod';

export const AUTHORIZATION_INVALIDATION_SUBJECTS = [
  'session',
  'user',
  'membership',
  'role',
  'permission',
  'capability',
  'tenant',
  'line',
  'credential',
  'platform_authorization',
] as const;

export type AuthorizationInvalidationSubject =
  (typeof AUTHORIZATION_INVALIDATION_SUBJECTS)[number];

export const AUTHORIZATION_INVALIDATION_KIND = 'authorization.invalidated' as const;

const uuid = z.string().uuid();

/**
 * Reason codes are technical and bounded. They are for observability, never for
 * an authorization decision.
 */
export const AUTHORIZATION_INVALIDATION_REASONS = [
  'session.created',
  'session.rotated',
  'session.revoked',
  'session.expired',
  'session.replay',
  'session.evicted',
  'user.logout_all',
  'user.suspended',
  'user.reactivated',
  'password.reset',
  'membership.changed',
  'role.changed',
  'permission.changed',
  'capability.changed',
  'tenant.status_changed',
  'line.changed',
  'credential.rotated',
  'platform_authorization.changed',
  'manual',
] as const;

export type AuthorizationInvalidationReason =
  (typeof AUTHORIZATION_INVALIDATION_REASONS)[number];

export const AuthorizationInvalidationMessageSchema = z
  .object({
    eventId: uuid,
    kind: z.literal(AUTHORIZATION_INVALIDATION_KIND),
    subject: z.enum(AUTHORIZATION_INVALIDATION_SUBJECTS),
    subjectId: z.string().min(1).max(255),
    tenantId: uuid.optional(),
    reason: z.enum(AUTHORIZATION_INVALIDATION_REASONS).optional(),
    correlationId: z.string().min(1).max(255),
    occurredAt: z.string().datetime(),
  })
  .strict();

export type AuthorizationInvalidationMessage = z.infer<
  typeof AuthorizationInvalidationMessageSchema
>;

/** Validates untrusted transport input. Returns null instead of throwing. */
export function parseAuthorizationInvalidation(
  input: unknown,
): AuthorizationInvalidationMessage | null {
  const result = AuthorizationInvalidationMessageSchema.safeParse(input);
  return result.success ? result.data : null;
}

/**
 * Subject ids are persisted identifiers, never client-supplied free text.
 * This guard keeps a malformed producer from writing an event that would make
 * consumers scan an unbounded key space.
 */
export function isValidSubjectId(subject: AuthorizationInvalidationSubject, value: string): boolean {
  switch (subject) {
    case 'session':
    case 'user':
    case 'membership':
    case 'role':
    case 'permission':
    case 'capability':
    case 'tenant':
    case 'line':
    case 'credential':
    case 'platform_authorization':
      return value.length > 0 && value.length <= 255;
  }
}
