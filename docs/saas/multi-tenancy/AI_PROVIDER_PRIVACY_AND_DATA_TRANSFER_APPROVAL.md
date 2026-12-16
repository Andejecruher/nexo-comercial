# AI Provider Privacy and Data Transfer Approval — F.5.4.0

**Decision status: PENDING. Real customer-data transfer: NOT AUTHORIZED.**
This review recommends a technical provider; it does not sign a DPA, determine
a legal basis, approve a region or grant tenant consent. `D-RET` stays open.

Primary candidate: OpenAI commercial API, text-only Chat Completions,
`gpt-5.4-mini-2026-03-17`, `store:false`. Secondary: Anthropic commercial
API, `claude-sonnet-5-5`. No consumer chat subscription, promotional tier,
Bedrock, Azure or Google-managed terms are assumed to apply to either.

Official evidence and retrieval date (2026-12-15) are indexed in
[provider evaluation §5](AI_PROVIDER_SELECTION_AND_MODEL_EVALUATION.md#5-official-evidence-register).

## 1. Data inventory and minimization

Every row below is a **possible future transfer**, not a transfer made here.
Text extracted locally remains personal data even after PDF/image removal.

| Data class | Examples | Need / candidate minimization | Approval status |
| --- | --- | --- | --- |
| Policy text | Coverages, insurer references, clauses | Restrict to schema-required blocks; do not send complete policy by default | Pending |
| Vehicle data | Brand, model, year, version, VIN, plates | Include requested vehicle fields; mask plates if not needed | Pending |
| Policyholder | Name, person type, contact details, birth date | Person type only when necessary; withhold identity/contact/birth date in first remote profile | Pending; sensitive projection separate |
| Driver | Name, license, identity, declarations | Exclude identity/license; include exact use declaration only if required | Pending |
| Identifiers | Policy number, CURP/RFC, account number, internal UUID | Remove irrelevant identifiers; never emit internal UUIDs/storage references | Pending |
| Financial values | Invoice totals, premiums, currency, deductibles | Only requested amount with currency/context; no account/card/payment tokens | Pending |
| Dates | Invoice/coverage dates, birth date | Only schema-required dates; ambiguous dates abstain; birth date withheld initially | Pending |
| Address | Street, number, postal code, state, municipality | Geographic subset only; suppress street/house number | Pending |
| Incidental personal data | Signatures transcribed by OCR, free text, third parties | Drop unrelated blocks; unknown incidental content requires deny/review, not unconditional passage | Pending |
| Local evidence | Page text hashes, source spans, quote hashes | Send only necessary page identity/quotes; keep internal ownership map local | Pending |
| Authority/secrets | Principal, roles, grants, credential, storage key, attempt token | **Never transmit** | Forbidden |

Schema allowlisting alone does not remove sensitive text from a page. A
redaction/minimization step must run before egress and be tested with PII
sentinels. If it cannot establish the approved data subset, deny or require
manual extraction rather than send the entire document.

## 2. Vendor evidence versus unresolved decisions

| Topic | OpenAI direct API documentary evidence | Anthropic direct API documentary evidence | What is still not approved |
| --- | --- | --- | --- |
| Training | API input/output not used to train by default unless explicitly opted in | Retained data not trained on without express permission in API retention docs | Account settings, opt-ins/feedback handling and contract must be checked; never infer from consumer-plan marketing |
| Retention | Default abuse logs may include content, generally up to 30 days, with legal/safety exceptions; `store:false` controls application storage, **not** abuse retention | Commercial policy says inputs/outputs deleted within 30 days, with exceptions; API feature table/ZDR describes qualified retention for structured outputs | Exact contract/account/feature policy, local retention and exception acceptance |
| Special arrangements | ZDR/MAM require eligibility, prior approval and endpoint/model conditions; not present here | Legacy ZDR is a separate org arrangement; qualified schema cache up to 24 h since last use; covered-model exceptions exist | No ZDR, MAM, EFS or similar arrangement is claimed |
| Location | Data residency is a separate eligibility/setup/endpoint choice; global hostname is not a region guarantee | Direct API residency is a separate platform/account decision; partner-managed processing is different | Approved processing/storage countries and lawful transfer basis |
| International transfers | DPA addresses transfers and safeguards, including SCCs for covered jurisdictions | API retention documentation distinguishes Anthropic-operated and partner-operated platforms | Legal review for actual controller/processor, jurisdiction and tenant; no automatic conclusion for Mexico or another country |
| Subprocessors | DPA points to <https://platform.openai.com/subprocessors> | Contract/trust materials must identify the actual service's subprocessors | No signed or version-frozen subprocessor schedule collected; changes/notice/objection process pending |
| Deletion | DPA/Services Agreement describe return/deletion and legal exceptions; not an immediate per-call erase guarantee | Non-ZDR feature deletion may require account representative; legal/flagged exceptions | Verifiable provider/local deletion workflow, backups, incident copies and proof |
| Human review | Abuse/safety handling and account arrangements matter | Flagged-content retention exceptions apply even across arrangements | Review access, contractual exceptions and tenant notice |
| Security | TLS client verification preserved by design | Same; extra version header needed | Deployed egress restrictions, workload identity, incident/audit evidence |

OpenAI's fetched DPA text states no sensitive data is intended unless supplied
unexpectedly in unstructured input. Do not treat that statement as approval to
transfer arbitrary identity documents. Product/Legal must classify the intended
insurance-document data explicitly against the executed contract.

NVIDIA hosted trial/developer use has no approved personal-data processing
contract here. The developer TOU linked from Build includes personal/
confidential-content restrictions. Enterprise/self-hosted NIM may have
different terms; those do not automatically authorize the hosted trial API.
Self-hosting offers potential locality control but still requires weights
license/AUP, operational logging, telemetry, backup and hosting-subprocessor
review. None is approved or deployed.

## 3. Required approval record

Before any real-data enablement, retain a versioned approval naming:

- provider and exact model/snapshot/API/endpoint; contract and DPA versions;
- controller/processor roles, legal basis and tenant authority;
- allowed data classes, purpose, schema projection, redaction version;
- processing/storage region and applicable international-transfer safeguards;
- subprocessor schedule/version and change-notice procedure;
- training/feedback settings, retention durations and exceptions, human access;
- provider/local deletion mechanism and evidence, logs/backups/incident policy;
- approvers (Product, Legal, Security, tenant authority as applicable),
  decision time, expiry/review date, policy digest and revocation procedure.

No such record is created in this phase. A model approval, available credential,
budget policy or human operation approval cannot substitute for it.

## 4. Separate approval ladder

| Approval | Required evidence / owner | Does NOT authorize | Current state |
| --- | --- | --- | --- |
| Dependency | Exact package/runtime/license/release-age/security review; Architecture/Security | Model, credentials, data or traffic | Recommendation is zero new packages; approval pending |
| Model | Exact snapshot/lifecycle/profile; Product/AI owner | Production usage or transfer | Pending for both candidates |
| Technical integration | F.5.4 tests/security review; Architecture | A real provider call | Design only |
| Real synthetic-only experiment | Written scope, invented corpus, calls/spend cap, endpoint/model, stop rules; project owner | Customer data or commercial availability | **Not authorized** |
| Credential/IAM provisioning | Exact tenant owner/purpose/version, approved account and workload identity; Infrastructure/Security | A domain permission or provider invocation | Not performed |
| Budget policy | Exact provider/operation/units/finite UTC limits; Product/SRE | Credential use, data transfer or grants | Not created |
| Real-data transfer | Executed terms, data-class/region/retention/consent review; Legal/Product/Security | Tenant capability or commercial rollout | **Blocked** |
| Tenant enablement | Tenant-specific permissions/capabilities/provider approval and production checks | Other tenants or unrelated tools | No tenant enabled |
| Commercial authorization | Independent review, identities, capacity, limits, retention, recovery, all rollout conditions | Unbounded autonomy or model decisions | **Blocked** |

## 5. Future synthetic-only test envelope

If separately authorized, use a non-production account/project and synthetic
tenant credential, the approved 60-fixture corpus, no real personal identifiers,
no customer PDFs/images and no conversation history. Approval must set maximum
calls and spend in advance; stop at the first unexpected destination, data
sentinel, missing accounting, uncertain attempt or overage. No automatic retry
or cross-provider fallback. Capture metadata/usage/latency, not secret headers
or full prompts in logs. The experiment's success cannot authorize real-data
transfer, close `D-RET` or certify real-document quality.

## Phase 2.8F.5.4.2 update (2026-12-15)
The first remote profile now has an allowed-field projection: sensitive fields
(`dateOfBirth`, `customerEmail` in `vehicle-quotation` v2) are not offered to
the model and are rejected if returned. The projection is digest-pinned.
This is minimization, not transfer approval: no real call was made, no
credential exists and Zero Data Retention is not assumed. The retention and
data-transfer decisions remain OPEN. The future synthetic-only evaluation
procedure is in [the runbook](AI_OPENAI_SYNTHETIC_EVALUATION_RUNBOOK.md).

## Phase 2.8F.5.4.2.1 update (2026-12-16)
Sentinel verification (local TLS, synthetic documents) confirms the input
boundary: the allowed-field projection withholds sensitive fields from the
remote schema, but the **full authorized page text is sent verbatim** —
synthetic email and birth-date sentinels were present in the request body.
Output minimization is therefore not input redaction, and sufficient
minimization for real customer documents is not demonstrated. No generic
PII redactor was introduced (it could not guarantee completeness and could
break evidence offsets). Data-transfer approval, the retention/ZDR decision
and `D-RET` remain OPEN; see
[AI_DOCUMENT_PROVIDER_INPUT_MINIMIZATION_VERIFICATION.md](AI_DOCUMENT_PROVIDER_INPUT_MINIMIZATION_VERIFICATION.md).
