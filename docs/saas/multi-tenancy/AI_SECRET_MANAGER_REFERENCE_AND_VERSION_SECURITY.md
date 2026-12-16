# Secret Manager Reference and Version Security (Phase 2.8F.5.3)

**Status:** closed reference grammar and exact-version contract implemented.
No secret was created or read. `RB-INV` remains open.

---

## 1. Logical reference

A persisted credential stores a **logical reference** (metadata), never a
value and never an arbitrary platform resource name:

```
gcp-sm:<project>:<namespace>:<provider>:<purpose>:<secret>
```

| Segment | Grammar | Meaning |
| --- | --- | --- |
| `project` | `^[a-z][a-z0-9-]{4,28}[a-z0-9]$` | Approved GCP project; must be in the server allowlist |
| `namespace` | `platform` \| `tenant.<uuid>` \| `line.<uuid>.<uuid>` | Credential owner, exactly the persisted owner tuple |
| `provider` | closed `CREDENTIAL_PROVIDER_IDS` | e.g. `meta_whatsapp`, `openai` |
| `purpose` | closed `CREDENTIAL_PURPOSES` | e.g. `messaging`, `llm` |
| `secret` | `^[a-z0-9][a-z0-9_-]{1,62}$` | Opaque identifier chosen at registration; `latest`, `versions`, `projects`, `secrets` are reserved |

The whole string must also satisfy the F.1 grammar (3–512 chars, lowercase
letters, digits and `. _ : / -`, no whitespace, `=` or `@`) which migration 102
enforces as a PostgreSQL CHECK.

Example:

```
gcp-sm:nexo-test-proj:line.11111111-1111-4111-8111-111111111111.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:meta_whatsapp:messaging:token-a
```

## 2. Physical resource name

Only the server builds it:

```
projects/<project>/secrets/nexo--<namespace with . -> -->--<provider>--<purpose>--<secret>/versions/<exact version>
```

- GCP secret ids allow letters, digits, `_` and `-`; underscores in provider
  and purpose are normalized to `-`.
- The id is capped at 255 characters.
- The logical reference can never contain `/secrets/` or `versions/`; such a
  string is rejected before any call.
- A tenant, model or HTTP payload cannot supply the resource name: the adapter
  accepts only the logical reference, and the authorization context is not
  used to build the name.

## 3. Version

- The version is the persisted numeric `externalVersion`, validated as a
  positive safe integer no greater than `2147483647`.
- `latest`, `0`, negatives, fractions and `NaN` are rejected.
- The adapter never asks for `latest`, and never "upgrades" a pinned version
  when a newer one exists.
- Rotation registers a new version row with its own exact external version.
  The resolver selects the single active row, not the newest secret version.
- A valid reference is **not** authorization: the owner/provider/purpose in the
  reference must equal the resolver's persisted context, and the project must
  be allowlisted.

## 4. Coherence checks

| Check | Where |
| --- | --- |
| Owner namespace equals the authorized owner key | adapter, per call |
| Provider equals the operation policy provider | adapter, per call |
| Purpose equals the operation policy purpose | adapter, per call |
| Provider/purpose is a catalogued pair | reference parse and build |
| Project is allowed by server configuration | adapter, per call |
| Backend id is `gcp_secret_manager` | adapter, per call |
| Exact version exists and is enabled | `describe` / `access` |
| Response names the exact requested resource | adapter, per call |

The persisted PostgreSQL tuple remains the authority; these checks are
defense in depth, not a second resolver.

## 5. Rotation and revocation

- Revocation is authoritative in PostgreSQL. The resolver re-reads the exact
  version and the owner **after** the store await; a version revoked while the
  secret was being read is never delivered.
- The adapter makes no atomicity claim between PostgreSQL and GCP. A value
  already fetched can exist in process memory until the lease is disposed.
- There is no retrospective revocation of a request already sent to a provider.
- Distributed invalidation events are hints, not authoritative decisions; the
  database read is the boundary (`DISTRIBUTED_AUTHORIZATION_INVALIDATION.md`).
- `RB-INV` stays open: a short positive/negative TTL cache is not a proof of
  global invalidation latency.

## 6. Negative cases

Rejected before any backend call: cross-tenant, cross-line, platform-secret
with tenant authority, fabricated scope, owner/provider/purpose mismatch,
disallowed project, `@` endpoint injection, resource-name injection, `latest`,
non-exact version, unknown provider or purpose, malformed namespace, wrong
backend id. Rejected after the call: wrong resource name, missing payload,
missing/short/long/mismatched checksum, invalid UTF-8, control characters,
missing version state, unknown state.

## 7. What remains open

- Real ADC/IAM behavior can only be proven in an authorized isolated project.
- The SDK version decision is pending (see the implementation document).
- No secret of a real tenant was used; all values are synthetic sentinels.
