# Frontend integration

The v0 landing and registration wizard keep their visual design. The wizard now talks to the real
API; a demo mode remains available for previews only.

## Entry points

| Route | Content |
|---|---|
| `/` | Public landing (no `/admin` redirect) |
| `/registro` | Three-step registration wizard |
| `/login` | Existing login; Owners are routed to the welcome |
| `/activate-account` | Existing activation screen for Owners and team members |
| `/onboarding/welcome` | Owner-only welcome with real tenant data |

Panel routes under `/admin` remain protected by `ProtectedRoute` and `requirePanelRole` semantics.

## Registration wizard

| Step | Behavior |
|---|---|
| 1. Company | `name`, auto-derived `slug`, `ownerFullName`, owner `contactEmail`, optional phone, timezone, currency. Zod validation. Debounced slug check with stale-request cancellation. |
| 2. Branding | Primary/secondary colors, optional logo, live preview, format/size validation, reset to defaults. |
| 3. Review | Summary, explicit note that the Owner account is created automatically and an invitation is sent. Real submit. |

`contactEmail` is the Owner's email. The label is **“Correo electrónico del propietario”** with a
description explaining that the account and invitation go there. There is no second email field and
no password field.

### Submission

- Build a `FormData` with text fields and the `File` object. Never send Base64.
- Do not set `Content-Type`; the browser adds the multipart boundary.
- The shared `apiClient` adds base URL, timeout, auth/device headers and skips auth for public calls.
- Disable the submit button while the request is in flight to prevent duplicate submissions.
- Treat the backend response as the only success signal.

### Demo mode

`NEXT_PUBLIC_TENANT_REGISTRATION_DEMO=true` selects an in-memory demo service. It clearly labels the
simulation, never creates records and never sends email. The real flow never silently falls back to
demo: any other value uses the HTTP service.

## Confirmation screen

Rendered only after a `201` receipt. It shows:

- tenant name, slug and status;
- logo (if present) and primary/secondary color swatches;
- Owner email and account status;
- invitation delivery state (`sent` / `pending` / `failed`) with distinct copy;
- activation instructions;
- links back to the landing and to login;
- a resend action only when delivery is not `sent`, using the secure generic endpoint.

It never redirects to `/admin`, never claims success without the backend, and never reports an email
as sent when the receipt says `pending` or `failed`.

## Owner login and welcome

- `useAuth.login` returns the stored user.
- If the user has no panel role, login redirects to `/onboarding/welcome`, ignoring any `/admin`
  `redirectTo`.
- `ProtectedRoute` sends authenticated Owners away from `/admin` to the welcome.
- The welcome client fetches `GET /owner/tenant` through `apiClient`. It renders only that tenant's
  name, slug, status, logo, colors, Owner name/email and account status.
- The Owner can preview the two colors and an optional logo, then save them with
  `PUT /owner/tenant/branding`. The form confirms completion only from the saved response, and
  reloads the completion state from `GET /owner/tenant`. `/register` is unchanged.
- It does not call operational endpoints, render other tenants' data or expose a full dashboard.
- Logout uses the existing `logout()` and returns to `/login`.

### Dynamic branding

`TenantBrandingProvider` sets scoped CSS variables:

```
--tenant-primary
--tenant-primary-foreground
--tenant-secondary
--tenant-secondary-foreground
```

Foreground values are chosen for accessible contrast. Missing or malformed colors fall back to Nexo
defaults. The provider never mutates the global admin theme and never accepts arbitrary tenant CSS.

## Configuration

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_API_URL` | Backend origin (default `http://localhost:8000`) |
| `NEXT_PUBLIC_TENANT_REGISTRATION_DEMO` | `true` enables the demo wizard only |

The backend must allow the frontend origin via CORS and the public registration flag must be
enabled in the environment. The frontend cannot enable public registration by itself.

## Sensitive data

- Never store passwords, activation tokens or the temporary password in `localStorage`.
- Remove the activation token from the URL after validation.
- Only the existing auth storage keys hold session material.
- Object URLs for local logo previews are revoked on change/unmount.
