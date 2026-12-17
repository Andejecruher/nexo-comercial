# Phase 4 — Plans, Subscriptions & Billing: Acceptance Record

**Date:** 2026-12-16 · **Branch:** `develop` (no commit/push) · **Runtime observed:** Node v24.22.3 (target 24.24.0 remains Phase 7) · **DB:** local isolated `nexo_saas_local` (PostgreSQL via `nexo-comercial-dev-postgres-1`, `localhost:5432`)

Phase 4 delivers the complete local commercial flow: a SUPER_ADMIN configures and publishes plans, the public landing lists them, a company registers through a server-priced checkout, a **simulated** payment is approved, the tenant is provisioned exactly once reusing the existing onboarding, the subscription activates with an internal billing document, and the tenant consults/manages the contract from `/admin/suscripcion`. No real provider is contacted and no card data exists anywhere.

## 1. Baseline verified

- `develop` ahead of origin with Phase 2.9/3 work uncommitted — preserved untouched (no commit/push/merge/reset/rebase; `docker_nuke.sh` untouched, still untracked).
- Migrations before Phase 4: 108 folders (0–107). After: 109 (0–108).
- Local processes on :8000/:3000 were stale Phase 3 builds; they were restarted with current builds. Note: the backend process exits shortly after boot in this environment because of a **pre-existing** unhandled GoogleAuth rejection (missing ADC file in Pub/Sub wiring, unrelated to Phase 4). Local smoke used a dummy ADC file under `/tmp`; suites below do not depend on it.

## 2. Commercial model (single additive migration)

`backend/prisma/migrations/00000000000108_commercial_billing/migration.sql` (numbering width matches the repo's 14-digit prefixes; verified fresh + upgrade):

| Entity | Key rules |
|---|---|
| `Plan` | unique slug; `draft/published/archived`; `isPublic`, `sortOrder` |
| `PlanVersion` | unique (plan, version); draft→published→superseded; published rows are immutable evidence (draft-only editing enforced in service) |
| `PlanPrice` | unique (version, period, currency); `amountMinor` BIGINT ≥ 0 + ISO currency CHECK; monthly/annual; no FX conversion |
| `PlanEntitlement` | closed catalog with exactly-one-target CHECK: `capability` (existing `TenantCapabilityKey`), `limit` (users / budget units), `module` (`inventory`/`catalog`, configurable but **not functional** in Phase 4) |
| `Subscription` | **unique tenantId** (one principal subscription); period, trial end, `cancelAtPeriodEnd`, pending plan/price for next-period changes; composite FKs pin price to its version |
| `SubscriptionEvent` | append-only lifecycle history |
| `CheckoutSession` | unique idempotency key; amount/currency/period snapshotted **from the published price row**; registration data for exactly-once provisioning; unique tenantId after provisioning; no card fields |
| `Payment` | unique per checkout + unique (provider, providerPaymentId) |
| `PaymentEvent` | unique (provider, providerEventId) — physical dedupe; outcomes `applied/duplicate/rejected_mismatch/rejected_unknown_checkout` preserved as evidence |
| `BillingInvoice` (+Item) | folio unique; subtotal = total (no tax concept invented); item amounts = quantity × unit (CHECK). **Internal billing documents — explicitly not CFDI/fiscal invoices** |

`Tenant.legacyCommercialExempt` (default `true`): every tenant existing at deploy stays exempt from commercial enforcement until a subscription is explicitly assigned (checkout or platform assignment clears the flag in the same transaction). No fictitious paid subscriptions are assigned to historical tenants; incorporation path is checkout or `POST /platform/billing/tenants/:id/subscriptions`.

## 3. Lifecycle & authorization contract

States: `pending → trialing → active ⇄ past_due`, `canceled` (reactivatable only via admin renewal flow), `expired` (terminal). Explicit operations, no implicit renewals:

- **Activate** only from a coherent approved provider event (amount+currency match the persisted checkout).
- **Renew (simulated)**: approved extends the period from the previous period end and applies any scheduled plan change + issues a paid internal document; rejected → `past_due`; pending leaves state unchanged (event evidence only).
- **Cancel**: immediate or at period end (flag). **Maintenance** (`POST /platform/billing/subscriptions/maintenance`, explicit clock) only ends periods already due: cancel-at-period-end → `canceled`, otherwise → `expired`.
- **Change plan**: scheduled on the same row, applied at next renewal. No proration in Phase 4.

Commercial access is evaluated **alongside** the existing chain (tenant status → membership → capability → permission → global gate → budget): `TenantCapabilityService` accepts an injected commercial gate wired in `routes/index.ts`. For incorporated tenants, a capability is effective only if the subscription is usable (active/trialing within period) **and** its plan version includes the entitlement **and** the capability row is enabled **and** the global gate is on. Entitlements never grant RBAC, never open gates, and enabling a non-entitled capability via platform admin returns `409 SUBSCRIPTION_ENTITLEMENT_REQUIRED`. Expired/canceled subscribers keep workspace access to consult their subscription, payments and documents (tenant context still resolves; mutations require tenant ownership). Commercial limits are contract terms shown to the tenant; they do **not** create or widen `ResourceBudgetPolicy` rows (projection stays an explicit, authorized admin action; incompatible/unset limits are treated conservatively as "no projection").

## 4. Checkout, payments & provisioning

- `POST /public/billing/checkouts` requires `Idempotency-Key`; strict zod rejects client amounts/currencies/statuses (verified 400 on tamper). Replay with same key+payload returns the same checkout; same key+different payload → 409.
- `FakePaymentProvider` implements the `PaymentProvider` port. Simulation endpoints exist only when `BILLING_FAKE_PAYMENTS_ENABLED=true` **and** `NODE_ENV != production` (plus development/test intent); otherwise `503 PAYMENT_PROVIDER_UNAVAILABLE`. The client selects only the scenario (`approved/rejected/pending`); amounts/identities are server-derived from the checkout row. There is **no** public endpoint to declare arbitrary payments approved.
- `processPaymentEvent` is the future webhook seam: dedupe by (provider, eventId), coherent-checkout validation, mismatch/unknown recorded without effects, settlement only from `pending`.
- Approved payment → provisioning **outside** any transaction (existing `TenantProvisioningService`: branding, owner, hashed temporary password, invitation) → activation transaction (subscription, capability projection for entitled capabilities, legacy flag cleared, invoice, events, audit). Recovery: if provisioning succeeded but activation failed, a retry reuses the tenant matched by slug+email instead of duplicating. Concurrency is bounded by physical uniques (checkout tenant, subscription tenant, payment checkout).

## 5. Surfaces

- **Platform** `/platform/planes`: create plan, edit drafts (monthly/annual prices in major units converted with integer math, currency, users limit, capability checkboxes, future-module flags), publish, new-version clone, archive. `/platform/suscripciones`: filters, detail (payments/documents/history), assign, simulated renewals, cancel modes, maintenance. Simulated operations are labelled as such; no revenue statistics are invented.
- **Landing** `#planes`: published public plans only, monthly/annual toggle, included modules, CTA to `/registro?planPriceId=…`. Empty catalogue renders an honest empty state (no hardcoded prices).
- **Registro** with `planPriceId`: same existing form → checkout → simulated payment choices → on approval, invitation flow (`/login?registered=1`), exactly like the non-checkout path.
- **Workspace** `/admin/suscripcion`: plan/status/periods, entitled modules, commercial limits, payments, internal documents; change-plan/cancel only when the backend reports `canManage` (tenant owner).

## 6. Local seed (synthetic only)

Under the existing `SEED_TENANT_WORKSPACE=1` guard: demo plans `demo-basico` (499.00 MXN/mo), `demo-profesional` (1,499.00), `demo-empresarial` (4,999.00) with published v1 prices/entitlements; Alfa holds an **active** Profesional subscription (paid internal document + synthetic approved payment, `legacyCommercialExempt=false`); Beta holds an **expired** Básico subscription (commercially incorporated, capabilities denied). Re-running is a no-op (verified).

## 7. Evidence

### Automated

| Suite | Result |
|---|---|
| Backend unit billing domain (`billing.domain`) | Included in full suite below (5 tests) |
| PostgreSQL `billing.postgres.test.ts` (disposable fresh DB incl. migration 108) | **7/7** |
| PostgreSQL regression platform-admin + tenant-management | **13/13** |
| Frontend vitest (`pnpm --dir frontend test`, incl. structure) | **712/712** (709 baseline + 3 new) |
| Prisma validate | OK |
| Backend typecheck / test typecheck | OK / OK |
| Frontend typecheck | OK |
| Backend build | OK (exit 0) |
| Frontend build | OK |
| Backend full suite (`pnpm --dir backend test`) | 2686 passed, 3 skipped, **3 failed** — all 3 are the real-engine OCR sandbox tests (`document-ocr-sandbox` ×2, `document-ocr-corpus` ×1; engine outcome `failed` in this environment, reproduced in isolation; zero OCR/document files touched by Phase 4) |
| PostgreSQL full suite (`test:postgres`) | 1174 passed, 1 skipped, 24 failed on first full run; 12 failures were Phase 4 collateral in migration-upgrade fixtures (current Prisma client selecting the new `tenants.legacy_commercial_exempt` column against pre-108 snapshots) — fixed by inserting legacy rows/reading via raw SQL in those 5 upgrade suites, now **16/16**. Remaining 12: real-OCR-engine environment tests (11, same root cause as the unit OCR failures) + 1 multiprocess commit-to-consumer latency assertion (p95 blown under load). No billing suite failed. |
| Backend ESLint | OK — 0 errors, 38 warnings (exit 0) |
| Frontend ESLint | 302 pre-existing prettier errors repo-wide at baseline; Phase 4 files fixed with scoped `--fix` → 0 errors (1 warning, pre-existing RHF `watch` pattern) |

`test:structure` was failing at baseline on the Phase 2.9 `components/workspace` group (documented in Phase 3 acceptance). Phase 4 registers `workspace` as the SaaS organization alias of the `admin` section in that test only, and places new billing contracts under existing sections (`lib/shared`, `components/platform|workspace|registro|shared`); structure is now 4/4 with no other work modified.

### HTTP E2E on `nexo_saas_local` (restarted :8000/:3000 builds)

Executed end-to-end (exit 0): SUPER_ADMIN login → create plan → save draft prices/entitlements → publish → public catalogue contains it → tampered checkout payload **400** → checkout **777.00 MXN server-priced** → fake payment approved → tenant provisioned (tenantId returned), platform subscription `active` → simulated renewal approved → cancel-at-period-end `true` → Alfa owner login → `GET /tenant/billing/subscription` active/allowed (1 payment, 1 invoice) → Beta login → `expired` + commercial `denied/subscription_inactive`. After backend restart: Alfa subscription and E2E subscription persist unchanged. Browser visual smoke remains a manual pending pass (no browser tool in this environment); routes `/`, `/registro?planPriceId=…` returned 200 from the production build.

## 8. How to try it locally

```bash
# DB (already migrated): apply 108 on the isolated local DB only
DATABASE_URL=postgresql://nexo:secret@localhost:5432/nexo_saas_local \
  pnpm --dir backend exec prisma migrate deploy --schema=backend/prisma/schema.prisma
# Seed demo workspace + billing catalogue (idempotent)
DATABASE_URL=postgresql://nexo:secret@localhost:5432/nexo_saas_local \
SEED_TENANT_WORKSPACE=1 NODE_ENV=development \
  pnpm --dir backend run prisma:seed:dev
# Backend with simulated payments enabled (local only)
cd backend && DATABASE_URL=postgresql://nexo:secret@localhost:5432/nexo_saas_local \
  BILLING_FAKE_PAYMENTS_ENABLED=true node dist/server.js   # after `pnpm build`
# Frontend
pnpm --dir frontend build && pnpm --dir frontend start
```

Manual happy path: login as SUPER_ADMIN → `/platform/planes` (seeded demo plans already published) → open `/` → section **Planes** → *Elegir* → `/registro?planPriceId=…` → fill company data → *Continuar al pago simulado* → *Aprobar pago simulado* → invitation/login → `/admin/suscripcion`. Renewals/cancels are simulated from `/platform/suscripciones` (labelled). Beta (`bruno.beta@demo.local`) demonstrates the expired/denied state; Alfa (`ana.alfa@demo.local`) the active one. Demo passwords come from the existing workspace seed env (defaults documented there).

## 9. Limitations / exclusions honored

No real charges, Stripe/Mercado Pago, card storage, CFDI/tax stamping, tax rates, proration, coupons, usage-based automatic billing, inventory/catalog implementation, AI providers, production deploy, or shared-DB migration. Future modules (`inventory`, `catalog`) are configurable entitlements that grant nothing yet. Real provider webhooks replace the fake transport behind the same `processPaymentEvent` seam (signature verification to be designed with the real provider contract — none invented here).

## 10. Handoff to Phase 5

Phase 5 (Inventory) can start from a stable commercial boundary: plan entitlements already know the `inventory` module key, capability gating already crosses subscription+entitlement+capability+gate+RBAC, and budget projection points are documented in §3. Do not enable the module key as functional until inventory routes exist and pass the same authorization chain.
