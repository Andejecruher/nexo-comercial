# External Operation Catalogue (Phase 2.8F.3)

**Status:** implemented boundary. Every production external operation is
`blocked`, `external_tools` is default-false and the global gate is default-off.
No provider, tool, endpoint or credential is enabled.

Related: `AI_PHASE_2.8F.3_ACCEPTANCE.md`,
`AI_EXTERNAL_EFFECT_AUTHORIZATION_AND_BINDING.md`,
`AI_SECURE_TRANSPORT_AND_SSRF_BOUNDARY.md`, `ADR-009`.

---

## 1. Purpose

The catalogue answers one question before anything else: **which server-defined
operations exist, and may they be called at all?** Neither the model, a tenant
configuration nor a request body supplies a provider id, operation name, URL,
method, header or credential. The caller submits a closed operation name; the
catalogue supplies the rest.

The catalogue is closed and declarative:

- code model: `backend/src/services/external/external-operation.catalog.ts`;
- physical mirror: `provider_operation_catalog`, seeded by migration
  `00000000000104_external_effect_authorization_and_binding`.

Both must agree. Enabling an operation requires a code change to an entry and
a new migration that seeds/updates the physical row and a separate code change
that supplies a real destination, output schema and transport. Migration 104
installs a trigger that rejects every `INSERT`, `UPDATE` and `DELETE` on
`provider_operation_catalog`, so the seeded closed list cannot be changed with
DML at runtime.

## 2. Definition fields

| Field | Meaning |
| --- | --- |
| `providerId` | server-selected provider identity |
| `operation` | closed operation key accepted from callers |
| `purpose` | closed credential purpose from 2.8F.1 |
| `credentialOperation` | closed operation passed to `CredentialResolver` |
| `budgetOperation` | closed budget operation passed to `ResourceBudgetService` |
| `budget` | one or more `{ unit, quantity }` hold plans (positive integers) |
| `idempotencyMode` | declared provider idempotency capability |
| `transportProfile` | closed transport identifier |
| `availability` | `blocked` or `enabled`; every production row is `blocked` |
| `requiresHumanApproval` | true on every production row (approval is 2.8F.4) |
| `destination` | server-configured URL/method/auth/bounds, `null` while blocked |
| `outputSchema` | closed structural response schema, `null` while blocked |

`createExternalOperationCatalog` validates definitions and rejects:

- an unknown idempotency mode or transport profile;
- an empty budget plan or non-positive quantity;
- an `enabled` operation without `https_json` transport;
- an `enabled` operation without a destination and output schema;
- an `enabled` operation that requires human approval (unavailable in F.3);
- duplicate operation names.

## 3. Production catalogue (all blocked)

The 11 rows seeded in migration 104 and mirrored in
`PRODUCTION_EXTERNAL_OPERATIONS`:

| Provider | Operation | Purpose | Budget operation | Idempotency | Transport |
| --- | --- | --- | --- | --- | --- |
| multicotizador | `quotation.request` | quotation | `quotation.request` | `provider_key` | `https_json` |
| smtp | `email.send` | external_tool | `ai.tool` | `none` | `smtp_client` |
| gcp_pubsub | `pubsub.publish` | external_tool | `ai.tool` | `provider_key` | `managed_sdk` |
| gcp_cloud_tasks | `cloud_tasks.enqueue` | external_tool | `ai.tool` | `provider_key` | `managed_sdk` |
| browser_session | `browser.session` | browser | `ai.tool` | `provider_natural` | `browser_session` |
| google_document_ai | `ocr.document.process` | ocr | `document.process` | `provider_status_query` | `managed_sdk` |
| google_cloud_storage | `storage.object.read` | storage | `ai.tool` | `provider_key` | `https_json` |
| google_drive | `drive.file.export` | storage | `ai.tool` | `provider_key` | `https_json` |
| openai | `llm.generate` | llm | `ai.generate` | `provider_key` | `https_json` |
| anthropic | `llm.anthropic.generate` | llm | `ai.generate` | `provider_key` | `https_json` |
| nvidia | `llm.nvidia.generate` | llm | `ai.generate` | `provider_key` | `https_json` |

Every row has `availability = 'blocked'`, `requires_human_approval = true`,
`destination = null` and `outputSchema = null`. A blocked operation is rejected
with `operation_blocked` even when the global gate and tenant capability are
manually enabled.

`external_tool` remains blocked. External tool catalogue rows (`smtp`,
`gcp_pubsub`, etc.) are declarations for ownership and future approval only;
none is executable. Human-approval operations stay blocked until 2.8F.4
implements an approval aggregate and consumption fence.

## 4. Idempotency modes

Five closed values exist. Migration 104 accepts all five in the physical
catalogue check (`internal_only` is reserved and rejected by executable code
definitions today):

| Mode | Gateway idempotency key | Rule |
| --- | --- | --- |
| `provider_key` | caller supplies a bounded stable key (8–160 chars) | same key + same request hash replays; different payload is `incompatible_replay` |
| `provider_natural` | derived hash of `effect.kind:effect.id:attemptOrdinal` | safe retry identity declared by provider contract |
| `provider_status_query` | derived hash of `effect.kind:effect.id:attemptOrdinal` | status query is 2.8F.4 work; F.3 still never auto-retries uncertainty |
| `none` | derived per-attempt token | no provider dedupe claimed; uncertainty stays terminal |
| `internal_only` | reserved for future internal-only dedupe | rejected if used in executable definition |

An internal key never obliges a provider to dedupe. `uncertain` is terminal in
F.3 for every mode; no automatic retry or release occurs.

## 5. Request and response contracts

`external-transport.policy.ts` builds the canonical JSON request. Any key in
the payload matching an authority-shaped name (URL, method, headers,
authorization, token, secret, provider, operation, tenant, effect, budget
reservation, redirect, proxy, etc., after normalising separators) is rejected
outright with `request_rejected`. Depth is capped at 8 and nodes at 500, and
the serialized body must fit the destination `maxRequestBytes`.

`external-output.guard.ts` parses a 2xx provider body as untrusted JSON. It
strips authority-shaped fields recursively **before** validating the closed
schema; unknown object keys are rejected, not ignored. Text is data: it is
never fed back into a prompt, workflow definition or tool selection by this
module.

Only `https_json` has an executable transport in F.3. `managed_sdk`,
`smtp_client` and `browser_session` entries cannot dispatch and remain blocked.

## 6. Database and permission boundary

Migration 104 adds:

- `provider_operation_catalog` (composite PK `provider_id, operation`);
- the `external_tools` value to the closed `tenant_capability_key` enum;
- the permission catalogue row `tenant.tools.external.execute` (`module =
  tenant`, `is_system = true`, `is_active = true`). No role or tenant receives
  it; there is no runtime grant path;
- immutability trigger on the catalogue.

No HTTP route or OpenAPI change was added. There is no tenant-facing
administration API for the catalogue in this phase.

## 7. Evidence

Unit (`external-effect-boundary.test.ts`):

- every production entry is blocked with no destination or output schema;
- an enabled definition without destination/schema or requiring approval is
  rejected;
- production operations return `operation_blocked` even with the gate on.

PostgreSQL (`external-effect-boundary.postgres.test.ts`,
`external-effect-migration-upgrade.postgres.test.ts`):

- fresh deploy seeds exactly 11 rows, all blocked and requiring approval;
- `INSERT`/`UPDATE`/`DELETE` against the catalogue fails;
- `tenant.tools.external.execute` is seeded with zero role and tenant grants;
- `external_tools` enum value exists; capability is disabled globally and per
  tenant; even an explicitly inserted enabled row stays ineffective while the
  global gate is off;
- 103 → 104 upgrade preserves existing tenant/data rows and seeds the catalogue
  blocked without grants.

## 8. Non-claims

- No external tool or real provider operation is available.
- The physical catalogue is a declaration mirror, not a runtime admin UI.
- `provider_key` declares that a future provider accepts a key; F.3 does not
  prove any provider's actual deduplication semantics.
- No approval engine, reconciliation, parser/OCR engine, browser runner or real
  adapter exists.

---

## Phase 2.8F.4 status (2026-12-15)

Every production operation now also has an approval policy and a reconciliation evidence policy. All entries remain `blocked`; enabling one still requires a code change and a migration.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
