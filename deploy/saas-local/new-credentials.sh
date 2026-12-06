#!/bin/sh
# Pass a new private path. Existing password files are never overwritten.
set -eu
[ "$#" -eq 1 ] || { printf 'Usage: %s NEW_PRIVATE_FILE\n' "$0" >&2; exit 2; }
command -v openssl >/dev/null
umask 077
set -C
(
  for name in ADMIN_PASSWORD MIGRATOR_PASSWORD RUNTIME_PASSWORD WORKER_PASSWORD PLATFORM_PASSWORD \
    JWT_SECRET FIXTURE_PLATFORM_PASSWORD FIXTURE_OWNER_A_PASSWORD FIXTURE_OWNER_B_PASSWORD \
    FIXTURE_SHARED_PASSWORD FIXTURE_RESTRICTED_PASSWORD; do
    value=$(openssl rand -hex 32)
    printf 'NEXO_LOCAL_%s=%s\n' "$name" "$value"
  done
) > "$1"
