# Media isolation (Phase 2.4G)

Status: **partially implemented and technically verified**. Tenant media workers
now reconstruct ownership from persisted rows and use a tenant namespace for new
objects. Full Attachment ownership is not closed yet (see *Residual risk*).

## Media matrix

| Resource | Producer | Consumer | Context source | Owner | Storage route | Authorization | Cross-access risk | State |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Inbound WhatsApp media | `MessageRepository.createInTransaction` (inbound) | `MessageMediaService` worker | message → conversation → line | `messages.tenant_id` | GCS, new objects `tenants/{tenantId}/messages/{conversationId}/...` | tenant/line ownership verified before download | provider `mediaId` is global; a stale attachment could point at another line's media | adapted (worker) |
| Attachment row | inbound message create; template upload; outbound send | message reads, signed URLs | `messageId` → message → conversation; `citizenId` → citizen | derived (no column) | n/a | message read scope; migration 67 trigger | an unbound attachment (`messageId NULL`) is only tied to `uploadedBy` | partial |
| Private media cache | `PrivateMediaStore.put` | AI turn / media download | caller-provided line id | hashed file name includes line id | local disk, mode 0600 | path never client-controlled | a wrong line id would read another line's cached bytes | adapted at call sites |
| Provider media download | Meta media endpoint | `WhatsAppProvider.fetchMedia` | resolved line credentials | line → tenant | n/a | `allowDefault:false`, `bypassCache:true`; SSRF destination allow-list; `redirect:'error'` | credential leak to arbitrary host | verified existing controls |
| Signed media URL | `withSignedMediaUrls` | API response | message list already scoped by repository | derived | GCS signed GET | only after an authorized message read; 15 min expiry | URL remains valid until expiry after membership revocation | adapted with documented limit |
| Template media upload | `MessageService.uploadTemplateMedia` | template send | conversation repository scope + line | conversation tenant | Meta media id in `PrivateMediaStore` | conversation and template line ownership checked | Attachment receipt has no tenant column | partial |
| Campaign media | campaign services | campaign worker | campaign/line | campaign tenant | GCS/private | out of 2.4G scope | campaign isolation not complete | blocked |

## Worker ownership reconstruction

`MessageMediaService.reconcile` claims an Attachment by id/state/attempts and then:

1. requires the Attachment's message and conversation;
2. resolves the receiving line from `attachments.communication_line_id`, falling
   back to the conversation line only when absent;
3. re-reads the line from PostgreSQL (`isActive`);
4. rejects when the message tenant and the conversation tenant disagree, or when
   the line tenant differs from the message tenant (`MEDIA_OWNERSHIP_MISMATCH`);
5. resolves provider credentials for that line with `allowDefault:false` and
   `bypassCache:true`;
6. writes the object under the tenant namespace when a tenant exists;
7. records `processingState`, checksum, size and MIME only after stream
   validation.

The job payload is never an ownership source. Retries keep the same
Attachment/line/message identity, and concurrent workers arbitrate with the
conditional claim.

## Storage namespace

- Tenant-owned: `tenants/{tenantId}/messages/{conversationId}/{attachmentId}-{filename}`.
- Historical (tenant `NULL`): `conversations/{lineId}/{conversationId}/{attachmentId}-{filename}`.
- Names are server-generated, normalized with `safeFilename`, validated by
  `assertObjectPath` (no `..`, no control characters, no scheme/query fragments).
- `objectName` accepts only the legacy conversation pattern, `messages/`, or the
  exact tenant UUID pattern.
- No historical object is moved in this checkpoint.

A namespace is not authorization: bytes are only downloaded after the ownership
checks above, and signed URLs are only produced for already-authorized message
reads.

## Attachment tenant ownership (Phase 2.4H)

Migration 70 adds `attachments.tenant_id` (UUID NULL, FK to `tenants` with
`ON DELETE RESTRICT`, indexed). Ownership is explicit from creation:

- Creation derives the tenant from the authorized context: the conversation,
  the communication line, the owning message or the owning citizen. Never from
  `uploadedBy`.
- Binding a receipt to a message requires `tenantId = conversation.tenantId`, so
  an attachment of another tenant (or an unowned historical one) is rejected.
- A trigger makes the owner immutable once set and rejects an attachment whose
  tenant disagrees with its message or citizen.
- Backfill derives ownership only from an unambiguous Message/Citizen
  agreement. Conflicting or ambiguous rows stay `NULL` and are never reusable by
  a tenant.
- Legacy attachment download routes (no TenantContext) return 404 for
  tenant-owned files.

## Residual risk

- Historical rows with no unambiguous owner stay `NULL`; they are not assigned
  to any tenant and cannot be bound from a tenant context.
- There is no tenant-scoped attachment download endpoint yet; tenant file
  delivery is therefore a blocked capability (legacy routes deliberately 404).
- Signed URLs remain valid until expiry (15 min); there is no immediate
  revocation.
- A dedicated two-worker `MessageMediaService` PostgreSQL suite covering every
  failure/retry case is still pending.
