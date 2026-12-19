# Tenant API contract

The API root is `/api/v1`. Successful responses use **bare JSON**, matching the registration HTTP
client already in the repository. In particular, do not read from `response.data`. Errors usually
return `{ "success": false, "error": "...", "code": "..." }`, with `issues` on validation errors. The
existing authentication middleware may return just `{ "error": "..." }`; the rate limiter returns
`{ "error": "...", "code": "RATE_LIMITED" }`. Branch on HTTP status and use `code` if present.

## Public: no JWT

| Method and path | Input | Success |
|---|---|---|
| `GET /public/tenants/check-slug` | `slug` query parameter | `200 { "slug": "acme", "available": true }` |
| `POST /public/tenants` | `multipart/form-data` | `201` registration receipt |
| `POST /public/tenants/resend-invitation` | JSON `{ email }` | `202` generic acknowledgement |

Availability returns only the normalized slug and a boolean. Reserved or occupied slugs return
`available: false`. Availability does not reserve anything: the registration can still return a
conflict.

### Registration fields

| Form field | Rule |
|---|---|
| `name` | Required; trim and collapse spaces; 1–150 characters after normalization |
| `slug` | Required; lowercase ASCII letters, numbers and interior hyphens after normalization; max 100 |
| `contactEmail` | Required; trimmed, lowercased, valid email; max 254. **This is the Owner's email.** |
| `ownerFullName` | Required; collapsed and trimmed; 1–255 characters. **There is no second email field.** |
| `contactPhone` | Optional; omit if empty; max 30; phone characters only |
| `timezone` | IANA name; default `America/Mexico_City` |
| `currency` | Supported ISO 4217 currency; normalized uppercase; default `MXN` |
| `primaryColor` / `secondaryColor` | `#RRGGBB`; normalized uppercase; defaults `#2563EB` / `#0F172A` |
| `logo` | Optional file; exactly one part if sent; PNG, JPEG or WebP, up to 2 MiB |

Unknown or repeated parts are invalid. Do not send `status`, `id`, `ownerId`, `logoStorageKey`,
`password` or any other server-managed field. The registration never accepts a password. Slug
normalization strips accents, collapses separators into hyphens and strips outer separators; it does
not silently truncate. Reserved: `admin`, `api`, `auth`, `login`, `registro`, `platform`, `app`,
`www`, `system`, `nexo`, `nexo-comercial`, `demo`.

### Registration receipt

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "name": "Acme Norte",
  "slug": "acme-norte",
  "status": "pending",
  "branding": {
    "primaryColor": "#2563EB",
    "secondaryColor": "#0F172A",
    "logoUrl": "https://api.example.test/api/v1/public/tenant-logos/…/logo.webp"
  },
  "onboarding": {
    "accountStatus": "pending_activation",
    "invitationStatus": "sent",
    "ownerEmail": "owner@example.test"
  },
  "createdAt": "2026-12-08T10:00:00.000Z"
}
```

`branding.logoUrl` is an absolute URL and is omitted when no logo exists. Treat it as opaque; never
build it from the slug or store a storage key in the client. `onboarding.invitationStatus` is
`sent`, `pending` or `failed` — the result of the delivery attempt, not a promise. The response never
includes hashes, the temporary password, activation tokens, JWTs, refresh tokens, storage keys,
permissions or other users' data, and establishes no session.

A `409` is ambiguous by design: `TENANT_SLUG_TAKEN` means choose another slug, while
`OWNER_EMAIL_IN_USE` means the email already belongs to an account. The message never confirms
account existence beyond what the caller already submitted.

### Resend

```bash
curl -X POST "$API/public/tenants/resend-invitation" \
  -H 'Content-Type: application/json' \
  -d '{"email":"owner@example.test"}'
```

Always `202` with a generic message, whether or not the email matches an eligible pending Owner.
This prevents enumeration. Eligible resends revoke the previous invitation atomically and respect
the server-side cooldown. Never present this as a guaranteed email send.

```bash
API=http://localhost:8000/api/v1
curl -G "$API/public/tenants/check-slug" --data-urlencode 'slug=Ácme Norte'
curl "$API/public/tenants" \
  -F 'name=Acme Norte' -F 'slug=acme-norte' \
  -F 'ownerFullName=Ana Pérez' \
  -F 'contactEmail=owner@example.test' -F 'primaryColor=#2563EB'
# Optional: -F 'logo=@logo.png;type=image/png'
```

## Owner: authenticated, no panel role

| Method and path | Input | Success |
|---|---|---|
| `GET /owner/tenant` | Bearer token and optional `X-Tenant-Id` selector | `200` Owner tenant context |
| `PUT /owner/tenant/branding` | JSON colors or multipart colors with optional `logo` file | `200` saved branding |

The tenant is resolved by the authenticated tenant middleware. Both endpoints require ownership of
that tenant and an active owner membership; the write also requires an active user account.
Neither endpoint accepts tenant IDs in the path or body. A member who does not own the selected
tenant cannot read or change its branding through these routes.

```json
{
  "tenant": {
    "id": "11111111-1111-4111-8111-111111111111",
    "name": "Acme Norte",
    "slug": "acme-norte",
    "status": "pending",
    "createdAt": "2026-12-08T10:00:00.000Z"
  },
  "branding": {
    "primaryColor": "#2563EB",
    "secondaryColor": "#0F172A",
    "onboardingCompletedAt": null
  },
  "owner": { "fullName": "Ana Pérez", "email": "owner@example.test" },
  "accountStatus": "active"
}
```

`403` means the authenticated user does not own a tenant. Owners have no panel roles, so every
panel-only endpoint returns `403` (see `SECURITY_BOUNDARIES.md`).

The write requires both six-digit HEX colors. The optional logo is a PNG, JPEG or WebP up to
2 MiB; the server optimizes it and returns an opaque public URL. Omission keeps the existing logo.
The first successful save records `onboardingCompletedAt`, even if an initial branding row is
missing. Saving branding does not activate a tenant or grant operational or platform access.

## Activation (existing auth system)

| Method and path | Input | Success |
|---|---|---|
| `GET /auth/activate-account/validate` | `token` query parameter | `200` validation result |
| `POST /auth/activate-account` | JSON `{ token, password, passwordConfirmation }` | `200` account activated |

These reuse the existing single-use invitation flow. The raw token is never logged, returned or
stored. Invalid, expired, revoked and already-used tokens return distinct controlled results. Do not
load analytics or third-party scripts on the activation page, and send `Referrer-Policy: no-referrer`.

## Platform administration

Every route below requires `Authorization: Bearer <access token>` with `SUPER_ADMIN`. Ordinary panel
roles cannot manage tenants. IDs are UUIDs.

| Method and path | Input | Success |
|---|---|---|
| `POST /tenants` | Same creation fields as public (adds `ownerFullName`), JSON without logo or multipart | `201` tenant |
| `GET /tenants` | Optional `cursor`, `limit` (default 20, max 100), `search`, `status` | `200 { tenants, meta }` |
| `GET /tenants/:id` | — | `200` tenant |
| `PATCH /tenants/:id` | JSON: `name`, `contactEmail`, `contactPhone`, `timezone`, `currency` | `200` tenant |
| `GET /tenants/:id/branding` | — | `200` branding |
| `PATCH /tenants/:id/branding` | JSON: `primaryColor`, `secondaryColor` | `200` branding |
| `PUT /tenants/:id/branding/logo` | Multipart with one `logo` file | `200` branding |
| `DELETE /tenants/:id/branding/logo` | — | `204` (also if already absent) |
| `PATCH /tenants/:id/status` | JSON: `status` (`pending`, `active`, `inactive`, `suspended`) | `200` tenant |

Admin creation also provisions the Owner and sends the invitation; it is not just a record insert.
An admin tenant adds `contactEmail`, optional `ownerId`/`contactPhone`, `timezone`, `currency`, and
`updatedAt` to the receipt; its branding also includes `updatedAt`. A blank phone string on `PATCH`
clears the stored value. Slug is immutable; status changes only through its dedicated endpoint.
There is no physical tenant deletion.

`search` matches name or slug case-insensitively. `meta` has `count` for this page, `hasNextPage` and
`nextCursor` when another page exists. Round-trip `nextCursor` unchanged with the original filters.

## Status codes

| Status | Client handling |
|---|---|
| `400` | Correct invalid fields, malformed multipart or corrupt/disproportionate image |
| `401` / `403` | Authenticate / show that the account lacks the required access |
| `404` | Record or local logo does not exist |
| `409` | `TENANT_SLUG_TAKEN` → another slug; `OWNER_EMAIL_IN_USE` → login or recovery |
| `413` | Resize or reduce the file; at most 2 MiB |
| `415` | Use PNG, JPEG or WebP matching the actual content |
| `429` | Slow down and retry after the current window |
| `500` | Show a generic message; do not promise idempotent retry |
| `503` | `PUBLIC_REGISTRATION_DISABLED`: hide or disable the form |

## Connecting the v0 frontend

Point `NEXT_PUBLIC_API_URL` at the backend origin and use the shared HTTP client. Do not set
`Content-Type` when sending `FormData`: the browser supplies the multipart boundary. Debounce
availability checks and cancel stale requests. Always handle `409` on submission. Render
`branding.logoUrl` only if present. The confirmation must be based on the backend response and never
redirect to `/admin`. See [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md).
