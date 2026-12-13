import { describe, expect, it, jest } from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';
import { requireActiveSession } from '../../middlewares/require-active-session.middleware';
import { authMiddleware } from '../../middlewares/auth.middleware';
import type { PrismaService } from '../../services/prisma.service';
import { signAccessToken } from '../../utils/token.util';

const user = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  email: 'admin@example.test',
  fullName: 'Admin',
  roles: ['SUPER_ADMIN' as const],
};

type SessionRow = {
  id: string;
  userId: string;
  jti: string;
  revokedAt: Date | null;
  expiresAt: Date;
  user: { isActive: boolean };
};

function activeSession(overrides: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 's-1',
    userId: user.id,
    jti: 'session-jti',
    revokedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    user: { isActive: true },
    ...overrides,
  };
}

function deps(
  session: SessionRow | null,
  options: { requireToken?: boolean; token?: string } = {},
) {
  const findFirst = jest.fn(async () => session);
  const prisma = { refreshSession: { findFirst } } as unknown as PrismaService;
  const req = {
    path: '/admin/users',
    headers: {
      authorization: `Bearer ${options.token ?? signAccessToken(user, 'session-jti')}`,
    },
  } as unknown as Request;
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  const res = { status } as unknown as Response;
  const next = jest.fn() as unknown as NextFunction;
  return {
    middleware: requireActiveSession(prisma, options),
    req,
    res,
    next,
    findFirst,
    status,
    json,
  };
}

describe('requireActiveSession', () => {
  it('allows a request whose refresh session is still active', async () => {
    const { middleware, req, res, next, findFirst } = deps(activeSession());
    await middleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ jti: 'session-jti', userId: user.id }),
      }),
    );
  });

  it('rejects a request after the session was revoked or removed', async () => {
    const { middleware, req, res, next, status, json } = deps(null);
    await middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ error: 'Session is no longer active' }),
    );
  });

  it('rejects an expired session', async () => {
    const { middleware, req, res, next, status } = deps(
      activeSession({ expiresAt: new Date(Date.now() - 1) }),
    );
    await middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it('rejects a session whose user is no longer active', async () => {
    const { middleware, req, res, next, status } = deps(
      activeSession({ user: { isActive: false } }),
    );
    await middleware(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(403);
  });

  it('rejects a token that is not bound to a session (no insecure fallback)', async () => {
    const { middleware, next, status, res } = deps(activeSession());
    const req = {
      path: '/admin/users',
      headers: { authorization: `Bearer ${signAccessToken(user)}` },
    } as unknown as Request;
    await middleware(req, res, next);
    expect(status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('never lets a client select another user session', async () => {
    const { middleware, req, res, next, findFirst, status } = deps(
      activeSession({ userId: 'other-user' }),
    );
    await middleware(req, res, next);
    // The lookup is bound to the token subject, and a mismatched row is denied
    // again by the policy itself.
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: user.id }) }),
    );
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it('reproduces SI-03: signature and expiry alone accept a revoked session token', async () => {
    const token = signAccessToken(user, 'revoked-session');
    const req = { headers: { authorization: `Bearer ${token}` } } as unknown as Request;
    const legacyNext = jest.fn() as unknown as NextFunction;
    authMiddleware(req, {} as Response, legacyNext);
    // The legacy boundary accepts: it only verifies signature, type and expiry.
    expect(legacyNext).toHaveBeenCalledTimes(1);

    const findFirst = jest.fn(async () => null);
    const prisma = { refreshSession: { findFirst } } as unknown as PrismaService;
    const status = jest.fn(() => ({ json: jest.fn() }));
    const guardedNext = jest.fn() as unknown as NextFunction;
    await requireActiveSession(prisma)(req, { status } as never, guardedNext);
    expect(guardedNext).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it('rejects a missing or invalid token', async () => {
    const prisma = { refreshSession: { findFirst: jest.fn() } } as unknown as PrismaService;
    const status = jest.fn(() => ({ json: jest.fn() }));
    const next = jest.fn() as unknown as NextFunction;
    await requireActiveSession(prisma)({ headers: {} } as Request, { status } as never, next);
    expect(next).not.toHaveBeenCalled();
  });

  it('lets unauthenticated public requests pass when the boundary is optional', async () => {
    const prisma = { refreshSession: { findFirst: jest.fn() } } as unknown as PrismaService;
    const next = jest.fn() as unknown as NextFunction;
    await requireActiveSession(prisma, { requireToken: false })(
      { headers: {} } as Request,
      {} as never,
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('skips an unauthenticated auth flow even when a stale bearer is present', async () => {
    const prisma = { refreshSession: { findFirst: jest.fn() } } as unknown as PrismaService;
    const next = jest.fn() as unknown as NextFunction;
    const req = {
      path: '/auth/refresh',
      headers: { authorization: 'Bearer stale-token' },
    } as unknown as Request;
    await requireActiveSession(prisma, { skipPaths: ['/auth/refresh'] })(
      req,
      {} as never,
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});
