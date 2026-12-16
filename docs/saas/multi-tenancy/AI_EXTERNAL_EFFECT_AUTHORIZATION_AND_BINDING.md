# External Effect Authorization and Binding (Phase 2.8F.3)

**Status:** implemented boundary. Not wired into production callers; every
production operation is blocked and `EXTERNAL_EFFECTS_ENABLED` defaults false.
No external tool, provider or credential is enabled.

Related: `AI_EXTERNAL_OPERATION_CATALOG.md`,
`AI_EXTERNAL_EFFECT_BUDGET_INTEGRATION.md`,
`AI_EXTERNAL_EFFECT_FENCING_AND_RECOVERY.md`,
`AI_SECURE_TRANSPORT_AND_SSRF_BOUNDARY.md`, `ADR-009`.

---

## 1. Objective

Provide one server-side boundary through which a catalogued external operation
could be invoked only with a verified authorization decision, a durable effect
intent, an exact credential lease, a pre-dispatch budget hold and a fenced
outcome. The model can request a logical operation on a bound effect; it cannot
choose provider, method, URL, header, credential, budget reservation or result.

This phase delivers the boundary code, persistence, integrity triggers and
tests, not an execution adapter and not caller integration.

## 2. Entry point and required inputs

`ExternalEffectGateway.execute(input)` takes:

| Input | Purpose |
| --- | --- |
| `tenantId` | owning tenant; credential owner must not point at another tenant |
| `principal` | `{ kind: 'user'|'service'|'ai'|'system', id }` |
| `credentialOwner` | tagged credential owner (`platform`, `tenant`, `line`) |
| `effect` | existing aggregate kind + id (`workflow_step_effect`, `ai_tool_call`, `quotation_request`, `outbox_event`) |
| `operation` | closed catalogue operation key |
| `payload` | untrusted plain JSON object; data only |
| `attemptOrdinal` | positive integer attempt number for the effect |
| `correlationId` | bounded correlation id |
| `explicitIdempotencyKey` | required only for `provider_key` operations |

Inputs are validated before any side effect; invalid shape, ids, correlation or
owner scope raise `invalid_request` without reserving budget or opening a
binding.

## 3. Ordered boundary and denial semantics

The gateway enforces the following order:

1. **Global kill switch** (`EXTERNAL_EFFECTS_ENABLED`, default false):
   `gate_disabled`.
2. **Closed catalogue lookup**: unknown → `operation_unknown`; `blocked` →
   `operation_blocked`; missing controlled transport → `transport_unsupported`.
3. **Authorization port** (`ExternalEffectAuthorizationPort`): a caller-supplied
   port must check tenant capability (`external_tools`), permission
   (`tenant.tools.external.execute`), principal and resource ownership using
   live state. Denied → `unauthorized`. The gateway has no built-in privilege
   escalation and authorizes again before the provider call.
4. **Request policy**: rejects authority fields, excessive depth/nodes/size →
   `request_rejected`.
5. **Destination resolution**: validates HTTPS URL, port, hostname/IP classes
   and resolves once → `destination_blocked`.
6. **Credential intent resolution**: exact catalogued operation/owner/purpose
   through the 2.8F.1 `CredentialResolver`; failures →
   `credential_unavailable`.
7. **Budget hold before dispatch**: reserves catalogued units through 2.8F.2;
   budget failures → `budget_denied` or `incompatible_replay`.
8. **Durable binding commit** as `authorized` and then `in_flight` with its
   budget links and `authorized`/`dispatched` evidence, before any transport
   call. An identity collision returns the existing binding.
9. **Final pre-call revalidation**: authorization is checked again; the exact
   credential reference/version/purpose is re-resolved with `bypassCache: true`.
   Revocation or mismatch completes the binding `failed` without a call and
   releases the hold. Stale attempt tokens raise `fencing_rejected`.
10. **Controlled transport**: credentials are injected only inside the lease's
    `use()` callback and the lease is disposed afterwards.
11. **Untrusted output validation**: JSON + closed schema; injected authority
    fields are stripped before validation. Invalid output is `uncertain`, never
    `confirmed`.
12. **Fenced completion and budget settlement**: confirmed/failed/uncertain is
    written only by the owning attempt token; budget settlement follows.

HTTP classification in F.3: 2xx with valid schema → `confirmed`; definitive
4xx (except 408/429) → `failed` and hold released; 408/429/5xx, transport
errors, timeout and malformed/invalid 2xx body → `uncertain` with hold
retained. A credential-header policy failure before the transport writes
`failed` with `credential_header_rejected`.

## 4. Durable binding model

Migration 104 adds three additive tables (no existing table is altered except
adding the capability enum value and permission row):

### `external_effect_bindings`

Stores one attempt identity: tenant, effect kind/id, provider, operation,
credential reference id/version, attempt token, attempt ordinal, idempotency
mode/key, request hash, immutable `intent_snapshot`, principal kind/id,
correlation id, status, transport evidence fields and timestamps.

`intent_snapshot` contains the resolved destination policy, hostname, pinned
IP addresses, auth scheme, bounds and budget idempotency metadata — never a
secret, header value or full request body.

Composite integrity guarantees enforced by PostgreSQL triggers/FKs:

- the effect id exists and belongs to the same tenant for the named kind;
- the catalogue pair `(provider_id, operation)` exists;
- the credential belongs to that tenant (or is explicitly platform-scoped),
  matches the operation's provider and the catalogue's credential purpose;
- `attemptOrdinal`, credential version, request hash, status/evidence field
  combinations and JSON shapes are checked;
- effect identity, attempt token/ordinal, idempotency identity, request hash,
  intent snapshot, principal and correlation are immutable after insert;
- one binding per tenant/effect/attempt ordinal and one per
  tenant/provider/operation/idempotency key.

### `external_effect_budget_bindings`

Links one binding to the exact `usage_reservations` rows that fund it (one row
per unit). It is validated against the tenant, the catalogue budget operation,
provider, attempt ordinal, idempotency key, request hash, unit and an active
`reserved` hold; one reservation can back at most one effect binding.

### `external_effect_evidence`

Append-only evidence (`authorized`, `dispatched`, `response`, `denied`,
`contained`, with `revalidated` available in the enum). Rows contain bounded
metadata/reason/actor and never secret, header or response body values.
UPDATE and DELETE are rejected by trigger.

### Existing aggregates reused

`external_effect_bindings` references logical effect identities already owned
by `workflow_step_effects`, `ai_tool_calls`, `quotation_requests` or
`outbox_events`. No new workflow, outbox, queue, lease or dispatcher is
created, and no existing engine was modified to call the gateway.

## 5. Lifecycle

```
authorized ──► in_flight ──► confirmed
     │              ├──────► failed
     │              └──────► uncertain (terminal in F.3)
     ├──────────────► denied (terminal)
     └── (same status allowed for non-transitional updates)
```

- `in_flight` and terminal outcomes require at least one linked budget hold.
- `confirmed` requires transport evidence (`http_status`, `response_bytes`,
  `result_hash`, `finished_at`) and no error code.
- `failed`/`uncertain`/`denied` require `finished_at` and an error code, with
  no result hash (and no HTTP status for `denied`).
- Once terminal, a trigger rejects status changes in either direction.
- Fenced completion uses a conditional update matching tenant, binding,
  attempt token and `status = in_flight`; zero rows means stale and the gateway
  throws `fencing_rejected` without settling the budget.

## 6. Replay and conflicts

Replays are decided against the durable binding identity:

- same identity and same request hash: `confirmed`, `failed` or `uncertain`
  returns the stored outcome with `replayed: true` and no provider call, no
  new hold and no second settlement;
- `in_flight`: `in_flight_conflict`;
- different request hash/effect/attempt or evidence: `incompatible_replay` or
  `incompatible_replay` from the budget path;
- `denied` or `authorized`: `idempotency_conflict`;
- a replay path that reserved a fresh hold before discovering a differing
  existing identity releases that unused hold best-effort.

## 7. Default-off posture

- `env.EXTERNAL_EFFECTS_ENABLED` defaults `false`.
- `external_tools` capability defaults false per tenant and its global gate is
  the same flag; inserting an explicit enabled tenant row still has no effect
  while the global gate is off.
- Permission `tenant.tools.external.execute` exists as a catalogue row only,
  with no role or tenant grant.
- No production route, controller, OpenAPI operation, scheduler or worker calls
  the gateway. This is deliberate: F.3 is the boundary, not activation.

## 8. Evidence summary

- Unit suite exercises validation, default-off, blocked catalogue, hostile
  payload rejection, DNS pinning, credential failure/revalidation,
  budget-before-call, authorization revalidation, 4xx failure, replays,
  in-flight conflict, stale fence, key derivation and incompatible replay.
- Real PostgreSQL suite verifies catalogue immutability, capability posture,
  ownership/credential/budget/lifecycle/evidence triggers, real budget holds,
  real credential resolution with a fake secret store containing a synthetic
  sentinel, confirmed settlement with redaction, in-flight conflict, hostile
  and private destination refusal with no hold/binding, cross-tenant denial
  with released hold, live credential revocation (no send), and uncertain
  containment with retained hold and no auto-retry.
- 103 → 104 upgrade and fresh deploy are verified on disposable databases.

## 9. Non-claims and conditions

- No real provider, tool, SDK transport, browser, parser, OCR or multicotizador
  call exists; transport in tests is a fake or a local TLS server.
- No production wiring, HTTP API, OpenAPI change or admin surface exists.
- No crash-recovery, provider reconciliation or approval engine exists; see
  `AI_EXTERNAL_EFFECT_FENCING_AND_RECOVERY.md`.
- Settlement occurs after fenced completion in separate transactions; a crash
  between them can leave a terminal binding with an active hold. No automatic
  repair exists in F.3.
- External egress network policy and per-workload IAM remain operational
  gaps outside this phase.

---

## Phase 2.8F.4 status (2026-12-15)

Phase 2.8F.4 adds nullable `approval_request_hash`/`approval_input_digest` to the binding and a trigger that refuses `in_flight` for an approval-requiring operation without a consumed approval. The binding identity stays immutable.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.

## Phase 2.8F.5.4.1 update (2026-12-15)
`structured_extraction_job` is a closed effect kind (migration 107). The
binding has a nullable `structured_extraction_job_id` with a composite FK to
`structured_extraction_jobs(tenant_id,id)`, a CHECK tying it to `effect_id` and
the kind, and an owner trigger. `structured_extraction_dispatch_attempts`
records the immutable attempt identity and bounded provider receipt. No
`AiRun` is fabricated and no polymorphic reference is used.
See [F.5.4.1 acceptance](AI_PHASE_2.8F.5.4.1_ACCEPTANCE.md).
