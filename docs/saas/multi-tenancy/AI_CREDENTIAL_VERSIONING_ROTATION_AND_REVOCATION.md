# Credential Versioning, Rotation and Revocation (Phase 2.8F.1)

**Status:** implemented in PostgreSQL + fake SecretStore. No external secret is
created, rotated or deleted.

---

## 1. States

`registered -> verified -> active -> suspended -> active`
`registered|verified|active|suspended -> revoked -> retired`
`active -> retired`

| State | Meaning |
| --- | --- |
| `registered` | Metadata exists; the secret has not been checked |
| `verified` | The referenced store version exists and is enabled |
| `active` | The single resolvable version of its credential |
| `suspended` | Temporarily not resolvable; may resume |
| `revoked` | Terminal for use. Cannot be reactivated |
| `retired` | Evidence retained; no longer operational |

Migration 102 enforces the transition table in a trigger and rejects any
`revoked -> active`. A partial unique index allows at most one `active` version
per credential.

## 2. Version identity is immutable

The version trigger rejects changes to `credential_id`, `version`,
`secret_backend`, `external_reference`, `external_version`,
`rotation_from_version_id`, creator and correlation id. Only state, timestamps,
reason and policy digest metadata may evolve.

`external_version` pins the exact SecretStore version. The resolver never asks
for "latest": it passes the pinned value. A DB credential version and a store
secret version are different numbers and are stored separately.

## 3. Rotation

1. The operator (or a future scheduler) provisions the new secret version in the
   external store. This phase does not do it.
2. `register` creates the next immutable credential version.
3. `verify` checks existence/enabled state through the SecretStore port.
4. `rotate(credentialId, newVersionId)` runs one PostgreSQL transaction:
   lock the credential row, revoke the previous active version, activate the new
   one, append both lifecycle events.
5. Replaying the same rotation after commit is a no-op because the new version is
   already active.

**No distributed atomicity is claimed.** PostgreSQL and Secret Manager cannot
commit together. If the process crashes before the database commit, the old
version stays active and the new version stays verified; recovery is to replay
the same rotation. If it crashes after commit, the new version is active and the
old is revoked. There is no silent partial state, and no secret is deleted.

## 4. Revocation

`revoke` requires `tenant.providers.credentials.revoke` and the revocation gate.
It moves the version to `revoked` with a timestamp and bounded reason, and
appends an event.

Guarantees:

- New resolutions fail because the resolver only reads `active` versions from
  PostgreSQL on every call.
- A warm in-process cache cannot revive it: the cache is consulted only after
  the active-version query succeeds.
- A stale worker cannot resolve a new credential without re-reading state.
- Old references and lifecycle events remain as evidence.
- Revoking one version grants nothing over another.

Explicit limitation: revocation stops **future** use. It cannot unsend a
request already delivered to a provider. Reconciliation, not revocation, is the
tool for an in-flight external effect. Internal revocation is also not a
provider-side revocation of the key.

## 5. Lease and cache

`CredentialLease` is bound to operation, credential version, owner, principal
correlation and a deadline (max 30 s by default). It exposes `use(fn)` and
metadata only; there is no value getter. `dispose()` is best-effort: JavaScript
strings cannot be provably zeroized.

The resolver cache is keyed by `(version id, backend, reference, external
version)` with a 5 s default TTL. It never stores authorization or lifecycle
state: state is re-read from PostgreSQL before the cache is considered.
Security-sensitive operations bypass it. No cache is used for administration.

## 6. Concurrency evidence

Real PostgreSQL, two independent Prisma connections:

- two concurrent activations: exactly one succeeds; one active version remains;
- two concurrent rotations: versions are not duplicated and exactly one active
  version survives any interleaving;
- rotation uses a credential row lock; revocation uses a conditional update
  (`updateMany` with the expected state) inside one transaction with its event;
- revocation followed by resolution: the next resolution is denied;
- a warm cache after revocation: denied, not served.

Replay of a committed rotation is compatible. A replay with a version that is
not verified is rejected as incompatible.
