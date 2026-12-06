import type { Prisma, PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { SaasError } from './errors';

const tokenPattern = /^[a-f0-9]{64}$/;
const accessClaims = z.object({
  sub: z.uuid(),
  sid: z.uuid(),
  exp: z.number().int(),
  typ: z.literal('access'),
});
const jwtScope = { issuer: 'nexo-saas', audience: 'nexo-saas-api' };
const logoutScope = { issuer: jwtScope.issuer, audience: 'nexo-saas-logout' };
const logoutClaims = accessClaims.extend({ typ: z.literal('logout') });
const cookieName = 'nexo_saas_refresh';
const cookiePath = '/api/saas/auth';
const logoutCookieName = 'nexo_saas_logout';
const refreshLifetime = 14 * 24 * 60 * 60 * 1000;
const logoutGracePeriod = 24 * 60 * 60 * 1000;

export interface Principal {
  readonly userId: string;
  readonly sessionId: string;
}

export interface SignedSaasAccess extends Principal {
  readonly expiresAt: number;
}

export type SessionRecord = { session_id: string; user_id: string };
type RefreshRecord = SessionRecord & { expires_at: Date };
export const hashToken = (token: string) => createHash('sha256').update(token).digest();
export const newToken = () => randomBytes(32).toString('hex');

function singleCookie(request: Request, name: string): string | undefined {
  const cookies = (request.get('cookie') ?? '').split(';').map((cookie) => cookie.trim());
  const prefix = name + '=';
  const candidates = cookies.filter((cookie) => cookie.startsWith(prefix));
  return candidates.length === 1 ? candidates[0]?.slice(prefix.length) : undefined;
}

function findRefreshToken(request: Request): string {
  const token = singleCookie(request, cookieName);
  if (!token || !tokenPattern.test(token)) throw new SaasError(401, 'session_required');
  return token;
}

export function createIdentity(prisma: PrismaClient, secret: string, secureCookies: boolean) {
  if (Buffer.byteLength(secret) < 32)
    throw new Error('A dedicated SaaS signing secret of at least 32 bytes is required');
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: secureCookies,
    path: cookiePath,
  };

  function verifyAccessToken(token: unknown, allowExpired = false): SignedSaasAccess {
    if (typeof token !== 'string' || token.length > 2041) {
      throw new SaasError(401, 'session_required');
    }
    let payload: unknown;
    try {
      payload = jwt.verify(token, secret, {
        ...jwtScope,
        algorithms: ['HS256'],
        ignoreExpiration: allowExpired,
      });
    } catch {
      throw new SaasError(401, 'invalid_session');
    }
    const claims = accessClaims.safeParse(payload);
    if (!claims.success) throw new SaasError(401, 'invalid_session');
    return {
      userId: claims.data.sub,
      sessionId: claims.data.sid,
      expiresAt: claims.data.exp * 1000,
    };
  }

  function signedPrincipal(request: Request, allowExpired = false): Principal {
    const authentication = request.get('authorization');
    if (!authentication?.startsWith('Bearer ')) throw new SaasError(401, 'session_required');
    const { userId, sessionId } = verifyAccessToken(authentication.slice(7), allowExpired);
    return { userId, sessionId };
  }

  async function isSessionActive(
    { userId, sessionId }: Principal,
    db: Pick<Prisma.TransactionClient, '$queryRaw'> = prisma,
  ): Promise<boolean> {
    const [session] = await db.$queryRaw<{ active: boolean }[]>`
      SELECT saas.active_session(${userId}::uuid, ${sessionId}::uuid) AS active
    `;
    return session?.active === true;
  }

  function issue(response: Response, row: SessionRecord, refresh: string, expiresAt: Date) {
    response.cookie(cookieName, refresh, { ...cookieOptions, expires: expiresAt });
    // The separate audience and exact path make this credential usable only to revoke this row.
    const logoutExpires = new Date(expiresAt.getTime() + logoutGracePeriod);
    const logoutReceipt = jwt.sign(
      { sid: row.session_id, typ: 'logout', exp: Math.floor(logoutExpires.getTime() / 1000) },
      secret,
      { ...logoutScope, algorithm: 'HS256', subject: row.user_id },
    );
    response.cookie(logoutCookieName, logoutReceipt, {
      ...cookieOptions,
      expires: logoutExpires,
      path: `${cookiePath}/logout/${row.session_id}`,
    });
    const accessToken = jwt.sign({ sid: row.session_id, typ: 'access' }, secret, {
      ...jwtScope,
      algorithm: 'HS256',
      subject: row.user_id,
      expiresIn: '15m',
    });
    return { accessToken, userId: row.user_id, sessionId: row.session_id };
  }

  async function revoke(principal: Principal): Promise<void> {
    await prisma.$queryRaw`
      SELECT saas.close_session(${principal.userId}::uuid, ${principal.sessionId}::uuid)::text
    `;
  }

  return {
    verifyAccessToken: (token: unknown) => verifyAccessToken(token),
    isSessionActive,

    async login(email: string, password: string, response: Response) {
      const refresh = newToken();
      const expiresAt = new Date(Date.now() + refreshLifetime);
      const [row] = await prisma.$queryRaw<SessionRecord[]>`
        SELECT * FROM saas.open_session(${email}, ${password}, ${hashToken(refresh)}, ${expiresAt}::timestamptz)
      `;
      if (!row) throw new SaasError(401, 'invalid_credentials');
      return issue(response, row, refresh, expiresAt);
    },

    async refresh(request: Request, response: Response) {
      const previous = findRefreshToken(request);
      const refresh = newToken();
      // A signed access token is only a session selector here. A valid refresh cookie is still required.
      const principal =
        request.get('authorization') === undefined ? undefined : signedPrincipal(request, true);
      const previousHash = hashToken(previous);
      const nextHash = hashToken(refresh);
      const [row] = principal
        ? await prisma.$queryRaw<RefreshRecord[]>`
          SELECT * FROM saas.rotate_session(${previousHash}, ${nextHash},
            ${principal.userId}::uuid, ${principal.sessionId}::uuid)
        `
        : await prisma.$queryRaw<RefreshRecord[]>`
          SELECT * FROM saas.rotate_session(${previousHash}, ${nextHash})
        `;
      if (!row) throw new SaasError(401, principal ? 'session_changed' : 'session_required');
      return issue(response, row, refresh, row.expires_at);
    },

    async authenticate(request: Request): Promise<Principal> {
      const principal = signedPrincipal(request);
      if (!(await isSessionActive(principal))) throw new SaasError(401, 'invalid_session');
      return principal;
    },

    async logout(request: Request) {
      // An expired but validly signed token may identify the exact session for revocation only.
      // Do not change the shared cookie: it may already belong to an independent session.
      await revoke(signedPrincipal(request, true));
    },

    async retryLogout(request: Request, sessionId: string) {
      const receipt = singleCookie(request, logoutCookieName);
      if (!receipt || receipt.length > 2048) throw new SaasError(401, 'logout_proof_required');
      let decoded: unknown;
      try {
        decoded = jwt.verify(receipt, secret, { ...logoutScope, algorithms: ['HS256'] });
      } catch {
        throw new SaasError(401, 'logout_proof_required');
      }
      const claims = logoutClaims.safeParse(decoded);
      if (!claims.success || claims.data.sid !== sessionId) {
        throw new SaasError(401, 'logout_proof_required');
      }
      // Leave the proof until expiry: a lost response must not prevent an idempotent retry.
      await revoke({ userId: claims.data.sub, sessionId: claims.data.sid });
    },
  };
}
