# Credential Kind Authorization Verification (P-13)

**Phase:** 2.8F.5.4.1. **Defect:** P-13, confirmed in F.5.4.0.

## 1. Confirmed defect

The closed operation catalogue declares `credentialKinds` per operation, but
`CredentialResolver` queried only owner, provider and purpose. A persisted
`session_cookie` could therefore be resolved under `llm.generate` (which
accepts only `api_key`) and the SecretStore was accessed.

The F.5.4.0 diagnostic reproduced it with an injected store: the valid
`api_key` control resolved, the `session_cookie` under `llm.generate` also
resolved and accessed the store once, and the gate-off control refused with
zero accesses.

## 2. Correction

`CredentialResolver.resolve` now:

1. reads `provider_credentials.credential_kind` from PostgreSQL;
2. validates it against the closed `CREDENTIAL_KINDS` catalogue;
3. requires `operationPolicy(operation).credentialKinds` to include it;
4. denies with `credential_kind_not_allowed` **before** selecting a backend,
   reading the cache or calling `SecretStore.access`;
5. after the store await, re-reads state, revocation, retirement and kind, and
   denies if the kind no longer matches the operation policy.

The caller supplies no kind at all, so a caller cannot influence the check.

## 3. Authorization tuple

The resolver requires, jointly: exact owner tuple (scope, tenant, line),
provider, purpose, persisted credential kind, closed operation, active exact
version, non-revoked/non-retired state, live owner, bounded lease and enabled
gate. Authorization is checked before the lookup; the gate is checked before
the lookup; kind is checked before the store.

## 4. Fresh evidence

`backend/src/__tests__/unit/credentials/credential-resolver.test.ts`
(88 credential unit tests across 5 suites pass) covers:

| Case | Result |
| --- | --- |
| Allowed `api_key` under `llm.generate` | resolves, one store access |
| `session_cookie` under `llm.generate` | denied, **zero** store accesses |
| Manipulated kind `api_key_v2` | denied, zero store accesses |
| Foreign tenant credential | `no_active_credential`, zero store accesses |
| Revoked version | `version_not_active`, zero store accesses |
| Gate off | `gate_disabled`, zero store accesses |
| Concurrent kind change during store await | denied, secret not delivered |

## 5. Other catalogue operations

The defect was generic (no operation checked its declared kinds), so the same
single fix covers every catalogue row. No operation-specific exemption was
added. The catalogue remains the only source of allowed kinds.

## 6. Conditions and limits

- Unit evidence uses injected Prisma doubles and the fake secret store.
- The real-PostgreSQL credential suites (`provider-credentials`,
  `gcp-secret-manager-credential-resolution`) were rerun after the change and
  pass; they do not yet include a wrong-kind row.
- A production credential's persisted kind still depends on lifecycle
  registration validation; this fix is enforcement at resolution, not a
  replacement for it.
