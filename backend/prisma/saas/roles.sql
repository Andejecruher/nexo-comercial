-- Run once as the bootstrap administrator of a verified NEW dedicated database.
-- No passwords are stored here. Provision distinct LOGIN credentials out of band.
BEGIN;

DO $bootstrap$
DECLARE
  role_name text;
BEGIN
  IF EXISTS (
    SELECT FROM pg_catalog.pg_tables
    WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
  ) OR EXISTS (SELECT FROM pg_namespace WHERE nspname = 'saas') THEN
    RAISE EXCEPTION 'SaaS role bootstrap requires a new, empty database';
  END IF;
  FOREACH role_name IN ARRAY ARRAY['nexo_migrator', 'nexo_runtime', 'nexo_worker', 'nexo_platform'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
        role_name
      );
    END IF;
    IF EXISTS (
      SELECT FROM pg_roles WHERE rolname = role_name
        AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) OR EXISTS (
      SELECT FROM pg_auth_members membership JOIN pg_roles member ON member.oid = membership.member
      WHERE member.rolname = role_name
    ) THEN
      RAISE EXCEPTION 'Unsafe existing role or inherited privileges: %', role_name;
    END IF;
  END LOOP;

  -- Dedicated receive-only principal: never inherits, never joins a privileged
  -- group, and carries no dispatch, media, simulation or table-read authority.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'nexo_receive') THEN
    CREATE ROLE nexo_receive NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname = 'nexo_receive'
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
  ) OR EXISTS (
    SELECT FROM pg_auth_members membership JOIN pg_roles member ON member.oid = membership.member
    WHERE member.rolname = 'nexo_receive'
  ) THEN
    RAISE EXCEPTION 'Unsafe existing role or inherited privileges: nexo_receive';
  END IF;

  EXECUTE format('REVOKE CONNECT, CREATE, TEMP ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO nexo_migrator', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO nexo_runtime, nexo_worker, nexo_platform, nexo_receive', current_database());
END;
$bootstrap$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA saas AUTHORIZATION nexo_migrator;

COMMIT;
