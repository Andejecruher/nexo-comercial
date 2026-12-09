# Verify tenant management locally

Create a **fresh disposable PostgreSQL 16 database** and export its `DATABASE_URL` before running
database commands used for proof. Do not point proof commands at shared, development or production
databases. The PostgreSQL test setup falls back to the compose-mapped local credentials when
`DATABASE_URL` is unset; those tests namespace their rows and clean up after themselves.

## Prerequisites

From the repository root:

```bash
pnpm --filter nexo-comercial-api exec prisma validate
pnpm --filter nexo-comercial-api prisma:generate
pnpm --filter nexo-comercial-api migrate:deploy
pnpm --filter nexo-comercial-api exec prisma migrate diff \
  --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script
```

The two tenant migrations are additive:

- `00000000000060_create_tenants`
- `00000000000061_add_tenant_owner`

Never use `migrate reset` or `db push` as a substitute, and never apply these to production from a
local session.

## Backend checks

```bash
pnpm --filter nexo-comercial-api typecheck
pnpm --filter nexo-comercial-api typecheck:test
pnpm --filter nexo-comercial-api lint
pnpm --filter nexo-comercial-api test
pnpm --filter nexo-comercial-api test:postgres
pnpm --filter nexo-comercial-api build
```

To iterate, append `tenant` to `test` or `tenant-management` to `test:postgres`.

## Frontend checks

```bash
pnpm --filter nexo-comercial-frontend typecheck
pnpm --filter nexo-comercial-frontend lint
pnpm --filter nexo-comercial-frontend test
pnpm --filter nexo-comercial-frontend build
```

## What is covered

### Backend

| Area | Tests |
|---|---|
| Validation, slug normalization, phone/timezone/currency | Unit |
| Multipart parsing, file limits, image decoding | Unit/HTTP |
| Feature flag and public rate limiting | HTTP |
| Owner provisioning: case A (new email), case B (existing account), rollback, compensation | Unit + PostgreSQL |
| Invitation token hashing, expiry, resend revocation/cooldown | Unit + PostgreSQL |
| Atomic consumption, concurrent activation | PostgreSQL |
| Public receipt projection (no secrets, no session) | Unit + HTTP |
| Admin creation provisions an Owner | HTTP/PostgreSQL |
| `GET /owner/tenant` resolves by owner id, rejects non-owners | HTTP/PostgreSQL |
| Owner default-deny on panel routes | Unit/HTTP |
| Concurrent slug/email collisions | PostgreSQL |

### Frontend

| Area | Tests |
|---|---|
| Panel-role policy (Owner has no panel access) | Unit |
| Registration client sends multipart `File`, no manual `Content-Type`, parses receipt | Unit |
| Receipt requires `onboarding` state | Unit |
| Owner welcome renders only own tenant and redirects panel users | Component |
| Login/guard routing for Owners | Component (existing guard suites) |

### End-to-end

There is no Playwright/Cypress infrastructure in this repository. The 24 required flows are covered
by backend HTTP integration, PostgreSQL integration and frontend component/unit tests. A browser E2E
suite should be added before production exposure; do not claim browser E2E coverage.

## Public registration configuration

Restart the API after changing values:

| Variable | Default |
|---|---|
| `PUBLIC_TENANT_REGISTRATION_ENABLED` | `false` |
| `PUBLIC_TENANT_REGISTRATION_RATE_LIMIT_MAX` | `5` |
| `PUBLIC_TENANT_REGISTRATION_RATE_LIMIT_WINDOW_SECONDS` | `900` |
| `PUBLIC_TENANT_SLUG_CHECK_RATE_LIMIT_MAX` | `30` |
| `PUBLIC_TENANT_SLUG_CHECK_RATE_LIMIT_WINDOW_SECONDS` | `60` |
| `INVITATION_EXPIRATION_MINUTES` | existing value |
| `INVITATION_RESEND_COOLDOWN_SECONDS` | existing value |

Storage variables are in [Branding storage and recovery](BRANDING_STORAGE.md).

## Safety

- No real third-party emails: tests use the existing fake/mail provider configuration.
- No production credentials, buckets or databases.
- No password, token or hash is written to fixtures or logs.
- Tests must not be modified to hide regressions; document a real blocker instead.

## Recorded results

Run on 2026-12-09 against a disposable PostgreSQL 16 database created inside the local Docker stack
(`nexo-comercial-dev-postgres-1`), then dropped.

| Check | Result |
|---|---|
| `prisma validate` | Valid |
| `prisma generate` | Client generated (v5.22.0) |
| `prisma migrate deploy` (fresh database) | 62 migrations applied, schema up to date |
| Backend `tsc --noEmit` / `typecheck:test` | Exit 0 |
| Backend `npm run lint` | Exit 0 |
| Backend `npm test` | 182 suites passed, 1 skipped; 1803 tests passed, 2 skipped |
| Backend `npm run test:postgres` | 13 suites passed; 77 tests passed, 1 skipped |
| Backend `npm run build` | Exit 0 |
| Frontend `tsc --noEmit` | Exit 0 |
| Frontend `npm run lint` | 0 errors, 1 warning (`react-hooks/incompatible-library` on `form.watch()`; expected) |
| Frontend `npm test` | 106 files passed, 650 tests passed (includes structure test) |
| Frontend `npm run build` | Exit 0; `/`, `/registro`, `/login`, `/activate-account`, `/onboarding/welcome` built |
| Browser E2E | Not run — no Playwright/Cypress infrastructure in the repository |

**Do not run `test:postgres` against the seeded development database.** The development database
contains an active WhatsApp `communicationLine`; `conversation-cycle` then resolves a line id that the
fixtures did not bind, producing three false failures. On a fresh disposable database the same suite
passes. This is a fixture/environment mismatch, not a product regression.

**Pending:** independent multi-agent verification of the PostgreSQL proof remains pending by the
user's decision. The numbers above are the implementer's run, not an independent pass.
