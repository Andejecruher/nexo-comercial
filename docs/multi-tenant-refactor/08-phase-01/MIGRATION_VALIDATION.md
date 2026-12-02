# Validación de migraciones: línea base existente

Las **60 migraciones activas** se aplicaron sobre dos bases vacías y desechables en PostgreSQL 16.16: una mediante `psql` y otra mediante Prisma 5.22. La segunda verificación también generó el cliente Prisma. No se generó ni aplicó una línea base SaaS.

| Verificación | Resultado |
|---|---|
| Destino | Contenedores locales, sin red externa, puertos publicados, volúmenes existentes ni credenciales del checkout. Se verificaron identidad del clúster, base, rol, versión, interfaz y ausencia de tablas antes de migrar. |
| Inventario efectivo | 58 tablas en `public`, correspondientes a los 58 modelos del esquema; 58 PK, 68 FK, 4 CHECK y una restricción UNIQUE de catálogo (sin contar índices únicos). |
| Objetos SQL adicionales | Extensiones `pg_trgm`, `pgcrypto`, `plpgsql` y `unaccent`; 4 índices parciales; 1 trigger no interno; 72 rutinas en `public`, incluidas las aportadas por extensiones. |
| Comparación Prisma | `migrate diff --exit-code` devolvió 2: las 48 sugerencias conocidas para eliminar defaults (42 UUID y 6 `updated_at`). No aparecieron otras operaciones en ese diff ni se aplicó ninguna sugerencia. |
| Comportamiento | Las pruebas de invariantes PostgreSQL comprobaron el trigger de alcance por línea y la unicidad parcial de conversaciones y tickets activos. No prueban aislamiento empresarial. |

El [historial de migraciones](../../../backend/prisma/docs/MIGRATION_HISTORY.md) describe la consolidación. La [validación histórica](../../database-refactor/DATABASE_VALIDATION.md) registra los mismos 48 defaults. El diff de Prisma no sustituye al catálogo para funciones, triggers e índices parciales: los tres deben preservarse y compararse cuando se genere la nueva línea base.

## Reproducir sin acceder a una base existente

Desde la raíz del repositorio, usar Docker **local** con las imágenes de desarrollo ya construidas (`nexo-comercial-dev-api:latest`, `nexo-comercial-dev-frontend:latest`) y `postgres:16-alpine`. La preparación siguiente usa el commit verificado, no el árbol de trabajo ni sus archivos `.env`.

```bash
set -euo pipefail
docker_local() { docker --host unix:///var/run/docker.sock "$@"; }
scratch=$(mktemp -d)
db="nexo-phase01-baseline-$$"
trap 'docker_local stop "$db" >/dev/null 2>&1 || true; rm -r -- "$scratch"' EXIT
git archive 9ac8466847102c6fbd16e789d308404b24020cad | tar -x -C "$scratch"
for app in backend frontend; do
  ln -s "/workspace/$app/node_modules" "$scratch/$app/node_modules"
done
ln -s /workspace/node_modules "$scratch/node_modules"

docker_local run --rm -d --pull=never --network=none \
  --tmpfs /var/lib/postgresql/data --name "$db" \
  -e POSTGRES_USER=nexo_baseline -e POSTGRES_PASSWORD=local_disposable_only \
  -e POSTGRES_DB=nexo_phase01_baseline postgres:16-alpine \
  -c "cluster_name=$db" -c 'listen_addresses=127.0.0.1'
test "$(docker_local inspect -f '{{.HostConfig.NetworkMode}}' "$db")" = none
test -z "$(docker_local port "$db")"

url=postgresql://nexo_baseline:local_disposable_only@127.0.0.1:5432/nexo_phase01_baseline
identity=''
for i in {1..30}; do
  if identity=$(docker_local exec "$db" psql "$url" -XAt -v ON_ERROR_STOP=1 -c "
    SELECT current_setting('cluster_name'), current_database(), current_user,
           current_setting('server_version_num')::integer / 10000, inet_server_addr(),
           NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public')
  " 2>/dev/null); then break; fi
  sleep 1
done
test "$identity" = "$db|nexo_phase01_baseline|nexo_baseline|16|127.0.0.1|t"

docker_local run --rm --pull=never --network "container:$db" \
  --mount "type=bind,src=$scratch,dst=/baseline,readonly" -w /baseline/backend \
  --entrypoint /usr/bin/env nexo-comercial-dev-api:latest \
  -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp DATABASE_URL="$url" \
  NODE_OPTIONS=--experimental-vm-modules /bin/sh -ec '
  ./node_modules/.bin/prisma validate --schema prisma/schema.prisma
  ./node_modules/.bin/prisma generate --schema prisma/schema.prisma
  ./node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma
  diff_status=0
  ./node_modules/.bin/prisma migrate diff --from-url "$DATABASE_URL" \
    --to-schema-datamodel prisma/schema.prisma --exit-code || diff_status=$?
  printf "PRISMA_DIFF_EXIT=%s\n" "$diff_status"
  test "$diff_status" -eq 2
  ./node_modules/.bin/jest --config jest.postgres.config.js --runInBand
'
```

Revisar **el contenido** del diff, no solo su código de salida. Para repetir la comprobación con `psql`, crear otro contenedor vacío y pasar cada archivo de [migraciones activas](../../../backend/prisma/migrations) por stdin a `psql -X -v ON_ERROR_STOP=1`, en orden de nombre. No usar `migrate reset` ni `db push`.

La instalación SaaS nueva sigue la [estrategia aprobada](../01-database/MIGRATION_STRATEGY.md); no se alimenta del historial legacy ni aplica el diff de los 48 defaults históricos.

## Instalación SaaS separada

Usar otro PostgreSQL 16 desechable, con red deshabilitada y sin puertos publicados. Antes de aplicar SQL, comprobar versión, nombre de clúster, nombre de base, rol actual y ausencia de tablas de aplicación como en la receta anterior. Los fixtures solo admiten `nexo_phase01_saas_test` o `nexo_phase01_saas_dev`; no usar una base existente.

1. Como administrador de arranque de la base verificada, aplicar [roles.sql](../../../backend/prisma/saas/roles.sql). Configurar logins sintéticos separados para migración, runtime y plataforma. Mantener fuera del proceso HTTP los privilegios y la URL del migrador.
2. En el runner conectado **solo** al espacio de red de esa base, definir `SAAS_DATABASE_URL` para el migrador, con `?schema=saas`. Desde el directorio backend:

   ```bash
   pnpm exec prisma validate --schema prisma/saas/schema.prisma
   pnpm exec prisma generate --schema prisma/saas/schema.prisma
   pnpm exec prisma migrate deploy --schema prisma/saas/schema.prisma
   pnpm exec prisma migrate diff --from-url "$SAAS_DATABASE_URL" \
     --to-schema-datamodel prisma/saas/schema.prisma --exit-code
   ```

3. Aplicar `seed-catalog.sql` como migrador y ejecutar `tests/core.sql` antes de `seed-dev.sql`. Ejecutar `tests/runtime.sql`, `tests/branding.sql` y `tests/vertical.sql` con el login runtime, usando `psql -X -v ON_ERROR_STOP=1 -f` y los archivos de [la carpeta SaaS](../../../backend/prisma/saas).
4. Ejecutar `npm run test:saas` con `SAAS_RUNTIME_DATABASE_URL`, `SAAS_PLATFORM_DATABASE_URL` y `SAAS_TEST_MIGRATOR_DATABASE_URL` de la base sintética; el test verifica nombre de base, servidor de loopback y rol. El DSN de verificación de migrador nunca se pasa al proceso real.

En la verificación inicial del esquema SaaS, Prisma 5.22 validó, generó y aplicó las cuatro migraciones, y el diff devolvió 0 sin diferencias representables. RLS, políticas, funciones y triggers se verifican por SQL y pruebas, no por ausencia de diff. El [inventario](DATABASE_CHANGES.md) y los [resultados](TEST_RESULTS.md) registran las diferencias y el estado del cierre.

La misma receta valida ahora una quinta migración, [`00000000000004_invitation_and_session_security`](../../../backend/prisma/saas/migrations/00000000000004_invitation_and_session_security/migration.sql). Se aplica después de las cuatro originales, no sustituye sus bytes ni toca el histórico legacy. El dato nuevo `verified_email` queda ausente para las identidades existentes. El runtime no recibe permisos para establecerlo.
