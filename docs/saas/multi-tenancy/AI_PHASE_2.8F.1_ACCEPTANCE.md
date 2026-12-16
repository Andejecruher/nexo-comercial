# Phase 2.8F.1 Acceptance - Credential Management, Secret Resolution and Service Identity Boundary

**Status:** implemented boundary with a non-productive secret backend. No
provider, tenant, capability, permission grant, IAM identity or secret is
enabled.

**Baseline:** 96 Prisma models, 64 enums, 102 migrations, last
`00000000000101_durable_quotation_cases`. After this phase: **99 models, 70
enums, 103 migrations**, last
`00000000000102_provider_credential_references`.

Related: `AI_PROVIDER_CREDENTIAL_IMPLEMENTATION.md`,
`AI_CREDENTIAL_OWNERSHIP_AND_RESOLUTION.md`,
`AI_CREDENTIAL_VERSIONING_ROTATION_AND_REVOCATION.md`,
`AI_SECRET_BACKEND_ADAPTERS.md`, `AI_LEGACY_CREDENTIAL_MIGRATION_PLAN.md`,
`AI_SERVICE_IDENTITY_REQUIREMENTS.md`, `ADR-009`.

---

## 1. Delivered

- Three metadata-only models and six enums, with physical owner coherence,
  composite line ownership FK, NULL-safe identity uniqueness, one active version,
  immutable identity, closed transitions, terminal revocation and append-only
  lifecycle evidence.
- A closed operation/provider/purpose/kind catalogue.
- A `SecretStore` port, deterministic fake, unavailable GCP adapter and
  fail-closed productive registry.
- `CredentialResolver` with explicit owner, authorization port, default-off
  gates, exact-owner lookup, PostgreSQL revalidation, bounded lease, redacted
  audit and a conservative cache.
- `CredentialLifecycleService` with transactional state + evidence, rotation,
  revocation and replay-safe transitions.
- A private-context line-resolution boundary and the campaign caller updates.
- Centralized `ANTHROPIC_API_KEY`, `NVIDIA_API_KEY` (readiness) and
  `GCS_SIGNER_SERVICE_ACCOUNT` reads.
- Four permission catalogue rows, with no grant and no tenant assignment.

## 2. Not delivered (explicit)

- No productive secret manager, SDK dependency, IAM or service identity.
- No migration of existing `CommunicationLine` values, no backfill, no dual-write.
- No HTTP administration endpoint (no approved tenant administration model and
  no productive backend; an endpoint accepting values is forbidden).
- No provider, model, OCR, parser, multicotizador or browser execution.
- No quota, budget, ledger, fairness, reconciliation or approval (2.8F.2+).
- No independent review.

## 3. Validation gate result - line fallback

The 2.8F.0 finding was **reproduced and confirmed** at the caller boundary: a
private context that omitted the tenant, or named a foreign/unknown line, could
be served a default or historical line, and the default line was cached under an
owner-agnostic key.

Minimal correction applied: `requireTenantOwnership` on the line context, no
default fallback after an unresolved explicit line, owner-scoped default cache,
and tenant-aware campaign callers. Historical callers that do not opt in keep
their legacy behaviour. Nine unit tests cover explicit tenant, omitted tenant,
missing, inactive and foreign lines, foreign external identifier, `allowDefault`
true/false, historical default and cache non-reuse.

## 4. Ownership and authorization evidence

- Platform, tenant and line owners are distinct tagged values; a malformed owner
  is rejected, never coerced.
- The PostgreSQL composite FK rejects a line credential whose line belongs to
  another tenant; the CHECK rejects incoherent scopes.
- Resolution never tries a second scope; a credential id is never authority.
- The authorization port is default-deny; there is no implicit Owner grant.
- Gates are default-off.

## 5. Versioning, rotation, revocation evidence

- `registered -> verified -> active -> suspended -> active`, plus terminal
  `revoked -> retired`; `revoked -> active` is physically rejected.
- One active version per credential (partial unique index).
- Rotation revokes the previous active version and activates the verified new
  one in one transaction; replay is a no-op.
- Revocation is authoritative for future resolutions; a warm cache cannot revive
  it.
- No atomicity between PostgreSQL and an external Secret Manager is claimed.
- No external secret is created, rotated or deleted.

## 6. Secret backend evidence

- Fake backend covers available, missing, missing version, disabled, permission,
  timeout, rotation, revocation and unavailable scenarios.
- GCP Secret Manager adapter is `available = false` and throws
  `SecretStoreUnavailableError`; no HTTP imitation exists.
- The productive registry contains only that unavailable adapter.

## 7. Privacy and redaction evidence

- No secret value is persisted in the new tables (synthetic sentinel assertion).
- Audit events and DTOs have no value/header/token field; the sentinel is absent
  from serialized audit and lifecycle evidence.
- Reference grammar rejects `=`/`@`/whitespace, physically and in the port.
- Cache stores the value in process memory only; physical erasure is not claimed.

## 8. Regression evidence

Commands (from `backend/` unless noted):

```
npx prisma validate
npx prisma generate
npx tsc --noEmit
npx tsc --noEmit -p tsconfig.test.json
npm run build
NODE_OPTIONS=--max-old-space-size=6144 npx eslint "src/**/*.{ts,tsx}"
NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=6144" npx jest --config jest.config.js --runInBand
NODE_OPTIONS="--experimental-vm-modules --max-old-space-size=6144" npx jest --config=jest.postgres.config.js --runInBand
cd ../frontend && npx tsc --noEmit && npm run test:run && npm run build
```

| Check | Result |
| --- | --- |
| Prisma validate / generate | pass |
| Fresh migration (all 103, disposable DB) | pass |
| Upgrade 101 -> 102 with real data | not run; a fresh deploy applies 101 then 102 in order, and 102 is additive with no backfill |
| Backend typecheck | pass |
| Backend test typecheck | pass |
| Backend lint | 0 errors, 3 pre-existing warnings |
| Backend build | pass |
| Backend suite | **2305 passed, 3 skipped, 0 failed** (baseline 2277 + 28 new: 19 credential unit, 9 line-resolution) |
| PostgreSQL suite (full run) | 1058 passed, 2 failed, 1 skipped |
| PostgreSQL re-run after fix | 2 affected suites **63/63 passed**; credential suite **9/9 passed** |
| Frontend suite | **674 passed** |
| Frontend typecheck / build | pass |

The two PostgreSQL failures were in campaign suites and were caused by the
stricter private line boundary surfacing a generic resolver error where the
tests expected the existing domain 404. The boundary was kept; the campaign
service now maps an unresolvable private line to `AppError.notFound`, with the
same 404 for foreign, historical and unknown lines. Both suites then passed.

Omissions (honest): the complete PostgreSQL suite was not re-run end-to-end
after those two suites were fixed; all other 87 suites had already passed. No
independent review was performed. No real Secret Manager, provider or IAM was
contacted.

## 9. Verdicts

**A. Credential ownership and isolation - APPROVED WITH EXPLICIT CONDITIONS.**
Physical owner coherence and exact-owner lookup are implemented and tested.
Conditions: productive IAM identities, tenant-administration decision, and a
real backend before any provider use.

**B. CredentialResolver and authorization - APPROVED WITH EXPLICIT CONDITIONS.**
The boundary is single, default-deny and gate-controlled. Conditions: a real
`CredentialAuthorizationPort` implementation, an approved administration route,
and no reuse of `tenant.ai.execution` as secret authority.

**C. Versioning, rotation and revocation - APPROVED WITH EXPLICIT CONDITIONS.**
Lifecycle, terminal revocation, single active version and concurrency are
evidenced. Conditions: external-store rotation is non-atomic and needs an
operational runbook; provider-side revocation is not implemented; `D-RET`
retention is undecided.

**D. SecretStore and backend readiness - APPROVED WITH EXPLICIT CONDITIONS.**
The port and fake are complete; the productive adapter is explicitly
unavailable. Conditions: dependency approval, project/reference allowlist, IAM,
timeouts and real backend tests.

**E. Legacy compatibility and line fallback - APPROVED WITH EXPLICIT CONDITIONS.**
The fallback risk is confirmed and minimally corrected; `decryptOrRaw` is
preserved and not imported. Conditions: the legacy migration plan is not
executed; plaintext legacy treatment remains open.

**F. Operational identities - BLOCKED BY INSUFFICIENT EVIDENCE.** No per-workload
service account, IAM binding, workload identity or negative isolation test
exists. `RB-IDENTITY` remains open.

**G. Adversarial security, privacy and regression - APPROVED WITH EXPLICIT
CONDITIONS.** Unit and PostgreSQL adversarial cases pass; no sentinel leaks.
Conditions: independent review (`D-REVIEW`), more adversarial rows (forged
actor/principal), and real-backend negative tests.

**H. Readiness for Phase 2.8F.2 - APPROVED WITH EXPLICIT CONDITIONS.**
Owner scope, version identity and the resolver contract are stable enough for
budget work. Conditions: 2.8F.2 must not assume a productive backend, must reuse
the owner model, and must not grant capabilities.

**I. Commercial authorization - BLOCKED BY INSUFFICIENT EVIDENCE.** No provider
is approved, no productive secret backend exists, no IAM separation is proven,
and the tenant/legal/provider decisions remain open.

## 10. Open items

- `RB-IDENTITY`, `RB-INV`, `RB-LIMITS`, `RB-CAPACITY`, `D-REVIEW`, `D-RET`.
- Productive secret backend and its dependency/IAM approval.
- Tenant vs platform administration of references.
- Legacy credential migration execution.
- Provider policy and data-processing approvals.
- Project/namespace allowlist in the future GCP adapter.

## 11. Non-claims

- No GCP Secret Manager availability.
- No IAM separation.
- No cache that revokes a provider-side key.
- No atomic distributed rotation.
- No commercial authorization.
- No Phase 2.8F.2 work.
