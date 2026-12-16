# AI Provider Credential Management Design (Phase 2.8F.0)

**Status:** design only. No secret manager was provisioned, no credential was
read, no model, migration, permission or capability is created. This document
proposes a boundary; it does not implement it.

Related: `AI_PROVIDER_IDENTITY_AND_SECRET_BOUNDARY.md`,
`AI_PROVIDER_AND_EXTERNAL_EFFECTS_AUDIT.md`, `ADR-009`.

---

## 1. Problem

Today the effective credential paths are:

| Path | Storage | Retrieval | Versioning | Revocation |
| --- | --- | --- | --- | --- |
| WhatsApp line credentials | encrypted columns on `CommunicationLine` | decrypt in process, TTL cache | none | overwrite the column; cache TTL |
| LLM / multimodal keys | environment variables | `env.*` or `process.env.*` | deployment | redeploy |
| GCS / Document AI | Application Default Credentials | Google auth library | workload identity | IAM change |
| Google Drive | OAuth client + refresh token | env | none | rotate token |
| External tool auth | logical reference → empty catalogue → env | server-side catalogue | none | remove env var |
| Webhook verification | env + line metadata | direct compare | none | change value |

The audit confirmed: one application AES-256-GCM key protects the line
credentials, decrypted values live in a process map, and callers must opt into
cache bypass. There is no central owner, no version, no rotation history and no
read audit. A credential is also a *tenant* asset on `CommunicationLine` but a
*platform* asset in the environment, with no single rule for which one wins.

---

## 2. Goals and non-goals

**Goals**

1. One resolution boundary: domain code asks for a *logical reference* plus an
   owner scope and receives a short-lived credential handle, never a stored
   secret.
2. Store references, not credentials, in provider configuration.
3. Explicit owner scope (`platform`, `tenant`, `line`), with no silent
   cross-scope fallback.
4. Versioned credentials with rotation, suspension, revocation and audit.
5. Fail closed: an unavailable reference is an error, never an empty string or
   a global fallback.

**Non-goals**

- No billing, subscription or commercial plan.
- No secret manager provisioning in this phase.
- No migration of existing rows.
- No promise of retrospective revocation of requests already sent.

---

## 3. Alternatives

| Option | How it fits this repository | Strengths | Weaknesses |
| --- | --- | --- | --- |
| **A. GCP Secret Manager + Workload Identity** | The deployment already uses GCP (Cloud SQL, GCS, Pub/Sub, Cloud Tasks, Document AI, IAM `signBlob`). | Managed audit, versions, IAM per secret, no key material in the app; workload identity already the pattern for Document AI and GCS signing. | GCP coupling; per-read latency (mitigated by a short-lived cache); requires IAM design and provisioning later. |
| B. HashiCorp Vault | Infrastructure-agnostic. | Dynamic secrets, leases, strong audit. | New operational dependency, unseal/HA, another identity system; nothing in this repo uses it. |
| C. Kubernetes / platform secrets + env | Already partly used. | Simple. | No versioning or audit, env leakage, restart to rotate, no per-tenant granularity. |
| D. Keep application-encrypted PostgreSQL columns | Already implemented for lines. | Simple, transactional, tenant-scoped. | Encryption key becomes the crown jewel; no external audit; rotation is a key-rotation project; app memory holds plaintext. |
| E. Hybrid: references in DB, values in Secret Manager | References as metadata, values external. | Keeps tenant ownership visible in PostgreSQL and secrets out of it. | Two stores to keep consistent; reference lifecycle must be transactional. |

**Recommendation (pending approval):** **E**, backed by **A** in production.
Keep a *reference* row in PostgreSQL (owner scope, provider binding, version,
state) because ownership and authorization are tenant-domain facts that belong
with the tenant data. Keep the *value* in Secret Manager because it needs
versioning, audit and IAM. Do not store plaintext or app-encrypted values for new
providers. Existing `CommunicationLine` columns are wrapped behind the resolver
during a transition and are not copied into documents or logs.

This is a recommendation, not a selection: no secret backend is approved.

---

## 4. Contract

```ts
type CredentialOwner =
  | { scope: 'platform' }
  | { scope: 'tenant'; tenantId: string }
  | { scope: 'line'; tenantId: string; lineId: string };

type CredentialPurpose =
  | 'llm'
  | 'ocr'
  | 'storage'
  | 'messaging'
  | 'webhook_verification'
  | 'external_tool'
  | 'quotation'
  | 'browser';

interface CredentialResolver {
  resolve(input: {
    reference: CredentialReference;   // logical id, never a secret
    owner: CredentialOwner;           // exact scope
    purpose: CredentialPurpose;
    operation: string;               // closed provider operation key
    correlationId: string;
    bypassCache?: boolean;           // forced true for security-sensitive ops
  }): Promise<CredentialLease>;       // short-lived handle, not a raw string
}

interface CredentialLease {
  readonly reference: string;
  readonly version: number;
  readonly providerId: string;
  readonly owner: CredentialOwner;
  readonly expiresAt: Date;           // lease, not the provider secret lifetime
  use<T>(fn: (secret: string) => Promise<T>): Promise<T>; // no escape of the value
  dispose(): void;                    // zeroize best-effort
}
```

Rules:

- `resolve` is the **only** way domain code obtains a credential. A direct
  `process.env[...]` read for a provider credential is a defect.
- The raw value never enters a DTO, an error, a log, a prompt, a tool input or a
  persisted column.
- Resolution is exact-owner. A tenant-scoped request never resolves a platform
  or another tenant's credential. A documented platform fallback is allowed
  only for a named operation, and it must be recorded in the resolution result
  (`source: 'platform_fallback'`) and audited. Silent fallback is forbidden.
- `bypassCache` is forced by the resolver for `webhook_verification`,
  messaging sends and any operation tagged `security_sensitive`, not left to
  the caller.

---

## 5. Reference record (candidate model, not created)

| Field | Rule |
| --- | --- |
| `id` | UUID |
| `tenantId` | nullable only for platform scope; tenant-leading key when present |
| `lineId` | nullable; required for line scope |
| `providerId` | closed catalogue key |
| `purpose` | closed enum |
| `externalReference` | Secret Manager resource name or equivalent; never the value |
| `version` | monotonic per reference |
| `state` | `pending` \| `active` \| `suspended` \| `revoked` \| `deleted` |
| `policyDigest` | hash of the data-processing / egress policy at activation |
| `createdBy`, `createdAt`, `activatedAt`, `revokedAt` | audit |
| `rotationDueAt` | advisory only |

Uniqueness: `(tenantId, lineId, providerId, purpose, state=active)` at most one
active reference, enforced by a partial unique index. A version is immutable;
rotation inserts a new version and flips the active pointer in one transaction.

---

## 6. Lifecycle

```
pending → verified → active → suspended → active
                            ↘ revoked → deleted
active → rotated (new version active, previous revoked)
```

| Transition | Preconditions | Effect on in-flight work |
| --- | --- | --- |
| Register | provider in catalogue, owner scope known, policy digest present | none |
| Verify | non-destructive check (format / provider health without a commercial effect) | none |
| Activate | verified, unique active per scope, audit entry | new leases use it |
| Rotate | new version verified; old version revoked atomically | in-flight leases keep their version until lease expiry; **no retrospective revocation** |
| Suspend | operator permission; reason | new resolutions fail closed; existing leases expire |
| Revoke | operator permission; reason; irreversible | cache entries for the reference are invalidated; requests already sent cannot be unsent |
| Delete | revoked and past retention; no references remain | audit row retained |

Explicit limitation: revoking a credential stops *future* use. It cannot undo
an effect already delivered to a provider. Reconciliation, not revocation, is
the tool for an effect already in flight.

---

## 7. Caching and invalidation

- Cache key: `(reference, version, ownerScope, purpose)`, not just line id.
- TTL: short and bounded (seconds to a few minutes), configured centrally.
- Invalidation: on rotate/suspend/revoke, publish an invalidation event (the
  existing authorization-invalidation transport is a candidate) and also bump a
  `credential_epoch` row checked before each security-sensitive use.
- Security-sensitive operations bypass the cache.
- Correctness must not depend on invalidation convergence: the resolver checks
  the reference state in PostgreSQL (or a signed short-lived lease) at lease
  acquisition. This mirrors the `RB-INV` rule that invalidation is best-effort
  while authorization is authoritative.

---

## 8. Provider binding and operation binding

A credential is valid only for:

- the provider it was registered for (`providerId`),
- the purpose/operation class it was registered for,
- the owner scope.

Example: a WhatsApp line token cannot be used for Document AI even if both are
"API keys". The provider catalogue (§ `AI_EXTERNAL_TOOL_EXECUTION_BOUNDARY_DESIGN.md`)
declares the allowed operations; the resolver rejects a reference whose
provider/operation does not match.

---

## 9. Audit

Every resolution records: reference id, version, owner scope, purpose,
operation, actor/workload identity, correlation id, result (`resolved`,
`denied`, `unavailable`). It never records the value. Rotation and revocation
are audit events with actor and reason. Audit retention is subject to `D-RET`.

---

## 10. Migration posture (future, not this phase)

1. Wrap existing line reads behind the resolver without changing storage.
2. Dual-read (reference first, legacy column second) with an explicit
   `source` in the result.
3. Register references for each line and purpose, verify, activate.
4. Flip reads to reference-only, then stop writing legacy columns.
5. Revoke and delete legacy ciphertext after a retention period and with a
   verified rollback plan.

No step is authorized now. No backfill is run in this phase.

---

## 11. Open decisions

1. Secret backend: GCP Secret Manager (recommended), Vault, platform/env, or
   PostgreSQL-only.
2. Whether tenant administrators may manage *references* or only platform
   operators (the value is never tenant-visible).
3. Cache TTL and whether an epoch row is required in addition to invalidation.
4. Rotation authority and separation from AI-configuration authority.
5. Retention of credential audit rows (`D-RET`).
6. Treatment of legacy plaintext rows: reject, re-encrypt or migrate.

---

## 12. Implementation status (Phase 2.8F.1)

Implemented: the reference model, exact-owner resolver, operation-scoped lease,
closed operation/provider/purpose catalogues, version lifecycle, rotation,
revocation, audit types, DTO redaction, SecretStore port and deterministic fake.
The GCP adapter is explicitly unavailable. See
`AI_PROVIDER_CREDENTIAL_IMPLEMENTATION.md`,
`AI_CREDENTIAL_OWNERSHIP_AND_RESOLUTION.md`,
`AI_CREDENTIAL_VERSIONING_ROTATION_AND_REVOCATION.md` and
`AI_SECRET_BACKEND_ADAPTERS.md`.

Not decided: secret backend provisioning, tenant self-administration, cache TTL
final value, rotation authority separation beyond the four catalogue permissions,
`D-RET` retention, and legacy plaintext treatment. ADR-009 remains Proposed for
those.
