/**
 * Phase 2.7E (SI-03) — one centralized policy for HTTP access-token sessions.
 *
 * A valid signature and an unexpired token are NOT authorization. An
 * interactive access token must be bound to the refresh session that issued it
 * (`sid` = `refresh_sessions.jti`), that session must still exist, belong to the
 * token subject, be unrevoked and unexpired, and the user must still be active.
 *
 * The policy is deliberately authoritative per request: there is no positive
 * authorization cache in this phase. A cache would need a proven freshness
 * policy plus distributed invalidation; correctness comes first.
 *
 * Other legitimate authentication mechanisms (Google OIDC for Pub/Sub push,
 * Meta webhook signatures, internal infrastructure credentials) do not carry a
 * user access token and are therefore not forced through RefreshSession. They
 * keep their own middleware; this policy never turns transport authentication
 * into commercial authorization.
 */
import type { PanelRole } from '../../types/auth.types';
import type { PrismaService } from '../prisma.service';

export type AccessSessionPrincipal = {
  userId: string;
  sessionId: string;
  email?: string;
  fullName?: string | null;
  roles: PanelRole[];
  expiresAt: Date;
};

export type SessionPolicyDenialReason =
  | 'token_missing'
  | 'token_invalid'
  | 'token_expired'
  | 'token_type_invalid'
  | 'subject_missing'
  | 'session_required'
  | 'session_not_found'
  | 'session_revoked'
  | 'session_expired'
  | 'user_inactive'
  | 'authorization_unavailable';

export type SessionPolicyResult =
  | { ok: true; principal: AccessSessionPrincipal }
  | {
      ok: false;
      reason: SessionPolicyDenialReason;
      status: 401 | 403 | 503;
      message: string;
    };

export type AccessTokenClaims = {
  sub?: string;
  sid?: string;
  email?: string;
  fullName?: string | null;
  roles?: PanelRole[];
  type?: string;
  exp?: number;
};

export type SessionLookupClient = Pick<PrismaService, 'refreshSession'>;

function deny(
  reason: SessionPolicyDenialReason,
  status: 401 | 403 | 503,
  message: string,
): SessionPolicyResult {
  return { ok: false, reason, status, message };
}

/**
 * Evaluates a decoded access token against persisted session state.
 *
 * Historical tokens without `sid` are rejected (`session_required`). There is
 * no permanent insecure fallback: the rollout decision is that a deployment of
 * this policy invalidates at most one access-token lifetime (15 minutes) and
 * requires a new login. No session is invented for an old token.
 */
export async function evaluateAccessSession(
  client: SessionLookupClient,
  claims: AccessTokenClaims,
  now: Date = new Date(),
): Promise<SessionPolicyResult> {
  if (claims.type !== 'access') {
    return deny('token_type_invalid', 401, 'Invalid token type');
  }
  if (!claims.sub) {
    return deny('subject_missing', 401, 'Token subject missing');
  }
  if (!claims.sid) {
    return deny('session_required', 401, 'Session-bound token required');
  }
  if (typeof claims.exp === 'number' && claims.exp * 1000 <= now.getTime()) {
    return deny('token_expired', 401, 'Token expired');
  }

  let session: {
    id: string;
    userId: string;
    jti: string;
    revokedAt: Date | null;
    expiresAt: Date;
    user: { isActive: boolean };
  } | null;
  try {
    session = await client.refreshSession.findFirst({
      where: { jti: claims.sid, userId: claims.sub },
      select: {
        id: true,
        userId: true,
        jti: true,
        revokedAt: true,
        expiresAt: true,
        user: { select: { isActive: true } },
      },
    });
  } catch {
    // Cannot prove authorization → deny. Never fail open.
    return deny('authorization_unavailable', 503, 'Authorization check unavailable');
  }

  if (!session) {
    return deny('session_not_found', 401, 'Session is no longer active');
  }
  // Defense in depth: the query is already bound to the token subject.
  if (session.userId !== claims.sub) {
    return deny('session_not_found', 401, 'Session is no longer active');
  }
  // The session belongs to the token subject by the query; a client cannot
  // select somebody else's session because the sid is matched together with sub.
  if (session.revokedAt) {
    return deny('session_revoked', 401, 'Session was revoked');
  }
  if (session.expiresAt.getTime() <= now.getTime()) {
    return deny('session_expired', 401, 'Session expired');
  }
  if (!session.user.isActive) {
    return deny('user_inactive', 403, 'User is not active');
  }

  return {
    ok: true,
    principal: {
      userId: claims.sub,
      sessionId: session.jti,
      email: claims.email,
      fullName: claims.fullName ?? null,
      roles: claims.roles ?? [],
      expiresAt: session.expiresAt,
    },
  };
}

/** Looks up every still-active session jti of a user (for global revocation). */
export async function listActiveSessionIds(
  client: SessionLookupClient,
  userId: string,
): Promise<string[]> {
  const rows = await client.refreshSession.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { jti: true },
  });
  return rows.map((row) => row.jti);
}
