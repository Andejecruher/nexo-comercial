# AI Provider Identity and Secret Boundary (Phase 2.8F.0)

**Status:** design only. No service identity, IAM binding, secret or permission
is created. `RB-IDENTITY` stays open.

Related: `AI_PROVIDER_CREDENTIAL_MANAGEMENT_DESIGN.md`,
`AI_EXECUTION_IDENTITY_AND_PRINCIPALS.md`, `AI_SECURITY_MATRIX.md`.

---

## 1. Two different questions

1. **Who is the workload?** A process identity (service account, pod, OS user)
   used to reach infrastructure: PostgreSQL, object storage, secret manager,
   queues.
2. **Who is the commercial principal?** The tenant, user or AI principal whose
   authority justifies an operation.

They are never interchangeable. A worker holding a database service account
does not thereby hold a tenant permission, and a tenant owner cannot grant a
worker infrastructure access. This document is about (1); authorization is
about (2).

---

## 2. Workload inventory and proposed least privilege

| Workload | Needs | Must not have |
| --- | --- | --- |
| API | PostgreSQL (tenant-scoped via request context), auth verification, inbound push OIDC, outbound enqueue | provider secrets beyond the resolver lease; direct storage admin |
| Inbound worker | inbox claim, tenant/line resolution, enqueue | outbound provider credentials; document storage admin |
| Outbox worker | outbox claim, line credential lease (messaging), provider send | document/OCR/LLM credentials; IAM signer |
| Workflow worker | workflow execution rows, domain tool adapter (tenant-scoped) | raw provider secrets; cross-tenant queries |
| AI worker | AI run claim, LLM credential lease, tool authorization | messaging send token (except through an authorized tool), OCR credentials |
| Document worker | document processing rows, private object read, parser sandbox spawn | any external provider credential; signer; LLM key |
| Structured extraction worker | extraction rows, page text, extraction provider lease | document storage admin, messaging credential |
| Quotation worker | quotation rows, quotation adapter credential lease (future) | LLM key, messaging token, OCR key |
| Reconciliation | read effect evidence, write reconciliation decision, dedicated permission check | blanket retry, provider mutation without a contract |
| Retention | delete eligible rows/objects, audit | provider calls, tenant data reads beyond retention scope |
| Isolated parser | compute only: bytes in, pages out | network, PostgreSQL, secrets, tenant identifiers |
| Future browser runner | browser sandbox, injected credential lease, allowlisted domains | ambient tenant token, arbitrary navigation, other tenants' sessions |

Today these are mostly one application process plus a worker entrypoint; the
separation is proposed, not implemented. PostgreSQL roles are not yet per
workload.

---

## 3. Environment-level credentials observed

Names only (values never read):

- Database: `DATABASE_URL`, `PRISMA_CONNECTION_LIMIT_*`.
- Storage: GCS bucket names, `GCS_SIGNER_SERVICE_ACCOUNT`, ADC.
- Document AI: project/location/processor ids, ADC.
- Inbound: `PUBSUB_PUSH_AUDIENCE`, `PUBSUB_PUSH_SERVICE_ACCOUNT_EMAIL`.
- Dispatch: `TASKS_SERVICE_ACCOUNT_EMAIL`.
- Providers: `NVIDIA_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
  `WHATSAPP_*`, `MAILTRAP_API_TOKEN`.

ADC is shared by GCS, Document AI and IAM signing. That is convenient but means
one workload identity can currently reach several providers. Per-workload
service accounts are the target.

---

## 4. Boundary rules

1. **No ambient tenant token in a provider call.** A document parser, OCR
   call or model call receives content and a bounded operation descriptor, not
   a tenant session or permission set.
2. **No provider secret in a child process.** The parser sandbox environment is
   empty except locale and bounded configuration.
3. **Credential lease is operation-scoped.** The lease names provider,
   operation and owner; it cannot be reused for another operation.
4. **Infrastructure identity does not imply commercial authority.** Every
   effect still checks tenant status, membership, permission, capability, gate
   and resource binding.
5. **No shared tenant-wide provider credential across workers** when a
   per-line or per-tenant reference exists.
6. **Secret injection over ambient environment.** A browser runner or tool
   process receives one short-lived secret for one operation, never the whole
   environment.

---

## 5. RB-IDENTITY status

`RB-IDENTITY` remains **open**. This phase provides a target model and no
operational evidence: there are no per-workload service accounts, no IAM
bindings, no workload identity federation configured, and no test proving that
one workload cannot use another's credential. It must not be declared closed.
Closure requires deployed identities, least-privilege IAM, a negative test (a
compromised parser cannot reach PostgreSQL or a provider), and an independent
review.

---

## 6. Provider ownership matrix (current vs target)

| Provider | Current owner | Current identity | Target owner | Target identity |
| --- | --- | --- | --- | --- |
| WhatsApp lines | tenant (line rows) / platform env | app key + line token | line | line credential lease |
| LLM | platform | env key | platform or tenant (policy) | LLM worker lease |
| Document AI OCR | platform | ADC | platform, only for approved data | document OCR workload |
| GCS | platform | ADC | platform bucket; tenant prefix | storage workload |
| GCS signer | platform | ADC + signer SA | platform | signer workload |
| Drive | platform | OAuth refresh | platform | export workload |
| External tools | tenant (`AiTool`) | empty catalogue | tenant reference | tool runner lease |
| Quotation | tenant case | none (fake) | tenant case | quotation worker lease |
| Browser (future) | none | none | tenant session | browser runner lease |

---

## 7. Open decisions

- Secret backend and whether PostgreSQL keeps reference rows.
- Per-workload service accounts vs one application identity.
- Whether tenant-owned provider references are administered by tenants or only
  by platform operators.
- How a browser runner receives a session secret without ambient credentials.
- IAM for the parser sandbox (none by default).

---

## 8. Implementation status (Phase 2.8F.1)

A `SecretStore` port and a `CredentialResolver` now exist with explicit owner
scopes and no silent fallback. The parser sandbox and per-workload identities are
still a target: no IAM exists. `RB-IDENTITY` remains open. See
`AI_SERVICE_IDENTITY_REQUIREMENTS.md`.

## 9. Implementation status (Phase 2.8F.5.3)

The GCP Secret Manager adapter now implements the port, but the SDK is not
installed (version/runtime incompatibility) and the gate is off. The adapter
accepts only a closed logical reference plus the resolver's owner/provider/
purpose context; it never accepts a platform resource name, endpoint or
credential from a model or HTTP payload. Parser and OCR still receive bytes
only and no secret access. No provider was enabled. See
`AI_GCP_SECRET_MANAGER_ADAPTER_IMPLEMENTATION.md` and
`AI_PHASE_2.8F.5.3_ACCEPTANCE.md`.
