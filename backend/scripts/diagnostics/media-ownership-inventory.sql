-- Phase 2.6D read-only inventory of media that may still live in a public
-- bucket. It changes nothing and prints no credential or signed URL.
--
-- Run only against a database you are authorized to inspect, for example:
--   psql "$DATABASE_URL" -f backend/scripts/diagnostics/media-ownership-inventory.sql
--
-- A row with owner_tenant_id NULL is historical or ambiguous: it is NOT
-- evidence that the object is private or safe. Results feed the future,
-- separately authorized migration (determine owner -> copy private -> verify
-- hash -> update references -> verify access -> revoke public -> clean).

-- 1. Campaign attachments (public bucket by construction in 2.6D).
SELECT
  'campaign_attachment' AS object_type,
  ca.id                  AS local_id,
  ca.tenant_id           AS owner_tenant_id,
  ca.line_id             AS line_id,
  ca.template_id         AS template_id,
  ca.campaign_id         AS consumer_id,
  ca.mime_type           AS mime_type,
  ca.file_id             AS storage_object_id,
  ca.folder_id           AS storage_folder,
  (ca.url LIKE 'https://storage.googleapis.com/%') AS has_public_url,
  (ca.tenant_id IS NULL)  AS owner_missing
FROM campaign_attachments ca
ORDER BY ca.created_at, ca.id;

-- 2. Generic attachments: tenant-owned message media should already be
--    private/GCS; historical rows may still point at a provider media id.
SELECT
  'attachment' AS object_type,
  a.id          AS local_id,
  a.tenant_id   AS owner_tenant_id,
  a.communication_line_id AS line_id,
  a.message_id  AS consumer_id,
  a.mime_type   AS mime_type,
  a.storage_key AS storage_object_id,
  a.processing_state AS state,
  (a.storage_key LIKE 'tenants/%') AS has_tenant_namespace,
  (a.storage_key LIKE 'conversations/%') AS has_legacy_namespace,
  (a.storage_key ~ '^[0-9]+$') AS is_provider_media_id,
  (a.cdn_url IS NOT NULL) AS has_cdn_url,
  (a.tenant_id IS NULL) AS owner_missing
FROM attachments a
ORDER BY a.created_at, a.id;

-- 3. Public-looking URLs referenced from campaign attachments.
SELECT
  'public_url_reference' AS finding,
  ca.id AS local_id,
  ca.tenant_id AS owner_tenant_id,
  ca.url AS public_url
FROM campaign_attachments ca
WHERE ca.url LIKE 'https://storage.googleapis.com/%'
   OR ca.view_url LIKE 'https://storage.googleapis.com/%'
ORDER BY ca.created_at, ca.id;

-- 4. Orphan references: attachment rows whose storage namespace is unknown.
SELECT
  'unknown_namespace' AS finding,
  a.id,
  a.tenant_id,
  a.storage_key,
  a.processing_state
FROM attachments a
WHERE a.storage_key NOT LIKE 'tenants/%'
  AND a.storage_key NOT LIKE 'conversations/%'
  AND a.storage_key !~ '^[0-9]+$'
ORDER BY a.created_at, a.id;
