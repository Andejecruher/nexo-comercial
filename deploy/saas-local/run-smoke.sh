#!/bin/sh
# The argument must be the trusted private file produced by new-credentials.sh.
set -eu
[ "$#" -eq 1 ] || { printf 'Usage: %s LOCAL_CREDENTIALS_FILE\n' "$0" >&2; exit 2; }
case "$1" in /*) credentials=$1 ;; *) credentials=$PWD/$1 ;; esac
SMOKE_LINE=$(env -i PATH="$PATH" HOME="$HOME" docker compose --env-file "$credentials" -f docker-compose.saas-local.yml exec -T postgres sh -ec '
  PGPASSWORD=$NEXO_LOCAL_RUNTIME_PASSWORD exec psql -XAtq -v ON_ERROR_STOP=1 -h 127.0.0.1 \
    -U nexo_runtime -d nexo_phase01_saas_dev \
    -c "SELECT line_id FROM saas.local_simulation_directory() WHERE phone_number_id = '\''99000103'\''"
')
env -i PATH="$PATH" SMOKE_LINE="$SMOKE_LINE" node --env-file="$credentials" -e '
  const e = process.env;
  const fixture = (email, role) => ({ email: email + "@example.test", password: e[`NEXO_LOCAL_FIXTURE_${role}_PASSWORD`] });
  process.stdout.write(JSON.stringify({
    mode: "simulation", tenantA: "company-a", tenantB: "company-b", contactPhone: "529611112233",
    owner: fixture("owner-a", "OWNER_A"), shared: fixture("shared", "SHARED"),
    restricted: fixture("restricted", "RESTRICTED"),
    simulation: { lineId: e.SMOKE_LINE, callbackId: "local-sim-company-a", wabaId: "99000102",
      phoneNumberId: "99000103", signingSecret: "nexo-local-fixture-only-company-a", senderPhone: "529611112233" },
  }));
' | node deploy/saas-local/smoke.cjs
