# Security findings — Phase 2.4H

Severity: Critical / High / Medium / Low / Informational.
Status: **Fixed & verified** · Fixed (unit only) · Open · Accepted · Blocked.
Only defects reproduced from the code are listed as confirmed. Potential risks
that could not be reproduced are listed separately and are not called defects.

## Confirmed findings

### H-1 · Tenant-private realtime events delivered to `platform:admin`

- **Severity:** High
- **File/function:** `backend/src/services/realtime/websocket-gateway.service.ts`
  `emitAdminNotification`, `emitDurableEvent`.
- **Preconditions:** A platform administrator socket (any panel role) is open.
- **Impact:** Message-received notifications (contact name, phone, preview),
  conversation updates and handovers of every tenant were emitted to the
  `platform:admin` room. A global admin role implied access to tenant
  operational content, violating the platform/tenant separation.
- **Evidence:** Before the change `namespace.to(PLATFORM_ADMIN_ROOM).emit(...)`
  ran for every tenant-owned event and notification.
- **Mitigation:** Tenant-owned durable events and notifications are emitted only
  to the authorized tenant room. The platform room now receives only
  historical/platform events. Tenant-owned events no longer use the assigned
  user room (which bypasses tenant gating).
- **Regression test:** `websocket-gateway.service.test.ts` →
  "routes tenant-owned durable events only to the tenant room, never
  platform:admin" and "never delivers tenant-owned admin notifications to
  platform:admin".
- **Status:** Fixed & verified.

### H-2 · Tenant room granted by membership alone

- **Severity:** High
- **File/function:** `websocket-gateway.service.ts` `activeTenantIds` →
  `authorizedTenantIds`.
- **Preconditions:** Active membership and active tenant; no operational
  permission.
- **Impact:** An Owner holding only `tenant.workspace.read` joined
  `tenant:{id}` and received messaging events, more than the equivalent HTTP
  authorization allows.
- **Evidence:** The previous query selected only `{ userId, status: 'active' }`.
- **Mitigation:** The tenant room now requires `tenant.messaging.read` (the read
  capability for the event family delivered in this phase), an active user and
  an active tenant. Other event families must define their own capability rooms.
- **Regression test:** "does not join a tenant room without
  tenant.messaging.read (owner with workspace.read only)" and "joins the tenant
  room when the membership grants tenant.messaging.read".
- **Status:** Fixed & verified.

### H-3 · Open socket survives session revocation

- **Severity:** High
- **File/function:** `websocket-gateway.service.ts` (`isSessionAuthorized`,
  `syncAuthorization`), `backend/src/utils/token.util.ts`,
  `backend/src/services/auth.service.ts`.
- **Preconditions:** Logout or session revocation while a socket is open.
- **Impact:** The socket only verified the JWT at connect and revalidated
  memberships; a revoked session kept its privileges until the access token
  expiry, with no bound.
- **Evidence:** No session identifier existed in the access token and the
  heartbeat never queried `refresh_sessions`.
- **Mitigation:** Access tokens now carry the `sid` of the refresh session; the
  connect and the 60 s heartbeat require the session row to exist, be unrevoked
  and unexpired, the token to be unexpired and the user active. Invalid sockets
  are disconnected and their rooms dropped.
- **Regression test:** "drops a socket whose refresh session was revoked",
  "drops a socket whose access token already expired…", "drops a socket when
  the user account is inactive".
- **Status:** Fixed & verified (60 s residual window documented).

### H-4 · Unbound Attachment reusable across tenants

- **Severity:** High
- **File/function:** `backend/prisma/schema.prisma` (`Attachment`),
  `backend/prisma/migrations/00000000000070_attachment_tenant_ownership/migration.sql`,
  `backend/src/services/message.service.ts` (template upload + bind),
  `backend/src/repositories/message.repository.ts`,
  `backend/src/services/whatsapp/media.service.ts`.
- **Preconditions:** A user with memberships in Tenant A and Tenant B uploads a
  template media receipt in A and references it from B.
- **Impact:** `Attachment` had no tenant owner; an unbound row was owned only by
  `uploadedBy`, so a dual-membership user could reuse it in the other tenant.
- **Evidence:** The bind path filtered `{ id, messageId: null, uploadedBy }`
  with no tenant condition.
- **Mitigation:** Explicit `tenant_id` with a `RESTRICT` FK, an index, an
  immutability/consistency trigger, tenant-aware create and bind paths, and a
  legacy download block. Backfill derives ownership only from an unambiguous
  Message/Citizen agreement; ambiguous rows stay `NULL` and are not reusable by
  a tenant.
- **Regression test:** `messaging-child-integrity.postgres.test.ts` →
  "rejects a tenant-owned attachment bound to another tenant message",
  "rejects reassigning or clearing an attachment owner", "rejects binding an
  unowned-history attachment to a tenant message", "rejects a tenant-owned
  attachment bound to another tenant citizen".
- **Status:** Fixed & verified for the modeled paths. Full media-worker
  PostgreSQL coverage remains partial (see below).

### M-1 · Legacy bridge broadcast conversation events namespace-wide

- **Severity:** Medium
- **File/function:** `websocket-gateway.service.ts` `emitConversationEvent`.
- **Impact:** With the legacy bridge enabled, `conversation.updated`/`handover`
  reached every authenticated socket, not only authorized subscribers.
- **Mitigation:** Emit to the platform room and the conversation room only.
- **Status:** Fixed & verified by the updated gateway unit tests.

### M-2 · Outbox result writes not fenced by the attempt token

- **Severity:** Medium
- **File/function:** `backend/src/services/events/outbox-processor.service.ts`
  `processItem`.
- **Impact:** The success and failure updates were conditioned only on
  `status = 'sending'`. A worker that lost its lease could overwrite the result
  of the execution that owned the attempt.
- **Mitigation:** The updates now also require `sendAttemptToken` when the
  attempt has one.
- **Regression test:** existing `outbox-processor.service` suite (10 tests
  green); the fence tests cover the lost-attempt path.
- **Status:** Fixed & verified (unit). The window-closed path clears the fence
  before its status update; documented as a residual ordering detail.

### M-3 · Legacy attachment routes could serve tenant files

- **Severity:** Medium
- **File/function:** `backend/src/routes/conversations.routes.ts`
  (`/:id/attachments/:attachmentId/signed-url`, `.../content`).
- **Impact:** A global `conversaciones.view`/`tickets.view` permission could
  read a tenant-owned attachment through a legacy route with no TenantContext.
- **Mitigation:** Tenant-owned attachments return 404 on legacy routes.
- **Status:** Fixed & verified by typecheck; a dedicated HTTP test for the 404
  is pending.

## Potential risks (not confirmed defects)

| ID | Risk | Why not confirmed | Treatment |
| --- | --- | --- | --- |
| P-1 | A signed URL stays usable after permission revocation | Inherent to signed URLs | Accepted, documented (15 min) |
| P-2 | Realtime revocation is not immediate | Heartbeat design | Accepted, documented (60 s) |
| P-3 | Refresh rotation disconnects an old socket | `sid` binding | Accepted, documented |
| P-4 | Distributed Pub/Sub fan-out could cross subscribers | Emulator unavailable | **Blocked**; exact commands in TESTING.md |
| P-5 | Media worker has no dedicated PostgreSQL suite for two concurrent workers | Existing suites cover ownership, not every listed case | Partial |
| P-6 | Per-tenant enablement could be bypassed by a client flag | Not implemented | Pending, ADR-002 |
| P-7 | Frontend tenant switch could keep stale events | No safe switch UI | **Blocked** |

## Open / blocked summary

- Critical: none confirmed.
- High open: P-4 (distributed fan-out verification), P-7 (frontend switch),
  TM-19 (independent review).
- Commercial operation remains disabled (`TENANT_OUTBOUND_MESSAGING_ENABLED`
  off by default).

## Phase 2.4I findings

### F-1 · Lost-lease worker could release the fence and overwrite another execution

- **Severity:** High
- **File/function:** `outbox-processor.service.ts` `processItem`,
  `processTenantEvent`, `handleTenantSendFailure`, `terminateTenantEvent`.
- **Preconditions:** A send attempt fails and its lease expires while another
  worker claims the same outbox row.
- **Impact:** The WhatsApp-window-closed path cleared `send_attempt_token`
  before writing the terminal state with an unconditional `status = 'sending'`
  predicate. A concurrent worker could claim, send successfully and then have
  its state overwritten (failed/dead-lettered), losing the provider acceptance.
  Similar un-fenced writes existed for retry, checkpoint and termination.
- **Mitigation:** Every owner write is now conditional on the attempt token;
  the fence is released only after the outcome write and only for a retry the
  execution still owns; the final `sent` transition is token-fenced in a
  transaction and a lost lease rolls back. Uncertain results are never resent.
- **Regression test:** `outbox-fencing.postgres.test.ts` (real PostgreSQL,
  forced lease expiry and interleaving).
- **Status:** Fixed & verified.

### I-1 · Legacy route audit is not exhaustive

- **Severity:** Medium
- **Impact:** Un-audited legacy endpoints could expose tenant-owned data if a
  module is later enabled.
- **Mitigation:** Tenant-owned modules remain blocked; legacy attachment routes
  return 404 for tenant-owned files.
- **Status:** Open (blocked by scope/time in this checkpoint).

### I-2 · Dedicated media two-worker PostgreSQL suite is missing

- **Severity:** Medium
- **Impact:** Concurrency, retry and credential rotation for the media worker
  are covered by shared/unit suites, not by a dedicated PostgreSQL concurrency
  suite.
- **Status:** Open.

### I-3 · Distributed realtime verification not executed

- **Severity:** Medium
- **Impact:** Multi-instance fan-out, duplication, revocation and
  capability-disable behavior are not proven.
- **Mitigation:** Pub/Sub emulator unavailable; commands documented in
  `TESTING.md`. Not represented as passing.
- **Status:** Blocked (environment).

### I-4 · Inbound capability is catalogued but not enforced in ingestion

- **Severity:** Low/Medium
- **Impact:** Disabling `messaging_inbound` does not yet change ingestion
  behavior; the documented policy is not implemented.
- **Status:** Open.

### I-5 · Independent security review unavailable

- **Severity:** Process
- **Status:** Blocked; not claimed as approved.

## Phase 2.4J status updates

These supersede the earlier status lines:

- **I-1 (legacy route audit):** still **Open**. A family-level mounted inventory
  was added; the per-endpoint matrix is not complete.
- **I-2 (media PostgreSQL suite):** **partially closed**. A dedicated isolated
  suite now covers two-worker claim, capability parking, foreign line rejection
  and storage-failure recovery. Rotation/tampered-payload/file-integrity cases
  are still not exhaustive.
- **I-3 (distributed realtime):** **closed for this environment**. The Pub/Sub
  emulator was available: fan-out 2/2 and realtime ingress 13/13 passed. It was
  not a production service and the emulator was stopped afterwards.
- **I-4 (inbound capability):** **closed**. Ingestion and the inbox consumer
  both honour the capability; parked events keep their owner and resume
  idempotently.
- **I-5 (independent review):** still **Blocked**.

No finding was downgraded without an executed test.
