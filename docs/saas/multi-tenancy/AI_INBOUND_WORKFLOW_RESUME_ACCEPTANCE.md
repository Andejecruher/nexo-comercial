# Inbound Workflow Resume Acceptance (Phase 2.8E.1)

Status: accepted with explicit conditions. Evidence is executable, not a
textual claim. No real provider, credential, document or tenant was used.

## 1. Environment

- Disposable PostgreSQL 16 (Docker), isolated database per suite, every
  migration applied from an empty database.
- Real signed WhatsApp webhooks against a real Express router, real HMAC per
  line, real ingestion transaction, real Prisma triggers.
- Two tenants (A/B), two lines of tenant A (A1/A2), one line of tenant B (B1).
- Workflow graphs contain no AI step, so any `AiRun` would be an unauthorized
  side effect.

## 2. Primary evidence

`backend/src/__tests__/postgres/inbound-workflow-resume.postgres.test.ts`
(15 tests, all passing):

| Guarantee | Test |
| --- | --- |
| Authenticated own inbound | `resumes exactly the bound wait from a signed webhook without transferring authority` |
| Invalid signature / other line's signature / missing | `rejects a wrong signature and a signature valid only for another line` |
| Line metadata manipulation | `binds to the line that actually received the message, not to manipulated metadata` |
| Foreign message id | `never turns a message id owned by another tenant into an event for this tenant` |
| Forged payload tenant | `ignores a tenantId supplied by the webhook payload` |
| Incompatible line reconstruction | `rejects an event reconstructed from an incompatible line` |
| Producer idempotency / incompatible replay | `is idempotent for a replayed webhook and an incompatible external id` |
| Insufficient payload / schema | `keeps the wait waiting when the expected schema cannot be satisfied` |
| Handover active | `contains the event while a human owns the conversation` |
| Expiration | `never resumes an expired wait` |
| Two concurrent consumers | `consumes one event once with two concurrent consumers` |
| Production gate off | `does not produce an event when the production gate is closed` |
| Early event / commit-order race | `loses nothing when the message event commits before the wait row` |
| Original authority revoked | `revokes the wait when the original principal loses authority` |
| Real crash before/after commit | `commits the inbound event atomically across a real process crash` |

The crash test spawns an independent Node process with its own Prisma
connection, records the event inside a transaction and SIGKILLs itself before
commit; PostgreSQL rolls back. A second child commits and the event is durable.

## 3. Adjacent evidence

- `workflow-waits.postgres.test.ts`: 34/34, including manual resume, foreign
  wait 404, capability/gate revocation, cancellation race, two-process
  consumption, crash during consumption, late/duplicate events and the
  allowlisted wait DTO.
- `workflow-waits-upgrade.postgres.test.ts`: 4/4, upgrade from a 95 schema with
  real execution evidence to the full chain (including the 98 catalogue row).
- `meta-signature-rotation.test.ts`: per-line HMAC, rotation, disabled line and
  batched payloads.

## 4. Conditions

1. The production gate stays off; no tenant, line, capability or grant is
   enabled.
2. The wait payload schema for real inbound content is a product decision; a
   wait that needs a field the message does not provide stays waiting.
3. Human control is contained, not fully transferred: assignment, approval and
   return of control are 2.8E.2.
4. Attachment binding for AI steps is 2.8E.3.
5. Adversarial row #9 (close a foreign ticket through a workflow tool) remains
   PARTIAL and is deferred to 2.8E.2, because closing is a handover effect.
6. `D-REVIEW`, `D-RET`, `D-REC`, `RB-INV`, `RB-IDENTITY`, `RB-LIMITS`,
   `RB-CAPACITY`, `RB-WF-EVENTS` and `RB-WF-AUTONOMY` remain open.
