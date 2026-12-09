# Account activation

Owner activation reuses the existing invitation and auth system. There is no second token system,
no separate password endpoint and no parallel session model.

## Flow

```mermaid
sequenceDiagram
    autonumber
    participant O as Owner
    participant FE as Frontend
    participant API as Auth API
    participant DB as PostgreSQL

    O->>FE: opens /activate-account?token=…
    FE->>API: GET /auth/activate-account/validate?token=…
    API->>DB: look up SHA-256(token)
    alt valid and pending
        API-->>FE: 200 { valid: true, email, name, expiresAt, teamName }
    else expired / revoked / accepted
        API-->>FE: 200 { valid: false, reason }
    else unknown token
        API-->>FE: 200 { valid: false, reason: "invalid" }
    end
    O->>FE: sets password + confirmation
    FE->>API: POST /auth/activate-account { token, password, passwordConfirmation }
    API->>DB: atomic consume invitation + set password + isActive = true
    API-->>FE: 200 activated
    O->>FE: login
    FE->>API: POST /auth/login
    API-->>FE: JWT (Owner has roles: [])
```

## Reused components

- `UserInvitation` model and statuses (`pending`, `sent`, `failed`, `accepted`, `expired`, `revoked`).
- Invitation token generation: 32 random bytes, base64url, SHA-256 stored.
- `UserService.validateInvitation` / `activateInvitation` and the existing routes:
  - `GET /api/v1/auth/activate-account/validate`
  - `POST /api/v1/auth/activate-account`
- Existing password hashing and policy.
- Existing login and refresh endpoints.

## Guarantees

- **Single use:** consumption is atomic; a second activation fails with `409 used`.
- **Expiring:** expiry is stored server-side and checked on validation and activation.
- **Revocable:** resend revokes previous invitations before creating a new one.
- **Race-safe:** only one activation can transition the invitation to `accepted`.
- **No plaintext at rest:** only the token hash is persisted.
- **No leakage:** the raw token is never logged, never returned by the API, and never sent to
  analytics. The activation page sends `Referrer-Policy: no-referrer` and removes the token from the
  address bar after validation.

## States handled by the existing screen

| State | UX |
|---|---|
| Valid | Show invitation context and password form |
| Expired | Explain the link expired; ask for a new invitation |
| Revoked | Same safe message; do not reveal why |
| Already used | Tell the Owner to sign in |
| Invalid / tampered | Generic invalid-link message |
| Invalid password | Inline validation; account not activated |
| Success | Confirm activation and link to login |
| Connection / server error | Generic retry message; do not claim activation |

After activation the Owner account is `isActive = true`, has no roles, and can log in. The tenant
status is independent: activation does not automatically activate the tenant.
