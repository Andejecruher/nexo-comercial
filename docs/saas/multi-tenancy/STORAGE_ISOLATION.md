# Storage isolation (Phase 2.4G)

Status: **tenant namespace implemented for new media objects; migration of
historical objects is pending and deliberately not executed**.

## Object naming

`GcsMediaStorage.key(lineId, conversationId, attachmentId, filename, tenantId?)`
is the only producer of media object names:

| Owner | Object name |
| --- | --- |
| tenant | `tenants/{tenantId}/messages/{conversationId}/{attachmentId}-{safeFilename}` |
| historical (`tenant_id IS NULL`) | `conversations/{lineId}/{conversationId}/{attachmentId}-{safeFilename}` |

`objectName` rejects everything except:

- `messages/...` (legacy provider uploads),
- `conversations/{line}/{conversation}/{file}`,
- `tenants/{uuid}/messages/{conversation}/{file}`.

`assertObjectPath` additionally rejects empty segments, `.`, `..`, backslashes,
`?`, `#`, `:`, control characters and names over 1024 bytes. Client-supplied
paths are never accepted: `MessageRepository.createAttachment` validates the
stored path and `withSignedMediaUrls` only signs keys that already passed
`isGcsMediaKey`.

## Read/write/delete rules

- Write: only the media worker after ownership reconstruction (see
  `MEDIA_ISOLATION.md`). Object creation uses `ifGenerationMatch: 0`, so a
  concurrent writer cannot overwrite an existing object.
- Read: `recover` verifies the object's `attachmentId` metadata, `validated`
  flag, size, content type, MD5 and SHA-256 before returning it.
- Signed URL: GET only, 15 minute expiry, `private, no-store` cache control,
  filename sanitized. No write permission is requested.
- Delete: only an interrupted/unvalidated upload is deleted, guarded by
  `ifGenerationMatch` so a replacement generation is never removed.

## Signed URL limits

A signed URL is a bearer capability. After a membership, tenant or session is
revoked, an already-issued URL can remain valid until its 15 minute expiry, unless
the provider offers revocation (this implementation does not). For resources that
require immediate revocation, the rollout plan requires an authenticated proxy
download instead. Do not claim immediate revocation for signed URLs.

## Pending

- No historical object was moved, renamed or deleted.
- No backfill of legacy `conversations/...` objects into the tenant namespace.
- `Attachment` has no tenant column yet (see `MEDIA_ISOLATION.md` residual risk).

## Phase 2.6D update — template, WABA and media isolation

Status: technically implemented and verified. No tenant enabled, no campaign
permission seeded, no real send, no Meta production account, no bucket/ACL
change; `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. 2.6E and 2.6F were not
started.

- `TemplateRepositoryScope` is mandatory, branded and runtime-validated; read
  and write are separated and the historical partition is explicit.
- WABA ownership is concurrency-safe through `waba_ownerships` and an upsert
  (migration 80). Same-tenant lines may share a WABA; another tenant, or a
  historical line, cannot.
- `TemplateManagementService` is scoped; a foreign line/template/WABA is never
  a fallback.
- Tenant template media uses private storage with a tenant namespace and signed
  access. `MessageService.sendTemplate` / `uploadTemplateMedia` resolve
  attachments by explicit tenant owner, not uploader or UUID.
- Private campaigns persist without dispatch; campaign media upload for tenants
  remains blocked until 2.6F.

Details and evidence:
[CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md](CAMPAIGN_TEMPLATE_AND_MEDIA_ISOLATION.md).


## Phase 2.6E update

Status: implemented and verified technically. No tenant was enabled, no campaign
was executed, no WhatsApp message was sent, no Meta production account was
queried, no bucket or ACL changed and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`.
Phase 2.6F and 2.6G were not started.

- `campaigns` and `templates` join the closed capability catalog and are disabled
  by default (migration 81 creates no capability row).
- `tenant.campaigns.read|manage|execute` and `tenant.templates.read|manage` are
  catalogue permissions, never automatic grants. `execute` enables no send path.
- The tenant campaign and template HTTP boundaries enforce JWT → TenantContext →
  capability → RBAC → scoped service → scoped repository.
- Private campaign creation persists without dispatch; private media uses the
  private bucket with signed access; the private template stream is blocked.
- Migration 81 also hardens WABA ownership for lines that predate the ownership
  row. The real upgrade path is covered by PostgreSQL tests.
- Campaign attachments persist a private marker (`private://`) instead of a public URL; materialization against Meta remains 2.6F.
Evidence and details: [CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md](CAMPAIGN_TEMPLATE_HTTP_AUTHORIZATION.md).


## Phase 2.6F update

No new bucket or ACL was created. Private campaign reads stay in `tenants/{tenantId}/campaigns/{attachmentId}/...`; the public bucket is never a fallback.

Status: technically implemented and verified with fixtures and a fake provider. No tenant was enabled, no real WhatsApp message was sent and `TENANT_OUTBOUND_MESSAGING_ENABLED=false`. Details: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md), [CAMPAIGN_RECIPIENT_ELIGIBILITY.md](CAMPAIGN_RECIPIENT_ELIGIBILITY.md).
