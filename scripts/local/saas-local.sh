#!/usr/bin/env bash
# Nexo Comercial — local SaaS runtime helper (Phase 7).
#
# Reuses the existing root .env for local-only credentials and never prints
# secret values. All state lives under backend/.tmp/saas-local (git-ignored).
#
# Usage:
#   scripts/local/saas-local.sh doctor
#   scripts/local/saas-local.sh setup
#   scripts/local/saas-local.sh migrate
#   scripts/local/saas-local.sh seed
#   scripts/local/saas-local.sh start
#   scripts/local/saas-local.sh status
#   scripts/local/saas-local.sh stop
#   scripts/local/saas-local.sh info
#   scripts/local/saas-local.sh mail list
#   scripts/local/saas-local.sh logs api
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

STATE_DIR="$ROOT/backend/.tmp/saas-local"
RUN_DIR="$STATE_DIR/run"
LOG_DIR="$STATE_DIR/logs"
mkdir -p "$RUN_DIR" "$LOG_DIR"

# Root .env holds the local Postgres credentials. backend/.env is loaded by the
# backend itself (dotenv) and is never sourced in the shell: exported overrides
# below always win over its values.
if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

SAAS_LOCAL_DB="${SAAS_LOCAL_DB:-nexo_saas_local}"
SAAS_LOCAL_DB_HOST="${SAAS_LOCAL_DB_HOST:-127.0.0.1}"
POSTGRES_PORT="${POSTGRES_PORT:-5432}"
POSTGRES_USER="${POSTGRES_USER:-nexo}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required in .env}"

export DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${SAAS_LOCAL_DB_HOST}:${POSTGRES_PORT}/${SAAS_LOCAL_DB}"
export NODE_ENV="${NODE_ENV:-development}"
export MAIL_PROVIDER=fake
export MAIL_FAKE_OUTBOX_DIR="${MAIL_FAKE_OUTBOX_DIR:-$STATE_DIR/mail}"
# Force the local profile: root .env already defines some production-parity
# flags, so every override uses its own SAAS_LOCAL_* name instead of the
# `${VAR:-default}` form (which would keep the inherited value).
export BILLING_FAKE_PAYMENTS_ENABLED="${SAAS_LOCAL_BILLING_FAKE_PAYMENTS_ENABLED:-true}"
export REALTIME_DURABLE_ENABLED="${SAAS_LOCAL_REALTIME_DURABLE_ENABLED:-false}"
export WORKERS_ENABLED="${SAAS_LOCAL_WORKERS_ENABLED:-false}"
export SOCKETIO_PUBSUB_ADAPTER_ENABLED="${SAAS_LOCAL_SOCKETIO_PUBSUB_ADAPTER_ENABLED:-false}"
export INBOX_POLLING_ENABLED="${SAAS_LOCAL_INBOX_POLLING_ENABLED:-false}"
export OUTBOX_POLLING_ENABLED="${SAAS_LOCAL_OUTBOX_POLLING_ENABLED:-false}"
export TENANT_OUTBOUND_MESSAGING_ENABLED=false
export TENANT_PRIVATE_AI_EXECUTION_ENABLED=false
export TENANT_WORKFLOW_EXECUTION_ENABLED=false
export EXTERNAL_EFFECTS_ENABLED=false
export EXTERNAL_EFFECT_RECONCILIATION_ENABLED=false
export EXTERNAL_OPERATION_APPROVALS_ENABLED=false
export BACKGROUND_EXECUTION_BACKEND=polling
export WS_ENABLED="${SAAS_LOCAL_WS_ENABLED:-true}"
# Local acceptance runs many logins; keep the production default untouched but
# raise the limit for this local profile only.
export AUTH_RATE_LIMIT_MAX="${SAAS_LOCAL_AUTH_RATE_LIMIT_MAX:-200}"
export AUTH_REFRESH_RATE_LIMIT_MAX="${SAAS_LOCAL_AUTH_REFRESH_RATE_LIMIT_MAX:-200}"
unset GOOGLE_APPLICATION_CREDENTIALS 2>/dev/null || true
export CATALOG_IMAGE_STORAGE_DRIVER="local"
export CATALOG_IMAGE_LOCAL_DIR="${CATALOG_IMAGE_LOCAL_DIR:-storage/catalog}"
export TENANT_LOGO_STORAGE_DRIVER="${TENANT_LOGO_STORAGE_DRIVER:-local}"
export PUBLIC_TENANT_REGISTRATION_ENABLED="${PUBLIC_TENANT_REGISTRATION_ENABLED:-true}"

API_PORT="${API_PORT:-8000}"
WEB_PORT="${WEB_PORT:-3000}"
export BASE_URL="http://127.0.0.1:$API_PORT"
export FRONTEND_URL="http://127.0.0.1:$WEB_PORT"
export NEXT_PUBLIC_API_URL="$BASE_URL"
export NEXT_PUBLIC_BASE_URL="$FRONTEND_URL"

load_demo_passwords() {
  if [[ -f "$ROOT/.env.saas-dev" ]]; then
    set -a
    # shellcheck disable=SC1091
    source "$ROOT/.env.saas-dev"
    set +a
  fi
  # Older local files used NEXO_LOCAL_FIXTURE_* names. Read them as a fallback
  # without rewriting the private file or any existing password.
  export NEXO_SEED_OWNER_PASSWORD="${NEXO_SEED_OWNER_PASSWORD:-${NEXO_LOCAL_FIXTURE_OWNER_A_PASSWORD:-}}"
  export NEXO_SEED_MEMBER_PASSWORD="${NEXO_SEED_MEMBER_PASSWORD:-${NEXO_LOCAL_FIXTURE_SHARED_PASSWORD:-}}"
  export NEXO_SEED_ADMIN_PASSWORD="${NEXO_SEED_ADMIN_PASSWORD:-${NEXO_LOCAL_FIXTURE_PLATFORM_PASSWORD:-${NEXO_LOCAL_PLATFORM_PASSWORD:-}}}"
  export NEXO_SEED_ADMIN_EMAIL="${NEXO_SEED_ADMIN_EMAIL:-platform@demo.example.test}"
  export SAAS_OWNER_PASSWORD="${NEXO_SEED_OWNER_PASSWORD:-}"
  export SAAS_READER_PASSWORD="${NEXO_SEED_MEMBER_PASSWORD:-}"
  export SAAS_BETA_OWNER_PASSWORD="$SAAS_OWNER_PASSWORD"
  export SAAS_SUPERADMIN_EMAIL="${NEXO_SEED_ADMIN_EMAIL:-}"
  export SAAS_SUPERADMIN_PASSWORD="${NEXO_SEED_ADMIN_PASSWORD:-}"
}

has_var_in_file() {
  # Only the key name is inspected; values never leave the file.
  local file="$1" name="$2"
  [[ -f "$file" ]] && grep -qE "^[[:space:]]*${name}=" "$file"
}

doctor() {
  local failed=0 expected actual
  expected="$(cat "$ROOT/.nvmrc" 2>/dev/null || true)"
  actual="$(node --version 2>/dev/null | sed 's/^v//' || true)"
  if [[ -n "$expected" && "$actual" == "$expected" ]]; then
    echo "PASS  node $actual"
  else
    echo "WARN  node ${actual:-missing}; repository approves ${expected:-unknown} (.nvmrc)"
  fi
  if command -v corepack >/dev/null 2>&1 && corepack pnpm --version >/dev/null 2>&1; then
    echo "PASS  pnpm $(corepack pnpm --version)"
  else
    echo "FAIL  pnpm via corepack is unavailable"; failed=1
  fi
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    echo "PASS  docker compose"
  else
    echo "FAIL  docker compose is unavailable"; failed=1
  fi
  if docker inspect -f '{{.State.Health.Status}}' nexo-comercial-dev-postgres-1 2>/dev/null | grep -qx healthy; then
    echo "PASS  PostgreSQL container healthy"
  else
    echo "FAIL  PostgreSQL container nexo-comercial-dev-postgres-1 is not healthy"; failed=1
  fi
  for file in .env backend/.env frontend/.env; do
    if [[ -f "$ROOT/$file" ]]; then echo "PASS  $file exists"; else echo "FAIL  $file is missing (see docs/saas/LOCAL_QUICKSTART.md)"; failed=1; fi
  done
  for name in POSTGRES_PASSWORD JWT_SECRET JWT_REFRESH_SECRET; do
    if [[ -n "${!name:-}" ]]; then echo "PASS  $name is set"; else echo "FAIL  $name is missing"; failed=1; fi
  done
  for name in ENCRYPTION_KEY JWT_SECRET JWT_REFRESH_SECRET; do
    if has_var_in_file "$ROOT/backend/.env" "$name"; then echo "PASS  backend/.env defines $name"; else echo "FAIL  backend/.env does not define $name"; failed=1; fi
  done
  load_demo_passwords
  for name in NEXO_SEED_ADMIN_PASSWORD NEXO_SEED_OWNER_PASSWORD NEXO_SEED_MEMBER_PASSWORD; do
    if [[ -n "${!name:-}" ]]; then echo "PASS  $name is available"; else echo "FAIL  $name is missing (define it in .env.saas-dev or the shell)"; failed=1; fi
  done
  if [[ -n "${NEXO_SEED_ADMIN_EMAIL:-}" ]] && [[ "$NEXO_SEED_ADMIN_EMAIL" == *.test ]]; then
    echo "PASS  NEXO_SEED_ADMIN_EMAIL uses a synthetic .test address"
  else
    echo "FAIL  NEXO_SEED_ADMIN_EMAIL must be a synthetic .test address"; failed=1
  fi
  return "$failed"
}

info() {
  load_demo_passwords
  cat <<EOF
Local URLs
  landing      http://127.0.0.1:$WEB_PORT/
  login        http://127.0.0.1:$WEB_PORT/login
  platform     http://127.0.0.1:$WEB_PORT/platform
  workspace    http://127.0.0.1:$WEB_PORT/admin
  storefront   http://127.0.0.1:$WEB_PORT/catalogo/nexo-demo-alfa
  API health   http://127.0.0.1:$API_PORT/ready

Synthetic accounts (passwords come from your local environment and are never printed)
  platform admin   ${SAAS_SUPERADMIN_EMAIL:-platform@demo.example.test}
  owner Alfa       owner.alfa@demo.example.test
  owner Beta       owner.beta@demo.example.test
  reader Alfa      reader.alfa@demo.example.test
  More accounts: docs/saas/DEMO_USERS_AND_PERMISSIONS_MATRIX.md
EOF
}

run_backend() {
  corepack pnpm --dir "$ROOT/backend" "$@"
}

ensure_db() {
  if ! docker exec nexo-comercial-dev-postgres-1 pg_isready -U "$POSTGRES_USER" -d "$SAAS_LOCAL_DB" >/dev/null 2>&1; then
    echo "PostgreSQL container nexo-comercial-dev-postgres-1 is not ready." >&2
    exit 1
  fi
}

pid_of() {
  local file="$RUN_DIR/$1.pid"
  [[ -f "$file" ]] && cat "$file" || true
}

is_running() {
  local pid
  pid="$(pid_of "$1")"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

start_api() {
  if is_running api; then
    echo "api already running (pid $(pid_of api))"
    return
  fi
  echo "starting api on :$API_PORT (log: $LOG_DIR/api.log)"
  (
    cd "$ROOT/backend"
    nohup env PORT="$API_PORT" node_modules/.bin/ts-node-dev --respawn --transpile-only \
      --ignore-watch node_modules --ignore-watch dist --ignore-watch logs src/server.ts \
      >"$LOG_DIR/api.log" 2>&1 &
    echo $! >"$RUN_DIR/api.pid"
  )
}

start_web() {
  if is_running web; then
    echo "web already running (pid $(pid_of web))"
    return
  fi
  echo "starting web on :$WEB_PORT (log: $LOG_DIR/web.log)"
  (
    cd "$ROOT/frontend"
    nohup node_modules/.bin/next dev --hostname 127.0.0.1 --port "$WEB_PORT" \
      >"$LOG_DIR/web.log" 2>&1 &
    echo $! >"$RUN_DIR/web.pid"
  )
}

stop_one() {
  local name="$1"
  local pid
  pid="$(pid_of "$name")"
  if [[ -z "$pid" ]]; then
    echo "$name not running"
    return
  fi
  if kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.25
    done
    kill -0 "$pid" 2>/dev/null && kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "$RUN_DIR/$name.pid"
  echo "$name stopped"
}

case "${1:-status}" in
  migrate)
    if [[ "$NODE_ENV" != development || "$SAAS_LOCAL_DB_HOST" != 127.0.0.1 ||
      ! "$SAAS_LOCAL_DB" =~ ^(nexo_saas_local|nexo_seed_[a-z0-9_]{1,40})$ ]]; then
      echo "Use the dedicated local SaaS database for migrations." >&2
      exit 1
    fi
    ensure_db
    run_backend run migrate:deploy
    ;;
  seed|verify|seed-status)
    load_demo_passwords
    export NEXO_SEED_DATABASE="${NEXO_SEED_DATABASE:-$SAAS_LOCAL_DB}"
    case "$1" in
      seed) run_backend run "db:seed:${2:-all}" ;;
      verify) run_backend run db:seed:verify ;;
      seed-status) run_backend run db:seed:status ;;
    esac
    ;;
  doctor)
    doctor
    ;;
  info)
    info
    ;;
  setup)
    doctor
    "$0" migrate
    "$0" seed
    "$0" verify
    "$0" info
    ;;
  start)
    ensure_db
    start_api
    start_web
    ;;
  stop)
    stop_one web
    stop_one api
    ;;
  restart)
    "$0" stop
    "$0" start
    ;;
  status)
    echo "database: $SAAS_LOCAL_DB @ $SAAS_LOCAL_DB_HOST:$POSTGRES_PORT"
    for name in api web; do
      if is_running "$name"; then
        echo "$name: running (pid $(pid_of "$name"))"
      else
        echo "$name: stopped"
      fi
    done
    curl -fsS "http://127.0.0.1:$API_PORT/ready" >/dev/null 2>&1 && echo "api health: ok" || echo "api health: unavailable"
    curl -fsS "http://127.0.0.1:$WEB_PORT/login" >/dev/null 2>&1 && echo "web health: ok" || echo "web health: unavailable"
    ;;
  logs)
    tail -n "${2:-120}" "$LOG_DIR/${3:-api}.log" 2>/dev/null || true
    ;;
  mail)
    shift
    node "$ROOT/backend/scripts/local/mailbox.mjs" "$@"
    ;;
  smoke)
    load_demo_passwords
    export API_URL="${API_URL:-http://127.0.0.1:$API_PORT/api/v1}"
    node "$ROOT/scripts/local/saas-smoke.mjs"
    ;;
  browser)
    load_demo_passwords
    export WEB_URL="${WEB_URL:-http://127.0.0.1:$WEB_PORT}"
    export BROWSER_BIN="${BROWSER_BIN:-/opt/brave.com/brave/brave}"
    export PLAYWRIGHT_CORE_PATH="${PLAYWRIGHT_CORE_PATH:-/tmp/opencode/e2e/node_modules/playwright-core}"
    node "$ROOT/scripts/local/browser-smoke.mjs"
    ;;
  onboarding)
    load_demo_passwords
    export API_URL="${API_URL:-http://127.0.0.1:$API_PORT/api/v1}"
    node "$ROOT/scripts/local/saas-onboarding.mjs"
    ;;
  *)
    echo "unknown command: $1" >&2
    exit 1
    ;;
esac
