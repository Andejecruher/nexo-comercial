#!/bin/sh
# postgres:16-alpine mounts (read-only):
#   deploy/saas-local/bootstrap-postgres.sh -> /docker-entrypoint-initdb.d/10-nexo-bootstrap.sh
#   backend/prisma/saas/roles.sql           -> /docker-entrypoint-initdb.d/nexo/roles.sql
# Keep roles.sql below the top level so the Docker entrypoint does not run it twice.
# Run only on a fresh volume; the entrypoint does not replay initialization.
# Use a subshell so this also works when Docker sources a non-executable mount.
(
  set +x
  set -eu

  fail() { printf '%s\n' "$*" >&2; exit 1; }
  if [ "${POSTGRES_USER-}" != nexo_local_admin ] || [ "${POSTGRES_DB-}" != nexo_phase01_saas_dev ]; then
    fail 'SaaS bootstrap requires POSTGRES_USER=nexo_local_admin and POSTGRES_DB=nexo_phase01_saas_dev'
  fi

  set -- "${NEXO_LOCAL_MIGRATOR_PASSWORD-}" "${NEXO_LOCAL_RUNTIME_PASSWORD-}" \
    "${NEXO_LOCAL_WORKER_PASSWORD-}" "${NEXO_LOCAL_PLATFORM_PASSWORD-}"
  for password do
    [ -n "$password" ] || fail 'SaaS bootstrap requires all four role passwords'
  done
  while [ "$#" -gt 0 ]; do
    password=$1
    shift
    for other do
      [ "$password" != "$other" ] || fail 'SaaS bootstrap requires distinct role passwords'
    done
  done
  unset password other PGSERVICE PGHOSTADDR PGOPTIONS

  psql -X -q -v ON_ERROR_STOP=1 -h /var/run/postgresql -p 5432 -U nexo_local_admin -d nexo_phase01_saas_dev <<'SQL'
DO $preflight$
BEGIN
  IF current_database() <> 'nexo_phase01_saas_dev'
    OR current_user <> 'nexo_local_admin'
    OR current_setting('cluster_name') <> 'nexo-saas-local'
    OR current_setting('server_version_num')::integer NOT BETWEEN 160000 AND 169999
    OR inet_server_addr() IS NOT NULL
    OR EXISTS (SELECT FROM pg_roles WHERE rolname IN (
      'nexo_migrator', 'nexo_runtime', 'nexo_worker', 'nexo_platform', 'nexo_receive'
    )) THEN
    RAISE EXCEPTION 'SaaS bootstrap requires the fresh local PostgreSQL 16 cluster';
  END IF;
END;
$preflight$;

\i /docker-entrypoint-initdb.d/nexo/roles.sql

-- The validated bootstrap owns grants and schema ownership. Only enable the four
-- simulator-stack credentials; nexo_receive retains its original NOLOGIN.
\getenv migrator_password NEXO_LOCAL_MIGRATOR_PASSWORD
\getenv runtime_password NEXO_LOCAL_RUNTIME_PASSWORD
\getenv worker_password NEXO_LOCAL_WORKER_PASSWORD
\getenv platform_password NEXO_LOCAL_PLATFORM_PASSWORD

BEGIN;
SET LOCAL password_encryption = 'scram-sha-256';
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
SET LOCAL log_min_duration_statement = -1;
SET LOCAL log_min_duration_sample = -1;
SET LOCAL log_transaction_sample_rate = 0;
ALTER ROLE nexo_migrator LOGIN PASSWORD :'migrator_password';
ALTER ROLE nexo_runtime LOGIN PASSWORD :'runtime_password';
ALTER ROLE nexo_worker LOGIN PASSWORD :'worker_password';
ALTER ROLE nexo_platform LOGIN PASSWORD :'platform_password';
COMMIT;
SQL
)
