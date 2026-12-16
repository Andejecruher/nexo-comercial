# AI Provider Credential Implementation (Phase 2.8F.1)

**Status:** implemented boundary, non-productive backend. No external provider is
enabled, no secret is migrated and no IAM is provisioned.

Related: `AI_CREDENTIAL_OWNERSHIP_AND_RESOLUTION.md`,
`AI_CREDENTIAL_VERSIONING_ROTATION_AND_REVOCATION.md`,
`AI_SECRET_BACKEND_ADAPTERS.md`, `AI_LEGACY_CREDENTIAL_MIGRATION_PLAN.md`,
`AI_SERVICE_IDENTITY_REQUIREMENTS.md`, `ADR-009`.

---

## 1. What exists after this phase

| Layer | Implementation |
| --- | --- |
| Persisted metadata | `provider_credentials`, `provider_credential_versions`, `credential_lifecycle_events` (migration `00000000000102_provider_credential_references`) |
| Ownership | Tagged owner union `platform` / `tenant` / `line`, with a physical composite FK to the line's tenant |
| Resolution | `CredentialResolver` - the only private boundary; exact owner, closed operation catalogue, gate, authorization, PostgreSQL revalidation, SecretStore access |
| Lease | `CredentialLease` - operation-bound, deadline-bound, no public value getter |
| Secret backend port | `SecretStore` with a deterministic `FakeSecretStore` and an explicitly unavailable `GcpSecretManagerSecretStore` |
| Lifecycle | `CredentialLifecycleService` - register, verify, activate, rotate, suspend, resume, revoke, retire |
| Audit | Typed resolution/lifecycle events; no value, header or token field exists in the event type |
| Line fallback | Private context requires an explicit tenant; an unresolved explicit line never falls back to a default; the default line is cached under its owner key |

## 2. Files

```
backend/prisma/schema.prisma                                   (3 models, 6 enums)
backend/prisma/migrations/00000000000102_provider_credential_references/migration.sql
backend/src/services/credentials/credential-catalog.ts
backend/src/services/credentials/credential-ownership.ts
backend/src/services/credentials/secret-store.port.ts
backend/src/services/credentials/fake-secret-store.ts
backend/src/services/credentials/gcp-secret-manager.secret-store.ts
backend/src/services/credentials/secret-store.registry.ts
backend/src/services/credentials/credential-gate.ts
backend/src/services/credentials/credential-authorization.ts
backend/src/services/credentials/credential-audit.ts
backend/src/services/credentials/credential-errors.ts
backend/src/services/credentials/credential-lease.ts
backend/src/services/credentials/credential-resolver.ts
backend/src/services/credentials/credential-lifecycle.service.ts
backend/src/services/credentials/credential-dto.ts
backend/src/services/whatsapp/whatsapp-line-config.resolver.ts  (private-context boundary)
```

## 3. Persisted model

`ProviderCredential` is the identity: `owner_scope`, optional `tenant_id` and
`line_id`, `provider_id`, `purpose`, `credential_kind`, creator and revision.
It stores no value.

`ProviderCredentialVersion` is immutable in identity: `credential_id`,
`version`, `secret_backend`, `external_reference`, `external_version`,
`policy_digest`, `correlation_id`, creator, rotation origin, state and
timestamps. It stores no value.

`CredentialLifecycleEvent` is append-only evidence: credential, optional
version, event type, from/to state, actor principal kind/id, correlation id,
bounded reason and timestamp.

The value lives only in the SecretStore backend. In tests that is the in-process
fake; in production the recommended backend is GCP Secret Manager, whose adapter
is unavailable in this phase.

## 4. What is deliberately not implemented

- No GCP Secret Manager call, SDK dependency or IAM binding.
- No migration of `CommunicationLine` ciphertext or any existing value.
- No dual-write.
- No new HTTP administration route that accepts or returns a secret value.
- No tenant capability and no automatic permission grant.
- No change to the historical `decryptOrRaw` path.
- No provider, model, OCR, parser, multicotizador or browser execution.

## 5. Verification

- Unit: `src/__tests__/unit/credentials/` and
  `src/__tests__/unit/whatsapp/line-resolution-private-context.test.ts`.
- PostgreSQL: `src/__tests__/postgres/provider-credentials.postgres.test.ts`
  (physical ownership, CHECKs, single active version, terminal revocation,
  append-only evidence, lifecycle, rotation, revocation, concurrent activation,
  sentinel non-persistence).

Full regression evidence is recorded in `AI_PHASE_2.8F.1_ACCEPTANCE.md`.

## 6. Configuration centralization

Direct `process.env` reads were consolidated only where the consumer could be
updated safely:

- `ANTHROPIC_API_KEY` in the Anthropic provider now reads `env`.
- `NVIDIA_API_KEY` / `ANTHROPIC_API_KEY` in LLM SDK readiness now read `env`.
- `GCS_SIGNER_SERVICE_ACCOUNT` is now declared in the central env schema and read
  by the GCS URL signer. The value is an identity, not a private key.

The `WHATSAPP_MEDIA_DIR`, `WHATSAPP_MEDIA_CACHE_TTL_MS` and
`WHATSAPP_MEDIA_CACHE_MAX_BYTES` reads remain direct: they are non-secret,
runtime-adjustable local settings, outside the credential surfaces of this
phase. No global serializable secret object was introduced and no secret was
widened to more consumers.
