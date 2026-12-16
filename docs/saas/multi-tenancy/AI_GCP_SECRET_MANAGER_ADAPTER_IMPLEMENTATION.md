# GCP Secret Manager Adapter Implementation (Phase 2.8F.5.3)

**Status:** adapter implemented against an injectable SDK boundary; the
official `@google-cloud/secret-manager@8.1.0` dependency is installed and
verified on **Node.js 24.24.0 LTS** (Phase 2.8F.5.3.1). The production behavior
remains default-off and unavailable. No GCP project, secret or IAM was
contacted or modified.

**Owner:** `backend/src/services/credentials/gcp-secret-manager.secret-store.ts`

**Companions:** `AI_SECRET_MANAGER_REFERENCE_AND_VERSION_SECURITY.md`,
`AI_GCP_SERVICE_IDENTITY_AND_IAM_RUNBOOK.md`,
`AI_SECRET_MANAGER_ADAPTER_SECURITY_VERIFICATION.md`,
`AI_PHASE_2.8F.5.3_ACCEPTANCE.md`, `AI_SECRET_BACKEND_ADAPTERS.md`.

---

## 1. Shape

```
CredentialResolver
  └─ persisted ProviderCredential / ProviderCredentialVersion (PostgreSQL)
       └─ SecretStoreRegistry.get('gcp_secret_manager')
            └─ GcpSecretManagerSecretStore
                 ├─ secret-reference.ts   closed grammar, resource name
                 ├─ crc32c.ts             CRC32C verification
                 └─ gcp-secret-manager.client.ts
                      └─ @google-cloud/secret-manager (lazy, optional)
                           SecretManagerServiceClient (ADC)
```

The adapter implements the existing `SecretStore` port. There is no second
resolver and no parallel credential path. The port gained two *additive,
optional* members: an operation authorization context on a reference and two
bounded error codes (`integrity_failure`, `invalid_response`). Existing callers
that omit them keep their behavior.

## 2. Dependency decision

`@google-cloud/secret-manager@8.1.0` exists and was inspected:

| Field | Value |
| --- | --- |
| Version | 8.1.0 |
| Integrity | `sha512-Dj2UavGJqJr5bnaWmIEu/fZMNxe7rt3s8KHPFxUaEuox/TtWaV/8Yo5R54eiQ7m1uSn/HBt+eJybXnKlTEq+jA==` |
| License | Apache-2.0 |
| Node engines | **`>=22`** |
| Direct dependency | `google-gax ^6.5.0` |
| Module system | CommonJS (`main: build/src/index.js`, no `type: module`) |
| Install scripts | none (`preinstall`/`install`/`postinstall` absent) |
| Known OSV advisories | none returned for 8.1.0 (an empty result is not proof) |

The production image was `node:20-alpine` when this phase started. Node 20 is
EOL, and a package that declares `>=22` is not compatible with it. **Phase
2.8F.5.3.1** modernized the runtime: Node 22.24.0 was evaluated and rejected
because the isolated OCR child aborted with a WASM OOM under its cgroup limit;
**Node.js 24.24.0 LTS** is now pinned (tag + digest) in both Dockerfiles, CI and
`.nvmrc`. The SDK is installed exactly as `8.1.0` and its real contract was
verified on a local gRPC transport. See `NODE_RUNTIME_MODERNIZATION_REPORT.md`
and `AI_SECRET_MANAGER_SDK_COMPATIBILITY_VERIFICATION.md`.

The adapter imports the package dynamically by a non-literal specifier, so a
missing package still degrades to unavailable instead of crashing at import
time.

## 3. Client boundary

`GcpSecretManagerClient` exposes exactly:

- `accessSecretVersion({ name }, { timeout, retry: null })`
- `getSecretVersion({ name }, { timeout, retry: null })`
- optional `close()`

No create, addVersion, enable, disable, destroy, delete, list or IAM method is
reachable from the adapter. A real `SecretManagerServiceClient` is wrapped into
this shape; tests inject a deterministic double.

## 4. Access path

1. Backend id must be `gcp_secret_manager`.
2. The logical reference is parsed by the closed grammar (§4 of the reference
   document); the project must be in the server allowlist.
3. The authorization context must match owner, provider and purpose exactly.
4. A gate, a complete configuration and a client/factory must exist.
5. The resource name is constructed server-side with the exact numeric
   version.
6. One call is made with a bounded timeout and retries disabled.
7. The response must name the exact resource, carry bytes within the size
   bound, a matching CRC32C, valid UTF-8 and no forbidden control characters.
8. Only then is the value returned; the resolver revalidates revocation and
   ownership after the await before delivering a lease.

## 5. Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `GCP_SECRET_MANAGER_ENABLED` | `false` | Outer gate; never enables a tenant or provider |
| `GCP_SECRET_MANAGER_PROJECT_ID` | unset | Approved project; invalid/unset means unavailable |
| `GCP_SECRET_MANAGER_ALLOWED_PROJECTS` | project id | Comma-separated server allowlist |
| `GCP_SECRET_MANAGER_TIMEOUT_MS` | `2000` | Per-call deadline (100–10000) |
| `GCP_SECRET_MANAGER_MAX_PAYLOAD_BYTES` | `65536` | Payload bound (1–1048576) |

No secret value is read from the environment. `gcpSecretManagerConfigFromEnv`
reads only these non-secret values.

## 6. Availability matrix

`available` is false when the gate is off, the configuration is missing or
invalid, the project is not allowed, or no client/factory exists. Per-call
failures additionally cover an invalid reference, a mismatched owner/provider/
purpose, a disallowed project, a missing exact version, a missing secret or
version, a disabled version, denied permission, authentication failure, quota,
backend unavailability, timeout and integrity failure. Every failure is a
bounded typed error; none falls back to another backend or to `process.env`.

## 7. Shutdown

Initialization is lazy: construction performs no I/O and loads no module.
`close()` is idempotent and closes the underlying client at most once. Nothing
creates a GCP connection during module import or test startup.

## 8. What this implementation is not

- It is not proof of GCP connectivity: every test uses an injected client.
- It is not IAM authorization: no identity, binding or project was created.
- It is not an approval of the dependency's security: 8.1.0 is installed and its
  contract verified, but OSV "no advisories" is not proof and the version must be
  re-evaluated on update.
- It does not enable a provider, tenant, agent, bot, workflow or tool.
