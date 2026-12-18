-- Tenant membership audit (read-only).
--
-- Detects users that hold tenant-scoped access (user_roles) or own a tenant
-- (tenants.owner_id) without the matching tenant_memberships row. Run before
-- disabling ALLOW_DEFAULT_TENANT_FALLBACK.
--
-- Usage:
--   psql "$DATABASE_URL" -f backend/prisma/scripts/audit-tenant-memberships.sql

\echo '1) user_roles without a tenant_memberships row'
SELECT
  ur.tenant_id,
  t.slug AS tenant_slug,
  ur.user_id,
  u.email,
  count(*) AS role_count
FROM user_roles ur
JOIN tenants t ON t.id = ur.tenant_id
JOIN users u ON u.id = ur.user_id
LEFT JOIN tenant_memberships tm
  ON tm.tenant_id = ur.tenant_id AND tm.user_id = ur.user_id
WHERE tm.id IS NULL
GROUP BY ur.tenant_id, t.slug, ur.user_id, u.email
ORDER BY t.slug, u.email;

\echo '2) tenants.owner_id without an owner membership'
SELECT
  t.id AS tenant_id,
  t.slug,
  t.owner_id,
  u.email AS owner_email,
  tm.status AS membership_status,
  tm.is_owner AS membership_is_owner
FROM tenants t
JOIN users u ON u.id = t.owner_id
LEFT JOIN tenant_memberships tm
  ON tm.tenant_id = t.id AND tm.user_id = t.owner_id
WHERE tm.id IS NULL OR tm.is_owner IS DISTINCT FROM true
ORDER BY t.slug;

\echo '3) memberships still invited for already active users'
SELECT
  tm.tenant_id,
  t.slug AS tenant_slug,
  tm.user_id,
  u.email,
  tm.status
FROM tenant_memberships tm
JOIN tenants t ON t.id = tm.tenant_id
JOIN users u ON u.id = tm.user_id
WHERE tm.status = 'invited' AND u.is_active = true
ORDER BY t.slug, u.email;

\echo '4) summary'
SELECT
  (
    SELECT count(*)
    FROM user_roles ur
    LEFT JOIN tenant_memberships tm
      ON tm.tenant_id = ur.tenant_id AND tm.user_id = ur.user_id
    WHERE tm.id IS NULL
  ) AS user_roles_without_membership,
  (
    SELECT count(*)
    FROM tenants t
    LEFT JOIN tenant_memberships tm
      ON tm.tenant_id = t.id AND tm.user_id = t.owner_id
    WHERE t.owner_id IS NOT NULL
      AND (tm.id IS NULL OR tm.is_owner IS DISTINCT FROM true)
  ) AS owners_without_owner_membership,
  (
    SELECT count(*)
    FROM tenant_memberships tm
    JOIN users u ON u.id = tm.user_id
    WHERE tm.status = 'invited' AND u.is_active = true
  ) AS invited_memberships_for_active_users;
