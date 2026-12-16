# Secret Manager SDK Compatibility Verification (Phase 2.8F.5.3.1)

**Status:** `@google-cloud/secret-manager@8.1.0` installed exactly and verified
against the real SDK on a controlled local gRPC transport. No GCP project was
contacted and no ADC file was read.

---

## 1. Package validation

| Field | Value |
| --- | --- |
| Package | `@google-cloud/secret-manager@8.1.0` |
| License | Apache-2.0 |
| Integrity (npm) | `sha512-Dj2UavGJqJr5bnaWmIEu/fZMNxe7rt3s8KHPFxUaEuox/TtWaV/8Yo5R54eiQ7m1uSn/HBt+eJybXnKlTEq+jA==` |
| Engines | `node >= 22` → satisfied by Node 24.24.0 |
| Direct dependency | `google-gax ^6.5.0` |
| Module system | CommonJS (`main: build/src/index.js`, no `type: module`); loaded from the compiled CommonJS backend with a dynamic `import()` |
| Install scripts | none (`preinstall`/`install`/`postinstall` absent) |
| OSV advisories | none returned for 8.1.0 (an empty result is **not** proof) |
| Verified resolution | `backend/node_modules/@google-cloud/secret-manager` → `8.1.0` |

No alternative version (`6.3.0`) was installed. No other direct dependency was
added.

## 2. Transitive pins and the release-age policy

The first resolution chose `google-gax@6.18.1` and `google-auth-library@11.4.1`,
both published on **2026-12-14**, hours before this run. The host pnpm 12
enforces a minimum release age and rejected them
(`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`). Instead of disabling the policy,
`pnpm-workspace.yaml` pins the mature 2026-12-08 releases by exact version:

```yaml
overrides:
  google-gax@6.18.1: 6.18.0
  google-auth-library@11.4.1: 11.4.0
```

These are the newest releases outside the cooldown that satisfy
`secret-manager`'s declared range (`google-gax ^6.5.0`). The overrides match
exact versions, so no other workspace dependency is redirected. Existing
`google-gax`/`google-auth-library` instances used by Storage, Pub/Sub and Tasks
are preserved. Effective versions in this tree: **google-gax 6.18.0**,
**google-auth-library 11.4.0**.

## 3. Effective SDK contract

The contract test
(`backend/src/__tests__/unit/credentials/gcp-secret-manager.sdk-contract.test.ts`)
uses the **real** `SecretManagerServiceClient` against an in-process
`@grpc/grpc-js` server bound to `127.0.0.1`. It uses a synthetic auth object and
an insecure local channel; there is no ADC lookup, token or GCP endpoint.
Result: **5/5 passed**.

| Contract | Evidence |
| --- | --- |
| `accessSecretVersion` exists and returns a tuple | real client call succeeded |
| `getSecretVersion` for metadata | `describe` returned `ENABLED` |
| `close` | awaited in `afterAll`, no hang |
| Exact resource name | server received `projects/nexo-test-proj/secrets/.../versions/3` |
| Deadline / timeout | hanging server → gRPC `DEADLINE_EXCEEDED`; adapter → `SecretTimeoutError` in ~1 s |
| No automatic retries with `retry: null` | server returned `UNAVAILABLE`; **exactly one** RPC reached the server |
| Payload shape | `payload.data` is a `Buffer`; `payload.dataCrc32c` arrives as a string (`Long`/int64 with `longs: String`) and is normalized by the adapter |
| CRC32C | matching checksum accepted; tampered checksum → `SecretIntegrityError` |
| Numeric error classification | `error.code` is the numeric gRPC status; the adapter never reads the message |

Static confirmation from the installed `google-gax@6.18.0`
(`build/src/gax.js`): `mergeRetryOptions(retry, options.retry)` returns `null`
when the override is falsy, and the default retry branch is skipped when
`'retry' in options` and the override is null. The runtime test above is the
primary evidence; the source explains why.

## 4. Production authentication

The adapter constructs `SecretManagerServiceClient` with no credential
argument: the SDK uses **Application Default Credentials** (workload identity in
deployment, `gcloud` ADC only in a developer environment). No JSON service
account, private key, credential file or model-supplied credential is accepted.
With `GCP_SECRET_MANAGER_ENABLED=false` the SDK is never imported and no client
is constructed, so there is no ADC lookup or network connection at import or
startup.

## 5. Limitations

- This proves the SDK contract on a local transport, **not** GCP connectivity,
  IAM, quota or ADC behavior in a real project.
- The OSV result is not a guarantee; advisories must be re-checked at install
  time.
- The overrides must be revisited when the 2026-12-14 releases age out of the
  policy window; they are a pin, not a permanent fork.
- No real secret was read.
