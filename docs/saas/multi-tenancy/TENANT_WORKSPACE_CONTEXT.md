# Tenant workspace context (frontend, Phase 2.4I.4)

Status: **implemented, mounted in the admin layout and tested**. The full
commercial dashboard remains Phase 2.9.

## Components

- `frontend/lib/shared/tenant-workspace-api.ts` — typed client for
  `/auth/tenants`, `/auth/tenant/select` and `/auth/tenant/context`.
- `frontend/store/shared/use-tenant-workspace-store.ts` — Zustand store with a
  monotonically increasing **generation**.
- `frontend/components/shared/tenant-workspace-provider.tsx` —
  `TenantWorkspaceProvider`, `useTenantWorkspaceController`,
  `useTenantWorkspace`.

## Safe transition

Selecting Tenant B while Tenant A is active:

1. Abort the in-flight controller (previous HTTP requests).
2. Increment the generation.
3. Clear every tenant-scoped value (tenant id, permissions, membership,
   capabilities, branding → defaults).
4. `POST /auth/tenant/select` authorizes the selection on the server.
5. Apply the context only if the generation is still current **and** the
   response tenant id matches the requested one.
6. Revalidate with `GET /auth/tenant/context` (`X-Tenant-ID`).
7. On failure, enter `error` with cleared data; the previous tenant's private
   data is never silently restored.

A late response from Tenant A carries an old generation and is discarded
(`applyContext` returns `false`). The same applies to a tenant list response that
arrives after a transition.

## Authorization rules

- `localStorage` may hold a UI preference only; it is never authorization. The
  selection is always revalidated by the backend.
- A user without memberships receives an empty authorized list and no workspace.
- `capabilities` express availability; `permissions` express authorization.
  Hiding a button is not a security boundary.
- Branding is visual personalization, not authorization. It is applied only in
  the `ready` phase and reset during transitions, preventing cross-tenant style
  leakage.

## Mounted UI

`app/(admin)/layout.tsx` wraps the admin workspace with
`TenantWorkspaceProvider` and renders `TenantWorkspaceSwitcher`, which lists only
backend-authorized selectable tenants, blocks the selector during a transition
and shows an unavailable-messaging or revoked-session state. It is a minimal
workspace, not a commercial dashboard.

## Tests

`frontend/tests/shared/store/tenant-workspace-store.test.ts` (8) and
`frontend/tests/shared/components/tenant-workspace-provider.test.tsx` (2) cover:
default deny, authorized selection, clearing on transition, stale response
discard, wrong-tenant response rejection, no restore after failure, stale list
discard, revocation, and late-response isolation between two tenants.
