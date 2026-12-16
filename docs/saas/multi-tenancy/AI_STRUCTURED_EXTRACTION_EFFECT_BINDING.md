# Structured Extraction Effect Binding (Phase 2.8F.5.4.1)

## 1. Decision

`StructuredExtractionJob` is an authorized external-effect aggregate, added as
the closed enum value `structured_extraction_job` in migration 107. It is not
an `AiRun`, not a workflow execution and not a new effects engine: it reuses
the existing durable `external_effect_bindings`, budget hold links and
append-only evidence.

## 2. Verifiable ownership, not polymorphism

`external_effect_bindings` gains a nullable
`structured_extraction_job_id UUID` with:

- a composite foreign key `(tenant_id, structured_extraction_job_id)` →
  `structured_extraction_jobs(tenant_id, id)`;
- a CHECK requiring the column exactly when
  `effect_kind::text = 'structured_extraction_job'` and requiring
  `structured_extraction_job_id = effect_id`;
- the existing owner trigger extended (text comparison, because the enum value
  was added in the same migration transaction) to prove the job belongs to the
  binding tenant.

There is no generic `(kind, id)` reference without integrity: the tenant is
part of the foreign key, and a cross-tenant job cannot be bound.

## 3. Durable attempt identity

New table `structured_extraction_dispatch_attempts`:

| Column group | Guarantee |
| --- | --- |
| `tenant_id`, `job_id`, `binding_id`, `attempt_ordinal`, `attempt_token` | Unique per job/attempt and per binding; composite FKs to the job and the binding |
| `adapter_version`, `provider_id`, `model`, `request_hash`, `request_digest`, `schema_digest` | Immutable identity (trigger) |
| `provider_response_id`, `provider_request_id`, `reported_model`, `provider_status` | Bounded receipt metadata, write-once |
| `input_tokens`, `output_tokens`, `cached_input_tokens`, `reasoning_tokens`, `usage_source` | Measured usage; breakdown columns are never added to totals |
| `outcome`, `finished_at` | One-way: `dispatched` → one terminal outcome |

A trigger proves the attempt's binding is the same structured job. The row is
created after the binding is `in_flight` and before transport; a failure to
persist it prevents the provider call.

## 4. Migration discipline

Migration 107 is additive; 102–106 are untouched. The provider catalogue is
immutable at runtime, so the migration temporarily disables its trigger,
inserts exactly one BLOCKED row and re-enables it. No existing operation is
enabled, no grant is created and no row is backfilled.

## 5. Evidence

`backend/src/__tests__/postgres/structured-extraction-effect-upgrade.postgres.test.ts`
performs a real 106 → 107 upgrade on a disposable database: the tenant is
preserved, the new operation is blocked, the catalogue rejects runtime
insert/update, the column and constraints exist, the enum value exists, and an
attempt with an unbound job/binding is rejected.

## 6. Limits

- No end-to-end PG test dispatches a real extraction job through the gateway.
- Effect binding and budget settlement are separate transactions; a crash
  between them leaves holds to be settled from durable receipt evidence.
  `D-REC` remains open.

## Phase 2.8F.5.4.1.1 update (2026-12-15)
Lease recovery now consults the durable binding and attempt receipt. A binding
in `in_flight`/`uncertain`/`confirmed` or any dispatched attempt prevents a new
invocation; a persisted result is adopted only when its tenant/source/schema/
extractor pins match the job. See
[F.5.4.1.1 acceptance](AI_PHASE_2.8F.5.4.1.1_ACCEPTANCE.md).
