-- Idempotent offline admin pre-step for an already-populated SaaS database.
-- Run once as the bootstrap administrator before applying migration
-- 00000000000020_whatsapp_receive_only. It creates the dedicated receive-only
-- principal that that migration grants against, without relaxing the empty-db
-- bootstrap in roles.sql and without storing any credential or password here.
BEGIN;

DO $prepare_receive_role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'nexo_receive') THEN
    CREATE ROLE nexo_receive NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_roles WHERE rolname = 'nexo_receive'
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
  ) OR EXISTS (
    SELECT FROM pg_catalog.pg_auth_members membership
    JOIN pg_catalog.pg_roles member ON member.oid = membership.member
    WHERE member.rolname = 'nexo_receive'
  ) THEN
    RAISE EXCEPTION 'Unsafe existing role or inherited privileges: nexo_receive';
  END IF;

  -- CONNECT is granted idempotently; LOGIN credentials remain out of band.
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO nexo_receive', current_database());
END;
$prepare_receive_role$;

COMMIT;
