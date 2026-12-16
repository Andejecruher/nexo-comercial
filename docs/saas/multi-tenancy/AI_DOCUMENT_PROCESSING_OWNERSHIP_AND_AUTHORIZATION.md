# Document Processing Ownership and Authorization (Phase 2.8E.3)

**Status:** implemented for the manual admission contract. No permission,
capability or grant was added or enabled.

---

## 1. Ownership chain

For a message-bound attachment the reader rebuilds:

```
Tenant
  -> CommunicationLine (tenant, active)
  -> Conversation (tenant, line)
  -> Citizen (tenant)
  -> Message (tenant, conversation)
  -> Attachment (tenant, message, line, storage key, hash, size, stored)
  -> private object tenants/<tenant>/<category>/.../<attachment>-...
```

Every hop is a row predicate, not a caller claim. An attachment UUID is only a
lookup key.

`AttachmentDocumentSourceReader` rejects (opaque `DOCUMENT_NOT_FOUND` at HTTP):

- missing attachment, wrong tenant, `processing_state != stored`;
- message in another tenant or conversation in another tenant;
- citizen not in the tenant;
- line inactive or owned by another tenant;
- attachment line disagreeing with the conversation line;
- storage key outside `tenants/<tenant>/(messages|templates|campaigns)/`;
- storage key not naming the exact attachment;
- stored size disagreeing with the object;
- stored SHA-256 disagreeing with the object bytes.

A legacy `conversations/...` key is not accepted: it has no tenant namespace.

---

## 2. Physical ownership

Migration 99 makes the application chain a database constraint too:

```
jobs.(tenant_id, attachment_id)   -> attachments.(tenant_id, id)
results.(tenant_id, job_id)        -> jobs.(tenant_id, id)
results.(tenant_id, attachment_id) -> attachments.(tenant_id, id)
pages.(tenant_id, result_id)       -> results.(tenant_id, id)
```

A job of tenant B pointing at an attachment of tenant A fails in PostgreSQL.
The upgrade test `document-processing-upgrade.postgres.test.ts` proves it.

The job's tenant, attachment, actor, hashes, profile, extractor version,
request hash and idempotency key are immutable (guard trigger).

---

## 3. Admission authority

All of the following are required:

1. verified JWT and active session (existing middleware);
2. `TenantContext` resolved by `X-Tenant-ID` + active membership (existing);
3. tenant status `active`;
4. `tenant.messaging.read` **and** `tenant.ai.execution`;
5. `messaging_media` tenant capability;
6. `TENANT_DOCUMENT_PROCESSING_ENABLED`;
7. `DOCUMENT_PROCESSING_WORKER_ENABLED` (a declared consumer).

`messaging_media` alone never authorizes document processing. No new
permission or capability was introduced: the document gate is the module
switch and both existing permissions are required together. The Owner role
receives no automatic grant.

Reading and cancelling admitted work require the tenant context and both
permissions, but not the execution gate: a disabled module can still be
inspected and cancelled.

---

## 4. Authority during processing

Before reading the file the worker revalidates from rows:

- tenant exists and is active;
- the original actor membership is active and the user is active;
- the membership still holds both permission slugs;
- the `messaging_media` capability is still enabled;
- the document gate is still on;
- the attachment ownership chain and source hash still match;
- the lease, deadline and attempt token still hold.

A failure settles `revoked` (or `blocked` for a source problem) with a fenced
token. Handover of a conversation neither grants nor blocks manual document
processing; no conversational control state is used as document authority.

---

## 5. Idempotency

Logical identity:

```
tenant + attachment + source SHA-256 + profile + extractor version + request hash
```

- A compatible replay returns the same job (`200`).
- A second active job for the same attachment/profile is rejected (`409`)
  when its identity differs.
- A technical retry keeps the same row and attempt history.
- A new extractor version is a new explicit identity; an old result is never
  reused for it.
- A result from another tenant is unreachable even with an identical hash.

A partial unique index enforces at most one pending/running job per
attachment/profile.
