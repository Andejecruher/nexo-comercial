# Secret Manager Adapter Security Verification (Phase 2.8F.5.3)

**Scope:** the GCP Secret Manager adapter, its reference/version contract and
its integration with `CredentialResolver`. Evidence levels: **DIRECT**
(executed test or physical constraint), **PARTIAL** (bounded by what the local
environment can prove), **PENDING** (needs a real project/IAM).

**Evidence commands:** `backend/src/__tests__/unit/credentials/gcp-secret-manager.secret-store.test.ts`
(56 tests) and
`backend/src/__tests__/postgres/gcp-secret-manager-credential-resolution.postgres.test.ts`
(6 tests, real PostgreSQL, injected SDK client). No GCP endpoint was contacted.

---

## 1. Adversarial matrix

| # | Attempt | Evidence | Level |
| --- | --- | --- | --- |
| 1 | Cross-tenant reference | owner key mismatch rejected before a call; PostgreSQL owner tuple drives lookup | DIRECT |
| 2 | Cross-line reference | same, line key includes tenant and line | DIRECT |
| 3 | Unauthorized platform secret | platform namespace with tenant authority rejected | DIRECT |
| 4 | Project not allowed | server allowlist check before a call | DIRECT |
| 5 | Manipulated endpoint | `@`, resource-name shape and unknown segments rejected; no endpoint is configurable | DIRECT |
| 6 | `latest` alias | non-numeric or `latest` version rejected; the adapter always builds `versions/<n>` | DIRECT |
| 7 | Incompatible version | `0`, negative, fraction, `NaN`, `> 2147483647` rejected | DIRECT |
| 8 | Owner mismatch | reference owner vs authorization owner | DIRECT |
| 9 | Provider mismatch | reference provider vs operation policy | DIRECT |
| 10 | Purpose mismatch | reference purpose vs operation policy | DIRECT |
| 11 | Fabricated scope | namespace parsed to an owner and compared, never trusted | DIRECT |
| 12 | Revoked principal | owner revalidated after the await; the principal's membership is not re-read | PARTIAL |
| 13 | Revoked credential | PostgreSQL state/`revokedAt` checked before and after the store call | DIRECT |
| 14 | Revocation during resolution | blocking client; revocation commits while pending; result denied `version_not_active` | DIRECT |
| 15 | Concurrent rotation | single-active-version constraint + existing rotation tests + pinned new version | DIRECT |
| 16 | Invalid SDK response | name mismatch, missing payload, non-byte data, unknown state rejected | DIRECT |
| 17 | Wrong checksum | CRC32C mismatch, missing checksum and empty payload rejected | DIRECT |
| 18 | Timeout | hanging client bounded by the per-call deadline and local race | DIRECT |
| 19 | Backend unavailable | UNAVAILABLE/quota/unknown mapped to a bounded unavailable error | DIRECT |
| 20 | Insufficient permission | PERMISSION_DENIED mapped without message leakage; no real IAM negative test | PARTIAL |
| 21 | Gate off | `available = false`, no call, typed unavailable error | DIRECT |
| 22 | Improper fallback | no fake in the productive registry; environment sentinel never used after failure | DIRECT |
| 23 | Exposure in logs | audit events contain no value; sentinel asserted absent | PARTIAL (no production logger wiring) |
| 24 | Exposure in DTO | the lease has no value getter; no HTTP route returns a secret | PARTIAL |
| 25 | Invocation from a model | operation catalogue is closed; provider/purpose/owner are not caller-supplied | PARTIAL |
| 26 | Invocation without mandatory budget | credential resolution is not a budgeted operation; gateway order is documented; no enabled external consumer | PARTIAL |
| 27 | Access from parser/OCR | sandbox receives bytes only; identity inventory grants no Secret Manager access | PARTIAL (no deployed identity to test) |
| 28 | Absence of real cloud calls | injected client only; the SDK is not installed; no ADC is read in tests | DIRECT |

## 2. Payload integrity details

| Case | Result |
| --- | --- |
| Valid CRC32C | accepted; reference vector `crc32c("123456789") = 0xE3069283` |
| Wrong checksum | `SecretIntegrityError` |
| Missing checksum | `SecretIntegrityError` |
| Missing payload | `SecretResponseInvalidError` |
| Empty payload | `SecretIntegrityError` |
| Oversized payload | `SecretIntegrityError` before decoding |
| Unexpected binary / non-byte data | `SecretResponseInvalidError` |
| Invalid UTF-8 | `SecretIntegrityError` |
| NUL / C0 control characters | `SecretIntegrityError` |

The adapter never invents a replacement value, never logs the payload and
returns a string only because the existing port requires one. Physical
erasure of JavaScript memory is **not** claimed.

## 3. Error classification

| gRPC code | Domain error |
| --- | --- |
| `NOT_FOUND` (5) | `SecretVersionNotFoundError` (access) / `SecretNotFoundError` (describe) |
| `PERMISSION_DENIED` (7) | `SecretAccessDeniedError` |
| `UNAUTHENTICATED` (16) | `SecretStoreUnavailableError` |
| `FAILED_PRECONDITION` (9) | `SecretVersionDisabledError` |
| `INVALID_ARGUMENT` (3) | `SecretStoreUnavailableError` (bounded; no backend detail) |
| `RESOURCE_EXHAUSTED` (8) | `SecretStoreUnavailableError` |
| `UNAVAILABLE` (14) | `SecretStoreUnavailableError` |
| `DEADLINE_EXCEEDED` (4) | `SecretTimeoutError` |
| Unknown | `SecretStoreUnavailableError` |

Only the numeric code is read; the message, metadata and stack are discarded.

## 4. Timeouts and retries

- One attempt per call. `retry: null` disables gax automatic retries.
- Per-call timeout is 2 s by default (100–10000 ms), passed to the SDK and
  mirrored by a local race.
- No backoff loop and no retry beyond the original deadline.
- Reading a secret and executing the provider call are distinct; this adapter
  bounds only the read.

## 5. Non-claims

- Local tests with an injected client do not prove cloud connectivity.
- Error mapping does not prove IAM behavior in a real project.
- No production isolation approval is derived from these tests.
- `RB-IDENTITY`, `RB-LIMITS`, `RB-INV`, `RB-CAPACITY`, `D-REVIEW`, `D-RET` and
  `D-REC` remain open.
