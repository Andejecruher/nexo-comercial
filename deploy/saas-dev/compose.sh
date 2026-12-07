#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")/../.."

file=.env.saas-dev
project=nexo-comercial-saas-dev
volume=${project}_postgres_data
action=${1:?Falta la operación de desarrollo}
shift

fail() { printf '%s\n' "$*" >&2; exit 1; }
docker_local() {
  env -u DOCKER_HOST -u DOCKER_CONTEXT -u DOCKER_TLS -u DOCKER_TLS_VERIFY -u DOCKER_CERT_PATH \
    docker --context default "$@"
}
compose() {
  if [ -n "${NEXO_DEV_BUILD_CA-}" ]; then
    [ -r "$NEXO_DEV_BUILD_CA" ] || fail 'El archivo CA de build debe ser legible.'
    set -- --file deploy/saas-dev/compose.build-ca.yml "$@"
  fi
  env -i PATH="$PATH" HOME="$HOME" DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}" \
    ${FRONTEND_PUBLIC_PORT:+FRONTEND_PUBLIC_PORT="$FRONTEND_PUBLIC_PORT"} \
    ${API_PUBLIC_PORT:+API_PUBLIC_PORT="$API_PUBLIC_PORT"} \
    ${NEXO_DEV_BUILD_CA:+NEXO_DEV_BUILD_CA="$NEXO_DEV_BUILD_CA"} \
    docker --context default compose --project-name "$project" --env-file "$file" \
    --file docker-compose.dev.yml "$@"
}

[ "${NODE_ENV-}" != production ] || fail 'El entorno de desarrollo requiere NODE_ENV distinto de production.'
[ ! -L "$file" ] || fail "Usa un archivo local de credenciales en $file."
if [ "$action" = credentials ]; then
  [ ! -f "$file" ] || exit 0
  [ -z "$(docker_local volume ls -q --filter name="^$volume\$")" ] ||
    fail 'El volumen existente requiere su archivo original de credenciales.'
  sh deploy/saas-local/new-credentials.sh "$file"
  exit
fi

[ -f "$file" ] || fail "Falta $file. Ejecuta make dev-config."
compose config --quiet

# Compose adds these labels at creation. Refuse to adopt a volume from another stack.
require_volume() {
  identity=$(docker_local volume inspect --format '{{index .Labels "com.docker.compose.project"}}/{{index .Labels "com.docker.compose.volume"}}' "$volume" 2>/dev/null) ||
    fail 'Falta el volumen de desarrollo. Ejecuta make dev-up-first.'
  [ "$identity" = "$project/postgres_data" ] || fail 'El volumen no pertenece a este proyecto de desarrollo.'
}
require_image() {
  docker_local image inspect "$project-$1:dev" >/dev/null 2>&1 ||
    fail "Falta la imagen de desarrollo $project-$1:dev. Ejecuta make dev-up-first."
}
start_database() { compose up --no-build -d --wait --wait-timeout 120 postgres; }
schema_status() { compose run --rm --no-deps schema-status; }
start_application() { compose up --no-build -d --wait --wait-timeout 180 api frontend edge; }
seed() { compose run --rm --no-deps seed; }

# First install, migration and seed share a single local writer. PostgreSQL
# also serializes Prisma migration deployment and authorization/quota changes.
case "$action" in
  first|migrate|seed)
    lock=.env.saas-dev.lock
    mkdir "$lock" 2>/dev/null || fail 'Otra operación de instalación, migración o seed está en curso.'
    trap 'rmdir -- "$lock"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    ;;
esac

case "$action" in
  first)
    if [ -n "$(docker_local volume ls -q --filter name="^$volume\$")" ]; then require_volume; fi
    compose --profile tools build postgres migrate frontend
    start_database
    compose run --rm --no-deps migrate
    seed
    start_application
    ;;
  up)
    require_volume
    require_image backend
    require_image frontend
    require_image postgres
    start_database
    schema_status
    start_application
    ;;
  migrate)
    require_volume
    compose --profile tools build migrate
    start_database
    compose run --rm --no-deps migrate
    ;;
  seed)
    require_volume
    require_image backend
    require_image postgres
    start_database
    schema_status
    seed
    ;;
  down) compose down ;;
  logs) compose logs --tail=200 "$@" ;;
  status) compose ps -a ;;
  compose) compose "$@" ;;
  *) fail "Operación SaaS desconocida: $action" ;;
esac
