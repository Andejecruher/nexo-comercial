/**
 * Phase 2.7E (SI-03) — HTTP session guard.
 *
 * The guard is mounted once on the shared API boundary so tenant-aware routes,
 * legacy protected routes, job producers, administrative operations, signed URL
 * issuance and file downloads all get the same session policy. It intentionally
 * does not set `req.user`: authentication stays in `authMiddleware`, so this
 * guard can never turn a public route into an authenticated one.
 *
 * Requests without a Bearer token are left untouched (public routes keep their
 * own contract). When a Bearer token is present it must satisfy the policy,
 * even before the route's own authentication middleware runs.
 */
import type { NextFunction, Request, Response } from 'express';
import type { PrismaService } from '../services/prisma.service';
import {
  evaluateAccessSession,
  type AccessSessionPrincipal,
} from '../services/auth/session-policy.service';
import { verifyAccessToken } from '../utils/token.util';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Session proven by the authoritative policy for this request. */
      accessSession?: AccessSessionPrincipal;
    }
  }
}

export interface RequireActiveSessionOptions {
  /**
   * Paths whose authentication is not a user access token (login, refresh,
   * password reset, activation). A stale Authorization header on those flows
   * must not prevent the user from recovering a session.
   */
  skipPaths?: string[];
  /** Reject a request with no Authorization header (route-level use). */
  requireToken?: boolean;
}

function pathMatches(path: string, prefixes: string[]): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export function requireActiveSession(
  prisma: PrismaService,
  options: RequireActiveSessionOptions = {},
) {
  const skipPaths = options.skipPaths ?? [];
  const requireToken = options.requireToken ?? true;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const header = req.headers.authorization;
    const hasBearer = typeof header === 'string' && header.startsWith('Bearer ');

    if (!hasBearer) {
      if (requireToken) {
        res.status(401).json({ error: 'Missing or invalid Authorization header' });
        return;
      }
      next();
      return;
    }

    if (pathMatches(req.path, skipPaths)) {
      next();
      return;
    }

    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Token not found in Authorization header' });
      return;
    }

    let claims;
    try {
      claims = verifyAccessToken(token);
    } catch {
      res.status(401).json({ error: 'Invalid token' });
      return;
    }

    const result = await evaluateAccessSession(prisma, claims);
    if (!result.ok) {
      res.status(result.status).json({ error: result.message, code: result.reason });
      return;
    }

    req.accessSession = result.principal;
    next();
  };
}
