# Tenant schema

Two additive migrations implement this phase. Previous migrations are unchanged.

| Migration | Contents |
|---|---|
| `00000000000060_create_tenants` | `tenant_status`, `tenants`, `tenant_branding`, indexes and FK |
| `00000000000061_add_tenant_owner` | `tenants.owner_id` (nullable), `idx_tenants_owner_id`, FK to `users(id)` |

## Entity relationship

```mermaid
erDiagram
    USER ||--o{ TENANT : "owns (Tenant.ownerId)"
    USER ||--o{ USER_INVITATION : "receives"
    TENANT ||--|| TENANT_BRANDING : "has"

    USER {
        uuid id PK
        varchar email UK
        varchar hashed_password
        varchar full_name
        boolean is_active
        boolean is_superuser
    }
    TENANT {
        uuid id PK
        varchar name
        varchar slug UK
        varchar contact_email
        varchar contact_phone
        varchar timezone
        varchar currency
        uuid owner_id FK "nullable, ON DELETE SET NULL"
        tenant_status status
        timestamptz created_at
        timestamptz updated_at
    }
    TENANT_BRANDING {
        uuid id PK
        uuid tenant_id FK UK
        varchar primary_color
        varchar secondary_color
        varchar logo_storage_key
        timestamptz created_at
        timestamptz updated_at
    }
    USER_INVITATION {
        uuid id PK
        uuid user_id FK
        varchar token_hash UK
        timestamptz expires_at
        invitation_status status
        timestamptz accepted_at
        timestamptz revoked_at
    }
```

## `tenants`

| Column | Notes |
|---|---|
| `id` | UUID primary key, database default |
| `name` | `varchar(150)`, normalized |
| `slug` | `varchar(100)`, unique `uq_tenants_slug`, immutable after creation |
| `contact_email` | `varchar(254)`; also the Owner's email for new tenants |
| `contact_phone` | `varchar(30)`, nullable |
| `timezone` / `currency` | validated on write |
| `owner_id` | UUID nullable, FK `tenants_owner_id_fkey` → `users(id)` `ON DELETE SET NULL`; index `idx_tenants_owner_id` |
| `status` | `tenant_status`, default `pending` |
| timestamps | `timestamptz(6)` |

`owner_id` is nullable **only** so historical tenants remain valid. Every new tenant is created with
an Owner by `TenantProvisioningService`. There is intentionally no unique constraint on `owner_id`:
the relation is `User 1:N Tenant` for forward compatibility, even though the current welcome screen
reads the latest owned tenant.

## `tenant_branding`

One row per tenant (`uq_tenant_branding_tenant_id`, cascade on tenant delete). The service always
creates it with the tenant. `logo_storage_key` stores only the opaque server-generated key, never a
public URL or client input. Migration `00000000000064_add_branding_onboarding_completion` adds the
nullable `onboarding_completed_at` timestamp. Registration leaves it unset; the first successful
owner save sets it. Platform edits do not mark owner onboarding complete.

## Invitations

Invitations reuse the existing `UserInvitation` model. Only the SHA-256 `token_hash` is stored. The
raw token exists in memory for the email send and is never persisted or logged. A partial unique
index on `token_hash` and the atomic consumption path prevent double activation.

## Operational modules

No operational module receives `tenant_id` in this phase. Adding it later requires a separate,
backward-compatible migration plan, data backfill and query scoping; do not assume isolation from
the existence of these tables.

## Verification

Both migrations were exercised on a disposable PostgreSQL 16 database. The schema-to-database diff
reported no tenant-related drift; unrelated baseline drift is outside this change.
