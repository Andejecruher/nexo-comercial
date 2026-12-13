# Session Revocation and HTTP Authorization

**Phase:** 2.7E
**Finding:** SI-03
**Status:** Implemented and verified on the shared HTTP boundary. No tenant is
enabled.

## 1. SI-03 reproduced

At HEAD `7226a1d`, `backend/src/middlewares/auth.middleware.ts` verified only:
signature, `type === 'access'` and expiry. It copied `sub`, `email`, `roles` into
`req.user` and called `next()`. It never read `refresh_sessions`, `users` or any
membership.

Reproduction (`require-active-session.test.ts`, "reproduces SI-03: signature and
expiry alone accept a revoked session token"):

1. `signAccessToken(user, 'revoked-session')`;
2. call `authMiddleware` with no session row → `next()` is called (accepted);
3. call `requireActiveSession` with the same token and a session lookup that
   returns `null` → 401, `next()` is not called.

Impact before the fix: logout, refresh rotation, admin revocation or user
suspension did not stop an unexpired access token until its 15-minute expiry.
Tenant routes additionally revalidated membership, but legacy protected routes
did not.

## 2. Authentication inventory

| Surface | Mechanism | Session policy |
| --- | --- | --- |
| `/api/v1/*` with a Bearer access token | `authMiddleware` (JWT) | Enforced once by the global boundary |
| Tenant-aware routes (`/tenant/*`, `/auth/tenants`, campaign/ticket/messaging/templates/CRM) | JWT + `resolveTenantContext` + capability + RBAC | Enforced, then the tenant context re-checks membership/status |
| Legacy protected routes (`/admin`, `/users`, `/tickets`, `/messages`, `/conversations`, `/exports`, …) | JWT + panel role/permission | Enforced by the same boundary (no legacy bypass) |
| `GET /auth/me`, `POST /auth/logout`, `POST /auth/register` | JWT | Enforced |
| `POST /auth/login`, `/auth/refresh`, password reset/activation | Credentials in body | Skipped: a stale Authorization header must not block recovery |
| Webhooks (`/api/v1/webhook/*`) | Meta HMAC signature + raw body | Not a user session |
| Pub/Sub push (`/pubsub/*`) | Google OIDC token, audience + service account | Not a user session |
| Worker cron endpoints (`/tasks/cron/*`) | Private infrastructure endpoint / deployment IAM | Not a user session |
| Public tenant logo, API docs | Public by design | N/A |

The boundary is mounted in `backend/src/routes/index.ts` on `/api/v1`:

```ts
apiRouter.use(requireActiveSession(deps.prisma, { requireToken: false, skipPaths: [...] }));
```

`requireToken: false` lets genuinely public routes through when they carry no
Bearer token; any Bearer token that is present must satisfy the policy. The
guard does not populate `req.user`, so it cannot authenticate a public route.

## 3. Session policy

`backend/src/services/auth/session-policy.service.ts`
(`evaluateAccessSession`):

1. token type is `access`;
2. `sub` is present;
3. `sid` is present (`session_required` otherwise);
4. token is not expired by `exp`;
5. a `refresh_sessions` row exists with `jti = sid` **and** `userId = sub`;
6. the row is not revoked and not expired;
7. the session user is active.

The lookup is one query including the user (`refreshSession.findFirst` with
`user.isActive`). A mismatched row is denied again in code as defense in depth.
A client cannot select another user's session: the query binds `sid` to the
token subject, and the client does not control `sub`.

| Condition | Result |
| --- | --- |
| Active session and active user | allow |
| Missing/expired/revoked session | 401 `session_*` |
| Session of another user | 401 `session_not_found` |
| Suspended user | 403 `user_inactive` |
| Database error during the check | 503 `authorization_unavailable` |
| Token without `sid` | 401 `session_required` |

## 4. Token compatibility and rollout

Historical access tokens without `sid` are **rejected**, not accepted through a
permanent fallback. The rollout decision is:

- deploy the policy; old tokens stop working within one access-token lifetime
  (default 15 minutes) and the user signs in again;
- no session is invented for an old token;
- the token format is unchanged (`sid` was already emitted by `_issueTokens`);
- if a staged rollout is needed, the skip list is the only supported staging
  mechanism and it must not include protected business routes.

Refresh tokens are not access tokens and never pass through this policy.

## 5. Refresh, logout and revocation semantics

- **Refresh rotation:** old session row is consumed and a `session.rotated`
  invalidation is written in the same transaction. The new session has a new
  jti. Other sessions of the user are untouched.
- **Individual logout:** deletes the `(userId, deviceId, jti)` row and emits a
  `session` invalidation even if the row was already gone.
- **Global logout / password reset:** deletes every session of the user and
  emits a `user` invalidation.
- **Replay:** a mismatched refresh hash deletes that session and emits a
  `session` invalidation; it does not revoke unrelated sessions.
- **Expired / inactive user at refresh:** the session is deleted and invalidated.
- **FIFO eviction:** evicted sids are invalidated individually.

Two independent sessions of one user stay independent: revoking one row only
invalidates that sid. A global operation is explicit.

## 6. Cost

The policy performs one indexed query per request (new index
`refresh_sessions_jti_idx`). No positive authorization cache was introduced:
a cache would need a proven freshness policy plus distributed invalidation.
Correctness is prioritized; the invalidation infrastructure now exists to
justify a bounded cache later if measurements require it.

## 7. Tests

- Unit: 10 cases in `require-active-session.test.ts` (active, revoked, expired,
  suspended user, no sid, foreign session, SI-03 reproduction, missing token,
  optional public boundary, skipped auth flow).
- PostgreSQL: 5 HTTP cases in `authorization-invalidation.postgres.test.ts`
  using the real Express app and disposable PostgreSQL: legacy and tenant
  routes, revoke → next request denied, no-sid and foreign session, independent
  sessions, suspended user, expired session in the policy.
- Regression: `tenant-context.postgres.test.ts`, `tenant-membership`,
  `tenant-management`, `tenant-capabilities` pass.

## 8. Residual risks

- The provider call itself is not transactional; a revocation between the final
  check and the external call narrows but cannot eliminate the TOCTOU window.
- A revoked session's already-authorized durable work is not indiscriminately
  cancelled; each domain revalidates before its effect.
- Password change by an administrator through `PATCH /admin/users/:id` emits a
  `user` invalidation but does not revoke all sessions (only password reset
  does). This asymmetry is recorded for 2.7G/2.8.

## Phase 2.7H (final)

Final regression evidence: two integral PostgreSQL runs green, 40/40
multiprocess repetitions, 2029 unit/integration tests. The guarantees in this
document are unchanged; residual bounds remain as documented. Full record:
`INFRASTRUCTURE_FINAL_ACCEPTANCE_PHASE_2.7H.md`.
