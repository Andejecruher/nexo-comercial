# Credential Ownership and Resolution (Phase 2.8F.1)

**Status:** implemented boundary. Exact-owner resolution is enforced; no
productive secret backend exists.

---

## 1. Owner is a tagged union, not an optional tenant

```ts
type CredentialOwner =
  | { scope: 'platform' }
  | { scope: 'tenant'; tenantId: string }
  | { scope: 'line'; tenantId: string; lineId: string };
```

- "No tenant" and "tenant unknown" are different values and must not collapse
  into `tenantId: null`.
- A line owner always carries the tenant; the database enforces the pair with a
  composite FK to `communication_lines(communication_line_tenant_id, id)`.
- A tenant owner never names a line. A platform owner names neither.
- Ownership equality is exact: a tenant owner never equals a line owner even
  for the same tenant.

Physical CHECKs in migration 102:

```sql
(owner_scope = 'platform' AND tenant_id IS NULL AND line_id IS NULL) OR
(owner_scope = 'tenant'   AND tenant_id IS NOT NULL AND line_id IS NULL) OR
(owner_scope = 'line'     AND tenant_id IS NOT NULL AND line_id IS NOT NULL)
```

## 2. Resolution contract

`CredentialResolver.resolve` requires:

| Input | Rule |
| --- | --- |
| `operation` | Key of the closed `CREDENTIAL_OPERATIONS` catalogue |
| `owner` | Explicit tagged owner |
| `principal` | Kind (`user`/`service`/`ai`/`system`) and stable id |
| `resource` | Mandatory for operations that declare a binding; must agree with the owner |
| `correlationId` | Bounded, non-empty |
| `deadlineMs` | Clamped to the resolver maximum lease |
| `bypassCache` | Honoured, and forced for security-sensitive operations |

The provider and purpose are **derived from the operation catalogue**, never
accepted from the caller. A credential id, a secret name, a URI, an environment
variable or a payload reference is never used as authority or as a lookup key.

Order of checks:

1. operation catalogue;
2. owner scope allowed for the operation;
3. resource binding agrees with the owner;
4. authorization port returns an explicit grant;
5. the operation gate is enabled;
6. exact-owner credential and active version exist in PostgreSQL;
7. version is active, activated, not revoked and not retired;
8. the owner is still valid (tenant active, line active and same tenant);
9. the backend is not `legacy_encrypted` and its SecretStore is available;
10. secret access;
11. audit without the value;
12. bounded lease.

Any failure is a denial or an unavailability error. There is no second lookup
with a different owner.

## 3. Authorization is separate from infrastructure

The resolver depends on `CredentialAuthorizationPort`, not on a database role.
The default port denies everything (`DENY_ALL_CREDENTIAL_AUTHORIZATION`). A real
implementation must rebuild the actor's current membership and permission, and
must not treat a Prisma/database service account as commercial authority.

Resolution permissions are catalogue rows only:

- `tenant.providers.credentials.read`
- `tenant.providers.credentials.manage`
- `tenant.providers.credentials.rotate`
- `tenant.providers.credentials.revoke`

No Owner role, membership or tenant capability receives them automatically.
Tenant self-administration is an open decision (ADR-009), so they are not added
to the tenant-assignable list.

## 4. Gates are default-off

`CREDENTIAL_GATE_KEYS`:

- `provider_credentials.private_resolution`
- `provider_credentials.platform_resolution`
- `provider_credentials.rotation`
- `provider_credentials.revocation`

`DEFAULT_CREDENTIAL_GATE_REGISTRY` returns false for every key. A production
process must opt in explicitly; tests inject `StaticCredentialGateRegistry`.

## 5. Line resolution fallback (validation gate)

The 2.8F.0 finding was reproduced and confirmed at the caller boundary.

Before: `WhatsAppLineConfigResolver` accepted a line id without an owner,
and its default fallback loaded the default line into the cache without the
tenant constraint (owner key `any`). A private caller that omitted the tenant,
or named a foreign line that did not resolve, could be served a default or
historical line.

After:

- `requireTenantOwnership: true` rejects a context without an explicit tenant.
- A private caller that named a line or external identifier and did not resolve
  it throws instead of falling back to a default.
- The default line is cached under its owner key, so an unconstrained lookup
  cannot reuse a tenant default entry.
- Campaign service, campaign worker and campaign execution pass the tenant and
  require ownership.

Historical/platform callers keep their legacy behaviour when they do not set
the flag; legitimate historical compatibility is preserved. The private
credential boundary itself never uses the legacy line resolver.

## 6. DTO redaction

`toCredentialReferenceDto` returns identity, owner, provider, purpose, kind and
active-version state/timestamps. It deliberately omits the external reference,
the backend version and any value. Resolution audit events are typed and have no
value/header field.
