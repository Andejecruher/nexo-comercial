# Conversational and Document Final Security Review (Phase 2.8E.6)

Scope: a separate security review of the 2.8E implementation (inbound,
handover, document processing, extraction, quotation cases, workflow
integration, recovery). It is a self-review by the implementing agent; it is
**not** an independent security audit (`D-REVIEW` remains a commercial
blocker).

Classification used per finding: **confirmed vulnerability**, **potential
risk**, **operational limitation**, **insufficient evidence**, **dismissed**.

## 1. Findings

### E6-F01 - Declared quotation worker had no constructed consumer

- Severity: Medium (operational integrity).
- Classification: **confirmed defect (operational)**, corrected in 2.8E.6.
- Files: `backend/src/worker.ts`,
  `backend/src/services/workflows/workflow-consumer-runtime.ts`,
  `backend/src/routes/index.ts`.
- Evidence: `QuotationService.processNext` existed but nothing in production
  wiring called it; `consumerAvailable: () => env.QUOTATION_REQUEST_WORKER_ENABLED`
  trusted a bare flag, unlike the AI/document/extraction bindings.
- Preconditions: quotation case gate and simulated adapter gate enabled and a
  ready case requested. All gates are default-off.
- Impact: a request could be durably admitted with no worker to execute it,
  violating the "never admit work nothing would execute" invariant.
- Reproduction: enable both quotation gates, set
  `QUOTATION_REQUEST_WORKER_ENABLED=true`, request a quotation, observe a
  `pending` request with no consumer.
- Correction applied: a quotation consumer is constructed behind the three
  gates and registered as `quotation-worker`; the runtime fails closed when the
  gate is on without a consumer. Two unit tests cover the binding.
- Status: **corrected**, typecheck and unit tests re-run.

### E6-F02 - Concurrent human confirmation could overwrite a decision

- Severity: High if present (integrity of a human decision).
- Classification: **confirmed defect previously corrected**, verified here.
- File: `backend/src/services/extraction/structured-extraction.repository.ts`
  (`confirmField`).
- Evidence: the update is a conditional `updateMany` with `decidedAt: null` and
  a confirmable-state predicate inside the transaction; the loser observes the
  committed state and changes nothing.
- Preconditions: two concurrent confirmations on the same field.
- Impact: without the predicate both could win and the last writer would
  silently replace the first human decision.
- Reproduction: `structured-extraction.postgres.test.ts` -
  "serializes two concurrent confirmations and preserves the original value"
  and "physically forbids rewriting a confirmed field content".
- Correction: already applied in 2.8E.5; no further change.
- Status: **closed**, regression passing.

### E6-F03 - Authorization invalidation is convergent, not instant

- Severity: Medium.
- Classification: **operational limitation** (known, open).
- Evidence: `RB-INV`; p95 latency under load was previously 6977 ms against a
  5000 ms threshold, with an isolated rerun at 1477 ms.
- Impact: a revoked principal may keep a stale positive cache briefly.
  Authoritative document/extraction/quotation boundaries re-check membership,
  permission, capability and gate per operation, so revocation is still denied
  at the boundary.
- Status: **open**. A passing regression does not close it.

### E6-F04 - Quotation request claiming is not tenant-fair

- Severity: Low.
- Classification: **potential risk / operational limitation**.
- File: `backend/src/services/quotations/quotation.repository.ts` (`claimNext`).
- Evidence: global `created_at` FIFO with `FOR UPDATE SKIP LOCKED`; it does not
  use the `(tenant_id, work_class)` cursor of migration 97.
- Impact: a large backlog from one tenant can delay another tenant's requests.
- Preconditions: multiple tenants with asymmetric backlogs and the gates on.
- Correction proposed: a per-tenant fairness cursor or quota before rollout.
- Status: **open**, documented, not fixed (needs a design decision).

### E6-F05 - No independent security review

- Severity: High for rollout.
- Classification: **insufficient evidence**.
- Evidence: `INDEPENDENT_SECURITY_REVIEW.md` - no independent reviewer was
  available; the parent-produced analysis cannot substitute for it.
- Status: **open** (`D-REVIEW`).

### E6-F06 - No retention decision

- Severity: Medium.
- Classification: **insufficient evidence**.
- Evidence: `DATA_RETENTION_AND_MAINTENANCE.md`; `D-RET` open. Documents,
  pages, extracted fields, evidence, snapshots, results and events are retained
  durably with no approved legal period.
- Status: **open**.

### E6-F07 - No uncertain-effect reconciliation

- Severity: Medium.
- Classification: **operational limitation**.
- Evidence: `uncertain` is terminal and keeps its identity; no administrative
  reconciliation exists (`D-REC`), and none is authorized.
- Status: **open**, deferred to 2.8F.

### E6-F08 - No service identity separation

- Severity: Medium.
- Classification: **operational limitation** (`RB-IDENTITY`).
- Evidence: workers share the database role; no per-workload identity.
- Status: **open**.

### E6-F09 - Partial reference-case variants

- Severity: Low.
- Classification: **insufficient evidence**.
- Evidence: variants C (inbound resume in the quotation graph), L (dedicated
  deadline/case-preservation) and M (new authorized execution policy) are
  PARTIAL in `AI_DOCUMENT_QUOTATION_END_TO_END_VERIFICATION.md`.
- Status: **open**, not claimed as direct evidence.

### E6-F10 - Permission reuse across document and commercial domains

- Severity: Low now, Medium for rollout.
- Classification: **potential risk**.
- Evidence: document, extraction and quotation surfaces reuse
  `tenant.messaging.read`, `tenant.ai.execution`, `messaging_media` and
  `workflows_execution`.
- Impact: a holder of generic messaging-read plus AI-execution permissions can
  reach document and quotation surfaces once gates are enabled.
- Correction proposed: evaluate dedicated permissions as a rollout requirement.
- Status: **open**, no permission created.

### E6-F11 - Quotation recovery and deadline expiry were not wired

- Severity: Medium (durable recovery).
- Classification: **confirmed defect (operational)**, corrected in 2.8E.6.
- File: `backend/src/worker.ts`; `quotation.repository.ts`.
- Evidence: `recoverExpired` and `expireDeadlines` existed on
  `QuotationRepository` but no production code called them; the quotation
  consumer only called `processNext`. Unlike the AI, workflow, document and
  extraction workers, nothing reclaimed an expired lease or terminated an
  overdue request.
- Preconditions: quotation gates enabled and a request whose lease or deadline
  expired.
- Impact: a request could stay `running` or `pending` forever, blocking the
  case and defeating the deadline guarantee. It did not reactivate a terminal
  state.
- Reproduction: claim a request, expire its lease by SQL, observe no recovery
  without an explicit call.
- Correction applied: the consumer cycle calls `expireDeadlines()` and
  `recoverExpired({ maxAttempts: 3 })` before `processNext`; a PostgreSQL test
  asserts lease recovery, `timed_out` on deadline expiry and no re-claim.
- Status: **corrected**, test passing.

## 2. Dismissed

- "The tenant can be supplied by the body": dismissed - controllers parse
  allowlisted bodies with Zod and never read `tenantId`/`userId` from input.
- "A read permission grants write": dismissed - every mutation requires the
  read authority plus capability and gate.
- "AI execution grants commercial authority": dismissed - readiness,
  ownership, snapshot and gates are re-checked per operation.
- "The fake adapter can be mistaken for a real provider": dismissed in
  non-production - results are labelled simulated and the production wiring uses
  only the fake behind a separate gate; a real adapter does not exist.

## 3. Verdict

**APPROVED WITH EXPLICIT CONDITIONS** for the technical, non-commercial
boundary, with confirmed operational defects corrected (E6-F01, E6-F11) and one
verified prior correction (E6-F02). The security posture for a commercial
rollout remains **BLOCKED BY INSUFFICIENT EVIDENCE** because `D-REVIEW`,
`D-RET`, `D-REC`, `RB-INV`, `RB-IDENTITY` and capacity are open.
