# Nexo Comercial — Local SaaS MVP release notes

**Candidate version:** `v0.1.0-saas-mvp` (not tagged, not published)
**Date:** 2026-12-16 · **Branch:** `develop`
**Status:** local MVP release candidate. Not a production authorization.

These notes describe the first local, end-to-end SaaS MVP of Nexo Comercial:
a multi-tenant platform that a new customer can contract, pay in a local
simulator, activate, and operate on their own machine without intervention
from a platform administrator.

## Highlights

### Multi-tenant architecture
- Tenant-scoped models with composite foreign keys and tenant context
  resolution on every request.
- RBAC per tenant plus platform-level `SUPER_ADMIN` administration.
- Durable infrastructure: outbox, realtime invalidation, leased semaphores,
  fair tenant selection and distributed token buckets.
- Commercial capability gate layered on top of RBAC: a module is usable only
  when the subscription, the capability row and the permission all allow it.

### Onboarding and central administration
- Public plans and checkout, simulated payment, exactly-once tenant
  provisioning (branding, owner, invitation, subscription, capabilities and
  invoice in one transaction).
- Owner invitation activation and login.
- `/platform/*` administration: tenants, owners and memberships, roles,
  capabilities, quotas, usage, provider metadata (no secrets) and audit.

### Subscriptions and billing
- Versioned, immutable-when-published plans with prices in minor units.
- Subscriptions, checkout sessions, payments, invoices and simulated
  renewal, cancellation and plan change.
- Administrative capability decisions are never overwritten by a renewal.

### Operational modules
- **CRM:** citizens, tags, departments and conversation history.
- **Messaging and outbox:** tenant-isolated inbound/outbound boundaries.
- **Tickets and notifications:** tenant-owned tickets and notification feed.
- **Campaigns and templates:** managed WhatsApp templates and campaign
  execution behind explicit gates.
- **Inventory:** categories, products and variants, warehouses, exact
  balances and immutable movements with idempotency.
- **Commercial catalog:** public tenant storefront by slug, derived
  availability, allowlisted public DTOs and local image storage.

### Seeders and local deployment
- A single seeding entrypoint with `core`, `demo`, `scenarios`, `test`, `all`,
  `verify` and `status` profiles: deterministic, idempotent and restricted to
  loopback, owner-marked databases.
- `docker-compose.saas-local.yml` for PostgreSQL, migrator, API and frontend.
- `pnpm saas:setup` (alias `dev:setup`), `saas:start`, `saas:status`,
  `saas:stop` and `saas:doctor`, plus smoke, onboarding and browser checks.
- Local mail capture instead of a real provider.

## Known limitations

- **Production commercial authorization remains blocked.** The payment
  provider is a local simulator; no real payments, webhooks or fiscal
  invoicing exist.
- External providers are disabled by default: outbound WhatsApp messaging,
  private AI execution, workflow execution and external effects.
- The Meta template query is not available in this environment.
- Product images in inventory are intentionally limited; public images are
  handled by the catalog.
- The frontend lint still reports Prettier errors in eight pre-existing
  files owned by other work (185 errors), plus two React Compiler warnings.
  The files consolidated here were formatted.
- The AI and workflow roadmap (Phase 2.8F.5.4.3+) remains deferred, not
  abandoned.

## Deferred work

Real payment provider, real AI conversational execution, multi-quoter,
browser automation, RAG and advanced external integrations. See
`AI_PHASE_2.8_DEFERRED_WORK.md` and
`multi-tenancy/COMMERCIAL_ROLLOUT_BLOCKERS.md`.

## Verification

The final regression is recorded in
`PHASE_7.4_GIT_CONSOLIDATION_REPORT.md`. This candidate was validated on
Node.js 24.24.0, pnpm 12.28.0, Prisma 5.22.0 and PostgreSQL 16, using local
isolated databases only.
