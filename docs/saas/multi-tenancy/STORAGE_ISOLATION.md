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
