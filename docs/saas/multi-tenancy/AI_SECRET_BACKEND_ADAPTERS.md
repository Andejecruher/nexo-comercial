# Secret Backend Adapters (Phase 2.8F.1)

**Status:** port implemented; fake backend available for tests; GCP adapter
explicitly unavailable. No productive secret manager is enabled.

---

## 1. Port

```ts
interface SecretStore {
  readonly backend: 'fake' | 'gcp_secret_manager';
  readonly available: boolean;
  describe(request: { backend; externalReference; version? }): Promise<SecretDescriptor>;
  access(reference: { backend; externalReference; version }): Promise<ResolvedSecret>;
}
```

The port distinguishes reference, version, metadata, value, status and
availability. Errors are bounded and typed: `unavailable`, `not_found`,
`version_not_found`, `version_disabled`, `permission_denied`, `timeout`,
`invalid_reference`. No error carries a value.

## 2. Adapter matrix

| Backend | Class | Available | Use |
| --- | --- | --- | --- |
| `fake` | `FakeSecretStore` | yes, in-process only | unit and PostgreSQL tests, local verification |
| `gcp_secret_manager` | `GcpSecretManagerSecretStore` | **no** | recommended productive backend, blocked |
| `legacy_encrypted` | none | **no** | historical `CommunicationLine` ciphertext; rejected by the new resolver |

## 3. GCP Secret Manager: why unavailable

The repository already uses GCP (Cloud SQL, GCS, Pub/Sub, Cloud Tasks, Document
AI, IAM `signBlob`), and workload identity is the existing pattern. But this
phase is not authorized to:

- install `@google-cloud/secret-manager`;
- provision secrets or grant `secretmanager.*` IAM;
- call a real project;
- improvise an HTTP client to avoid the dependency approval.

The adapter therefore reports `available = false` and throws
`SecretStoreUnavailableError` with a bounded explanation. It never returns an
empty value and never falls back to environment variables.

Enabling it later requires:

1. an approved dependency;
2. a workload identity per consumer group with least-privilege
   `secretmanager.versions.access`;
3. an approved project and reference naming policy;
4. an IAM and network review;
5. negative tests proving one workload cannot read another's secret.

## 4. Registry and fail-closed default

`productiveSecretStoreRegistry()` contains only the unavailable GCP adapter.
`createSecretStoreRegistry([...])` is explicit: there is no automatic fake
selection in production. A backend id with no registered store is a denial.

## 5. Reference grammar

A reference is a resource name, not a value:

- 3–512 characters;
- lowercase letters, digits and `. _ : / -`;
- must start with a letter or digit;
- no whitespace, `=` or `@`.

The same grammar is a PostgreSQL CHECK in migration 102, so a secret pasted into
the reference column is rejected physically, not only by the adapter.

## 6. Credential value handling

- `ResolvedSecret` is consumed by the resolver and placed in a lease.
- The lease has no public value getter.
- Audit and DTOs never contain the value.
- The cache holds the value in process memory for at most a short TTL; physical
  memory erasure is not claimed.

## 7. Phase 2.8F.5.3 update

The GCP adapter is now a real implementation of the port, still default-off:

| Backend | Class | Available | Use |
| --- | --- | --- | --- |
| `fake` | `FakeSecretStore` | in-process only | tests and local verification |
| `gcp_secret_manager` | `GcpSecretManagerSecretStore` | only with gate + project config + client/factory | authorized external backend |
| `legacy_encrypted` | none | no | historical ciphertext, rejected by the new resolver |

- The official SDK **is installed** as `@google-cloud/secret-manager@8.1.0`
  (exact) on Node 24.24.0. The runtime was modernized in Phase 2.8F.5.3.1;
  Node 22 was rejected after the isolated OCR runtime failed with a WASM OOM.
- The adapter validates a closed reference, an allowlisted project, an exact
  numeric version, owner/provider/purpose coherence, CRC32C, UTF-8 and size.
- The registry never selects the fake backend automatically.
- See `AI_GCP_SECRET_MANAGER_ADAPTER_IMPLEMENTATION.md`,
  `AI_SECRET_MANAGER_SDK_COMPATIBILITY_VERIFICATION.md` and
  `AI_PHASE_2.8F.5.3_ACCEPTANCE.md`.
