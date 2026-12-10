# Security hardening — Phase 2.4H

Status: **technical work in progress; independent review blocked. Phase 2.4 is
not declared complete.** Commercial operation stays disabled.

## Inventory verified at the start

- Branch `develop`, 1 commit ahead of `origin/develop`, local uncommitted work.
- 64 Prisma models, 40 enums, 70 migration directories before this checkpoint
  (last: `00000000000069_media_delivery_realtime_ownership`).
- New additive migration: `00000000000070_attachment_tenant_ownership`.

## Subcheckpoint matrix

| Subcheckpoint | Scope | Status |
| --- | --- | --- |
| 2.4H.1 Threat model & realtime authorization | platform/private separation, capability rooms, legacy broadcast | **Implemented & verified** (unit); distributed fan-out blocked |
| 2.4H.2 Attachment ownership & storage | `Attachment.tenant_id`, trigger, backfill, bind guards, legacy download block | **Implemented & verified** (PostgreSQL for constraints); HTTP 404 test pending |
| 2.4H.3 Session & realtime revocation | `sid` claim, session/expiry/status revalidation on connect + heartbeat | **Implemented & verified** (unit); 60 s window documented |
| 2.4H.4 Distributed workers & failure recovery | media PostgreSQL, Pub/Sub emulator, fencing, credentials | **Partial / Blocked**: fencing hardened and reviewed; media worker suite partial; Pub/Sub emulator unavailable |
| 2.4H.5 Full security regression | legacy routes, PostgreSQL constraints, negative matrix | **Partial**: PostgreSQL full suite green; legacy route audit partial |
| 2.4H.6 Independent security review | independent reviewer | **Blocked**: no independent reviewer; package prepared |

## Changes in this checkpoint

### Realtime authorization

- `tenant:{id}` rooms now require `tenant.messaging.read`, an active user and an
  active tenant. Membership or `tenant.workspace.read` alone is not enough.
- Tenant-owned durable events and `admin.notification` payloads are no longer
  emitted to `platform:admin`.
- The legacy bridge no longer broadcasts to the whole namespace.
- Assigned-user rooms are used only for historical events.

### Session revocation

- Access tokens carry `sid` (the refresh session `jti`).
- Connect and the 60 s heartbeat require: unexpired access token, active user,
  existing unrevoked unexpired session. Failure disconnects the socket and
  removes its rooms.

### Attachment ownership

- `attachments.tenant_id` UUID NULL, FK to `tenants(id)` `ON DELETE RESTRICT`,
  index.
- Backfill only from unambiguous Message/Citizen ownership; conflicting rows
  stay NULL.
- Trigger: owner immutable once set; a tenant-owned Message/Citizen can only
  receive an attachment of the same tenant.
- Create/bind paths derive tenant from the authorized context (conversation,
  line, message, citizen) and the template bind requires the conversation tenant.
- Legacy attachment routes never serve tenant-owned files.

### Outbox fencing

- Success and failure updates are now conditional on the attempt token.

## Evidence

```sh
npx prisma validate                 # valid
npx prisma generate                 # ok
DATABASE_URL=...phase24h_verify npx prisma migrate deploy   # 71 migrations
NODE_OPTIONS=... npx jest --runInBand                        # 183 passed + 1 skipped; 1838 passed, 2 skipped
DATABASE_URL=...phase24h_verify ... jest --config=jest.postgres.config.js --runInBand
                                    # 20/20 suites; 199 passed, 1 skipped
npx tsc --noEmit                    # clean
npx tsc --noEmit -p tsconfig.test.json  # clean
npx eslint "src/**/*.{ts,tsx}"       # 0 errors, 3 pre-existing warnings
npm run build                      # passed
```

Counts are +6 unit and +4 PostgreSQL tests versus the 2.4G baseline.

## Known limitations

- Realtime revocation and permission changes have a 60 s residual window.
- Signed URLs cannot be revoked before their 15 min expiry.
- Distributed Pub/Sub fan-out, duplication, retry and revocations were **not**
  executed: the emulator component is not installed (see TESTING.md).
- `MessageMediaService` has ownership checks verified by unit tests and the
  shared PostgreSQL messaging suites, but no dedicated two-worker PostgreSQL
  suite covering every case listed in the request.
- Legacy route audit is not exhaustive; tenant-owned modules stay disabled.
- Frontend tenant switching is not implemented; the contract is documented.
- Per-tenant enablement is a strategy (ADR-002), not code.

## Conditions before commercial enablement

1. Independent security review completed and High findings closed.
2. Distributed realtime fan-out tests executed against the Pub/Sub emulator.
3. A tenant-scoped attachment delivery endpoint (or an explicit decision that
   legacy 404 is the final behavior).
4. Frontend workspace switch with cache cleanup and late-event discard.
5. Per-tenant capability persistence with the global gate.
6. Dedicated media worker PostgreSQL concurrency suite.
