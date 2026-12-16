# GCP Service Identity and IAM Runbook (Phase 2.8F.5.3)

**Status:** design and candidate runbook only. **No identity, role, binding,
project, API or secret was created or changed.** `RB-IDENTITY` remains
**open**. This document is not evidence of a deployed identity.

---

## 1. Two identities, never merged

1. **Workload identity** (GCP): the service account / Workload Identity
   principal that can reach Secret Manager.
2. **Commercial principal** (PostgreSQL): the tenant, user or AI principal
   whose authority justifies an operation.

A database role never grants tenant permission, and a tenant owner never
grants infrastructure access. `CredentialResolver` authorizes the commercial
principal; IAM only lets the workload read a value.

## 2. Workload inventory and candidate access sets

Names are **candidates**, not resources. Each deployment should use one
dedicated service account per workload, bound per secret (or per prefix), not
one shared project-wide account.

| Workload | Candidate identity | Secret Manager access | Must not have |
| --- | --- | --- | --- |
| API | `nexo-api` | **none** (it enqueues; it does not call providers) | provider secret values |
| AI worker | `nexo-ai-worker` | LLM secrets for catalogued AI operations it executes | messaging, quotation, OCR secrets |
| Structured extraction worker | `nexo-extraction-worker` | only extraction provider secrets if one is approved | storage admin, messaging |
| Quotation worker | `nexo-quotation-worker` | quotation provider secrets | LLM, messaging, OCR |
| Outbox | `nexo-outbox` | messaging (Meta) secrets for sends it performs | LLM, OCR, quotation |
| Workflow worker | `nexo-workflow-worker` | only the secrets of tools it is authorized to invoke, ideally none | blanket access |
| Reconciliation | `nexo-reconciliation` | none (reads effect evidence in PostgreSQL) | provider mutation |
| Retention | `nexo-retention` | none | any provider access |
| Parser | `nexo-document-parser` | **none** | network, PostgreSQL, secrets, tenant ids |
| OCR | `nexo-document-ocr` | **none** | network, PostgreSQL, secrets, tenant ids |

The parser/OCR sandbox keeps no Secret Manager access even if the document
runtime shares a cluster: the infrastructure identity never substitutes
commercial permissions.

## 2.1 Least privilege by operation

Secret Manager permissions are distinct. The runtime adapter needs only:

| Capability | Permission | Needed by this adapter |
| --- | --- | --- |
| Read a version value | `secretmanager.versions.access` | **yes** (`accessSecretVersion`) |
| Read version metadata | `secretmanager.versions.get` | only if `describe` is used for verification |
| Read secret metadata | `secretmanager.secrets.get` | no |
| List secrets / versions | `secretmanager.secrets.list` / `versions.list` | **no** |
| Create secret / add version | `secretmanager.secrets.create` / `versions.add` | **no** |
| Enable / disable / destroy a version | `secretmanager.versions.enable` / `disable` / `destroy` | **no** |
| Delete / update a secret | `secretmanager.secrets.delete` / `update` | **no** |
| Read / set IAM | `secretmanager.*.getIamPolicy` / `setIamPolicy` | **no** |

Prefer a custom role containing exactly the needed permissions, bound on the
specific secret resources. Do not bind a broad predefined role by convenience;
if a predefined role is proposed, its current contents must be reviewed at
authorization time and recorded.

## 3. Required conditions before any real integration

1. An isolated GCP project approved by the owner.
2. Secret Manager API enabled **in that project only**.
3. One service account per workload, with Workload Identity Federation or the
   platform's workload identity mechanism; ADC is the only credential source.
4. Per-secret IAM bindings (or an IAM condition on the resource name prefix).
5. A synthetic secret with an exact numeric version.
6. Negative tests: workload A cannot read workload B's secret; the parser
   sandbox has no token at all.
7. Google Cloud Audit Logs reviewed by the owner; their enablement is not
   claimed here.

## 4. Candidate runbook (NOT executed)

> Every command below is illustrative for a future authorized session. It was
> not run in this phase.

```bash
# 1. Use an isolated, owner-approved project.
gcloud config set project "$NEXO_SECRET_TEST_PROJECT"

# 2. Enable only the required API (in that project).
gcloud services enable secretmanager.googleapis.com

# 3. Create a dedicated workload identity for one consumer.
gcloud iam service-accounts create nexo-ai-worker \
  --display-name="Nexo AI worker (candidate)"

# 4. Create a SYNTHETIC secret and one version. Never a real tenant secret.
printf 'synthetic-not-a-real-credential' | \
  gcloud secrets create nexo--platform--openai--llm--synthetic --data-file=-

# 5. Grant value access on THIS secret only, to THIS identity only.
gcloud secrets add-iam-policy-binding nexo--platform--openai--llm--synthetic \
  --member="serviceAccount:nexo-ai-worker@${NEXO_SECRET_TEST_PROJECT}.iam.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"

# 6. Negative check: another identity must be denied.
gcloud secrets versions access latest \
  --secret=nexo--platform--openai--llm--synthetic \
  --impersonate-service-account=nexo-outbox@${NEXO_SECRET_TEST_PROJECT}.iam.gserviceaccount.com
# Expected: PERMISSION_DENIED.

# 7. Revocation check: disable/destroy the synthetic version and observe a
#    bounded failure in the adapter (no fallback value).

# 8. Cleanup: remove bindings, the synthetic secret and the test identity.
gcloud secrets delete nexo--platform--openai--llm--synthetic
gcloud iam service-accounts delete nexo-ai-worker@${NEXO_SECRET_TEST_PROJECT}.iam.gserviceaccount.com
```

## 5. Cost notes

Secret Manager charges per active secret version and per access operation
(class 1/2 style pricing, subject to current GCP pricing). A single synthetic
secret with a handful of accesses is negligible, but repeated high-frequency
reads would cost more: this is another reason the resolver keeps a short cache
and the adapter makes one bounded call. Exact prices must be checked at
authorization time; none are invented here.

## 6. Closure criteria for RB-IDENTITY

1. Deployed per-workload identities.
2. Least-privilege bindings recorded and reviewed.
3. A negative test proving one workload cannot read another's secret.
4. A negative test proving the parser/OCR sandbox has no secret access.
5. An independent security review.

Until then: **no production identity exists**, and the adapter stays behind a
default-off gate.
