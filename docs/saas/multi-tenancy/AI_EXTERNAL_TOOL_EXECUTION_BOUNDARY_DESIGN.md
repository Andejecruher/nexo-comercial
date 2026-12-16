# External Tool Execution Boundary Design (Phase 2.8F.0)

**Status:** Phase 2.8F.3 implemented the boundary below; no tool, provider or
endpoint is enabled, `external_tools` is default-false, `external_tool` stays
blocked and no hostile request was sent to real infrastructure. The remaining
missing controls are called out in the implementation update at the end.

Related: `AI_PROVIDER_AND_EXTERNAL_EFFECTS_AUDIT.md` (F-06, F-09),
`AI_TOOL_AUTHORIZATION_BOUNDARY.md`, `WORKFLOW_DOMAIN_TOOL_AUTHORIZATION.md`,
`AI_EXTERNAL_EFFECT_IDEMPOTENCY_AND_RECONCILIATION_DESIGN.md`.

---

## 1. What exists

- `AiTool` has a closed `kind`/`executionType`, `internalKey` for internal
  handlers, and for external tools: `externalUrl`, `externalMethod`,
  `externalHeaders`, `externalAuthEnvKey`, `allowlistDomains`, `timeoutMs`,
  `inputSchema`, `outputSchema`, owner scope and tenant.
- `ExternalToolRunner.execute` validates the URL, allowlist, headers and
  credential reference, calls `fetch` with `redirect: 'manual'`, rejects 3xx,
  requires JSON, bounds the body to 1 MiB and re-parses it as untrusted.
- `ToolPolicy.validateExternalTool` requires HTTPS, no embedded credentials,
  a mandatory non-empty allowlist and a timeout capped to 15 s.
- `http-safety.ts` blocks literal private/loopback/link-local/metadata hosts.
- The credential catalogue is empty; therefore an authenticated external call
  cannot resolve a token today.
- `AiExecutionAuthorization.invoke` authorizes tool calls against the run's
  tenant/principal/permission configuration.

What does **not** exist: a provider-operation catalogue, connect-time SSRF
protection, an egress policy, per-operation authorization distinct from "the
tool is bound", an external effect receipt shared with the tool, retry/uncertain
semantics, or provider idempotency declarations.

---

## 2. Separation of concerns (target)

| Layer | Question | Owner |
| --- | --- | --- |
| Tool definition | What can this tool do, with which input schema? | configuration (closed catalogue) |
| Tool binding | Is the tool attached to this topic/tenant? | tenant configuration |
| Execution authorization | May this principal call this operation now? | `AiExecutionAuthorization` + permission/capability/gate |
| Resource binding | Is this the right tenant/conversation/case? | tenant-domain adapter |
| Provider operation | Which closed provider operation is this? | provider catalogue |
| Credential resolution | Which credential lease, for which owner/operation? | `CredentialResolver` |
| Budget reservation | Is there capacity? | budget service |
| Effect intent | Durable identity before the call | effect aggregate |
| Result validation | Is the response shaped and safe? | runner + output guardrail |
| Receipt | What is the durable outcome? | effect aggregate |
| Reconciliation | What if it is uncertain? | reconciler |

A model may *request* a recognized operation. It cannot select an endpoint,
credential, header, method or destination, and it cannot grant itself a
permission.

---

## 3. Provider catalogue (closed, declarative)

Not executable code. Each entry:

```json
{
  "providerId": "example-provider",
  "adapterVersion": "1",
  "operations": ["send_message", "read_status"],
  "credentialPurpose": "external_tool",
  "tenantScope": "line",
  "capabilities": ["idempotent_by_key", "status_query"],
  "timeoutMs": 8000,
  "limits": { "maxResponseBytes": 1048576, "maxRequestsPerMinute": 30 },
  "availability": "blocked",
  "policyDigest": "sha256:..."
}
```

Rules:

- The catalogue is server-side and closed. A tenant cannot add an entry.
- `availability` is `blocked` by default. `blocked` is recognized, not enabled.
- The model never sees or supplies `providerId`, `operations`, URL or headers.
- Provider configuration (where, how) is separate from **authorization to
  invoke** (may this tenant/principal do it, under which policy).
- No arbitrary code, no plugin loading, no URL from a tool input.

---

## 4. Selection policy

For an operation, select a provider only if all hold:

1. tenant is active and the capability is enabled;
2. the principal holds the operation permission;
3. the global gate is on;
4. the provider entry is `available` for that tenant policy;
5. a credential reference exists for the exact owner scope and is `active`;
6. the data-processing policy of that provider is approved for the payload class;
7. a budget reservation succeeds;
8. the operation's rate/concurrency limits admit it.

No fallback to another provider when it would change cost, data handling,
identity or the meaning of the effect. A future fallback must be explicit,
authorized and declared compatible in the operation contract.

---

## 5. HTTP and SSRF controls

### 5.1 What exists (verified)

- HTTPS only; no embedded user/password.
- Mandatory host allowlist (exact or subdomain suffix).
- Literal-host blocks: localhost, loopback, unspecified, link-local/metadata
  names and suffixes, private IPv4 ranges, IPv6 ULA/link-local, IPv4-mapped
  private addresses.
- `redirect: 'manual'`; any 3xx is rejected.
- Header allowlist (`accept`, `content-type`, `user-agent`), CR/LF rejected.
- JSON content type required; 1 MiB streaming cap.
- Timeout 250 ms – 15 s.
- Credential only through the closed catalogue.

### 5.2 What is missing

- DNS resolution is not pinned; a hostname can resolve to a private address
  after validation (DNS rebinding).
- No check of every resolved address (A/AAAA), no re-check at connect.
- No egress deny-by-default, no proxy, no metadata-endpoint route control.
- No decompression bound (a compressed response can expand beyond the cap).
- No connection-duration/idle bound beyond the abort signal.
- No response schema validation against `outputSchema` at the boundary.
- No per-operation idempotency or status query.

### 5.3 Required design

- Resolve the hostname in a controlled resolver, reject if **any** address is
  private/loopback/link-local/metadata/reserved, and connect to the approved
  address (pin) while sending the original Host/SNI. Re-check after redirects
  (redirects are refused anyway).
- Deny egress by default at the network policy level; allow only catalogued
  destinations. Application validation is defence in depth, not the only
  control.
- Cap decompressed bytes, total time and idle time.
- Never forward `authorization`, `cookie`, `x-api-key`, `proxy-*` from
  configuration; only the resolver may add one auth header.
- A textual allowlist alone does **not** solve SSRF. It is one layer.

---

## 6. Operation taxonomy

| Class | Examples | Retry | Timeout | Cancel | Uncertain |
| --- | --- | --- | --- | --- | --- |
| Read | status, catalogue | safe with backoff | bounded | safe | usually none, but may leak cost/privacy |
| Data processing | OCR, LLM extraction | retry only if provider is stateless and no cost duplication | bounded | may still bill | possible |
| Economic consumption | LLM tokens, paid OCR | retry may double cost → reserve per attempt | bounded | may still bill | yes |
| Reversible external write | draft, tag, update | retry with idempotency or status query | bounded | maybe | yes |
| Irreversible external write | send message, submit quotation, issue policy | no blind retry | bounded | no | yes, must reconcile |
| Idempotent by provider | declared key support | retry with same key | bounded | n/a | reduced |
| No provider idempotency | most legacy APIs | at most one in-flight attempt; manual reconciliation | bounded | no | yes |
| Requires human approval | issue policy, pay, irreversible commercial | no automatic retry | bounded | before send | yes |

A read is not automatically free of economic or privacy consequences: a paid
status API or a query that discloses tenant data is still metered and logged.

---

## 7. Result validation

- Parse as untrusted `unknown`.
- Validate against the operation's output schema; strip unknown fields.
- Size, depth, string length and array bounds.
- Never feed the raw provider payload into a prompt, a tool registry, a
  workflow definition or a destination selection.
- Treat text as data, not instructions (prompt injection).

## 8. Non-claims and open decisions

- No external tool is enabled; the catalogue is empty.
- Connect-time SSRF protection is designed, not implemented.
- Which providers, if any, will be approved is undecided.
- Whether external tools ever run outside the AI worker is undecided.


## Phase 2.8F.3 implementation update

Implemented: `ExternalEffectGateway`, closed operation catalogue mirrored in
`provider_operation_catalog`, request/header policy, `resolveAndPinDestination`
with shared address classification, `ControlledHttpsTransport` (pinned lookup,
redirects/compression/non-JSON/byte/timeout refusal), output authority-field
stripping and closed schema validation, exact credential revalidation, durable
effect binding and budget hold links with PostgreSQL triggers, fencing and
`uncertain` containment. Every production operation is `blocked`.

Still missing / out of scope: production caller integration, real adapters
(`managed_sdk`, `smtp_client`, `browser_session` or `https_json` provider),
network-level egress deny-by-default, human approval (2.8F.4), reconciliation
of uncertain effects (2.8F.4), parser/OCR engine approval (2.8F.5) and
commercial provider approval. See `AI_PHASE_2.8F.3_ACCEPTANCE.md` and
`AI_SECURE_TRANSPORT_AND_SSRF_BOUNDARY.md`.

---

## Phase 2.8F.4 status (2026-12-15)

Human approval is now a gateway precondition bound to the exact operation identity, consumed once inside the dispatch transaction. It never widens authority: every other control still runs.

See `AI_EXTERNAL_EFFECT_RECONCILIATION_AND_APPROVAL.md` and `AI_PHASE_2.8F.4_ACCEPTANCE.md`.
