# Service Identity Requirements (Phase 2.8F.1)

**Status:** target contract documented. No IAM, service account or workload
identity is provisioned. `RB-IDENTITY` remains **open**.

---

## 1. Two questions, never merged

1. **Workload identity:** the process/deployment identity that reaches
   PostgreSQL, storage, queues and the secret manager.
2. **Commercial principal:** the tenant, user or AI principal whose authority
   justifies an operation.

A database service account never grants a tenant permission. A tenant owner
never grants infrastructure access.

## 2. Per-workload contract

| Workload | May reach | Must not have |
| --- | --- | --- |
| API | tenant-scoped PostgreSQL context, auth verification, inbound OIDC, outbound enqueue | provider secret beyond a lease; storage admin |
| Inbound | inbox claim, tenant/line resolution, enqueue | outbound provider credential; document storage admin |
| Outbox | outbox claim, messaging line lease, provider send | LLM/OCR credential; IAM signer |
| Workflow | workflow rows, tenant-scoped domain tool adapter | raw provider secret; cross-tenant query |
| AI | AI run claim, LLM lease, tool authorization | messaging send token except an authorized tool; OCR credential |
| Document | document rows, private object read, parser spawn | external provider credential; signer; LLM key |
| Extraction | extraction rows, page text, extraction lease | document storage admin; messaging credential |
| Quotation | quotation rows, quotation adapter lease | LLM key; messaging token; OCR key |
| Reconciliation | effect evidence read, decision write, dedicated permission | blanket retry; provider mutation without contract |
| Retention | eligible rows/objects delete, audit | provider calls; tenant reads beyond retention scope |
| Parser (isolated) | compute only: bytes in, pages out | network, PostgreSQL, secrets, tenant identifiers |
| Browser runner (future) | sandbox, one injected lease, allowlisted domains | ambient tenant token; arbitrary navigation; other sessions |

## 3. Credential access rule

- A workload receives one operation-scoped lease, not the environment.
- The parser sandbox environment is empty except locale and bounded config.
- No provider secret is inherited by a child process.
- The fake SecretStore is never a production identity; the GCP adapter is
  unavailable until IAM exists.

## 4. Status and closure criteria

`RB-IDENTITY` cannot be closed by this phase. Evidence still required:

1. deployed per-workload identities;
2. least-privilege IAM bindings;
3. a negative test showing a compromised parser cannot reach PostgreSQL or a
   provider;
4. an independent review.

The credential metadata boundary is ready for those identities; the identities
themselves do not exist.

## 5. Phase 2.8F.5.3 update

A concrete per-workload access design and a non-executed IAM runbook now exist
in `AI_GCP_SERVICE_IDENTITY_AND_IAM_RUNBOOK.md`. It adds candidate identities
for the API, AI worker, structured extraction worker, quotation worker,
outbox, workflow worker, reconciliation, retention, parser and OCR, and
separates `versions.access` (value) from metadata, listing, creation,
version addition, enable/disable/destroy and IAM administration.

No identity was created, no binding was granted, and the runtime remains
default-off. Parser and OCR keep **no** Secret Manager access. `RB-IDENTITY`
remains **open** until deployed identities, least-privilege bindings, negative
IAM tests and an independent review exist.

## 6. Phase 2.8F.5.3.1 runtime note

The application runtime is now pinned to Node.js 24.24.0 LTS (tag + digest) in
the Dockerfiles, CI and `.nvmrc`. This changes the Node binary only: the
document parser/OCR sandbox remains an independent, contained runtime with no
Secret Manager access, and no workload identity was provisioned. `RB-IDENTITY`
is still open.
