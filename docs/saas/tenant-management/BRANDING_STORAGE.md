# Logo storage, branding and recovery

PostgreSQL stores only a server-generated key `{tenantId}/branding/{assetId}.webp`. Uploads
must declare PNG, JPEG, SVG or WebP and match the detected format and a successful decode. SVG is
rasterized after rejecting active or external content (scripts, event handlers, entities, remote
references) and is never served as-is. The file limit
is 2 MiB; multipart has 16 KiB additional overhead. Images must be single-frame, no side may exceed
4096 px, and the longest side cannot exceed five times the shortest. Output is proportional WebP, at
most 1024 px per side, without upscaling and with transparency preserved. A new key is generated for
each replacement.

| Variable                         | Default / meaning                                                                                                    |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `GCS_PUBLIC_BUCKET`              | `voz_ciudadana_public`; public bucket shared with campaign attachments. Object names always start with the tenant id |
| `GOOGLE_APPLICATION_CREDENTIALS` | ADC used to write/read the bucket; the runtime identity needs object create/read/delete permissions                  |

There is no local-disk mode: logos always live in `GCS_PUBLIC_BUCKET` under
`{tenantId}/branding/{assetId}.webp`, built with `buildTenantObjectPath()` like campaign and
conversation media. The public URL is
`https://storage.googleapis.com/<GCS_PUBLIC_BUCKET>/<object>` and is derived on read; it is never
persisted. Do not grant anonymous writes, deletes or listing, and do not use this bucket for private
media. Credentials and signed URLs are not persisted.

## Replacement and failure handling

Replacement validates and stores the new object, locks only the branding row for the reference swap,
commits, then deletes the previous object. Removal clears the reference before deleting. A confirmed
failing database write triggers cleanup of the new object. When the outcome cannot be verified, the
code retains the object rather than risk deleting a live reference. Object deletion failures are
logged with an opaque generated key for reconciliation.

PostgreSQL and object storage do not share a transaction. A crash or a failed cleanup can leave an
unreferenced object. Before removing one manually, verify that it is no longer referenced, no write is
in flight, and sufficient time has elapsed since upload. For GCS, an old URL may remain fetchable
until cleanup succeeds and intermediary caches expire. No background cleanup job is introduced in
this phase.

During registration the logo is uploaded **before** the tenant transaction and compensated if the
transaction fails, so a rejected registration does not leave an authorized-looking asset. See
[OWNER_PROVISIONING.md](OWNER_PROVISIONING.md).

## Tenant branding contract (frontend)

The wizard and the Owner welcome screen consume the same stable variables. The shared
`TenantBrandingProvider` sets them on a scoped wrapper; components never write global theme values.

| Variable                        | Source                                            |
| ------------------------------- | ------------------------------------------------- |
| `--tenant-primary`              | `branding.primaryColor` (validated `#RRGGBB`)     |
| `--tenant-primary-foreground`   | Contrast-safe black/white computed from primary   |
| `--tenant-secondary`            | `branding.secondaryColor`                         |
| `--tenant-secondary-foreground` | Contrast-safe black/white computed from secondary |

When the values are missing or malformed, the provider falls back to Nexo defaults (`#2563EB` /
`#0F172A`) so a broken tenant record cannot break the page. These variables must not override the
global admin identity. Do not accept arbitrary tenant HTML, CSS or remote font URLs.
