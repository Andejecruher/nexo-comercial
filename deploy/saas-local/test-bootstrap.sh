#!/bin/sh
# Offline contract check; the psql stub never contacts a database.
set -eu
cd "$(dirname "$0")/../.."

fail() { printf '%s\n' "$*" >&2; exit 1; }
bootstrap=deploy/saas-local/bootstrap-postgres.sh
fixtures=deploy/saas-local/seed-dev.sql
[ -f "$bootstrap" ] || fail "missing $bootstrap"
[ -f "$fixtures" ] || fail "missing $fixtures"
sh -n "$bootstrap"

psql() {
  [ "${expect_rejection-no}" = no ] || fail 'rejected input reached psql'
  [ "$*" = '-X -q -v ON_ERROR_STOP=1 -h /var/run/postgresql -p 5432 -U nexo_local_admin -d nexo_phase01_saas_dev' ] || fail 'unexpected psql connection options'
  sql=$(while IFS= read -r line; do printf '%s\n' "$line"; done)
  case "$sql" in
    *"current_setting('cluster_name') <> 'nexo-saas-local'"*'\i /docker-entrypoint-initdb.d/nexo/roles.sql'*) ;;
    *) fail 'expected verified cluster before the validated roles.sql' ;;
  esac
  for role in migrator runtime worker platform; do
    name="NEXO_LOCAL_$(printf '%s' "$role" | tr '[:lower:]' '[:upper:]')_PASSWORD"
    case "$sql" in
      *"\getenv ${role}_password $name"*"ALTER ROLE nexo_$role LOGIN PASSWORD :'${role}_password';"*) ;;
      *) fail "expected environment-sourced LOGIN for nexo_$role" ;;
    esac
  done
  case "$sql" in
    *'ALTER ROLE nexo_receive '*|*'mock-'*) fail 'unexpected receive mutation or plaintext interpolation into SQL' ;;
  esac
  printf '%s\n' 'psql called'
}

export POSTGRES_USER=nexo_local_admin POSTGRES_DB=nexo_phase01_saas_dev
export NEXO_LOCAL_MIGRATOR_PASSWORD=mock-migrator NEXO_LOCAL_RUNTIME_PASSWORD="mock-'runtime"
export NEXO_LOCAL_WORKER_PASSWORD=mock-worker NEXO_LOCAL_PLATFORM_PASSWORD=mock-platform

[ "$(. "$bootstrap")" = 'psql called' ] || fail 'expected one psql invocation'

reject() {
  expected=$1
  shift
  status=0
  output=$( (expect_rejection=yes; "$@") 2>&1) || status=$?
  [ "$status" -eq 1 ] && [ "$output" = "$expected" ] || fail "expected rejection: $expected (exit $status: $output)"
}
wrong_db() { POSTGRES_DB=nexo_phase01_saas_test; . "$bootstrap"; }
wrong_user() { POSTGRES_USER=postgres; . "$bootstrap"; }
missing_password() { unset NEXO_LOCAL_WORKER_PASSWORD; . "$bootstrap"; }
duplicate_password() { NEXO_LOCAL_WORKER_PASSWORD=$NEXO_LOCAL_RUNTIME_PASSWORD; . "$bootstrap"; }
reject 'SaaS bootstrap requires POSTGRES_USER=nexo_local_admin and POSTGRES_DB=nexo_phase01_saas_dev' wrong_db
reject 'SaaS bootstrap requires POSTGRES_USER=nexo_local_admin and POSTGRES_DB=nexo_phase01_saas_dev' wrong_user
reject 'SaaS bootstrap requires all four role passwords' missing_password
reject 'SaaS bootstrap requires distinct role passwords' duplicate_password

for account in platform owner_a owner_b shared restricted; do
  name="NEXO_LOCAL_FIXTURE_$(printf '%s' "$account" | tr '[:lower:]' '[:upper:]')_PASSWORD"
  grep -Fx "\\getenv ${account}_password $name" "$fixtures" >/dev/null || fail "missing fixture credential binding: $name"
done
grep -F "saas.crypt(password, saas.gen_salt('bf', 12))" "$fixtures" >/dev/null || fail 'missing bcrypt fixture hashes'
grep -F 'count(DISTINCT password COLLATE "C") = 5' "$fixtures" >/dev/null || fail 'missing fixture password uniqueness guard'
grep -F 'saas.provision_tenant(' "$fixtures" >/dev/null || fail 'missing administrative tenant provisioning'
if grep -Eiq 'nexo-local-fixture-only|^(insert into|update|delete from) saas\.(whatsapp|campaign|ai_)' "$fixtures"; then
  fail 'unsafe fixture default or write outside the base fixture model'
fi
printf '%s\n' 'Bootstrap and base fixture contract checks passed'
