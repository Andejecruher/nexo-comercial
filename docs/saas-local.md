# Nexo Comercial SaaS: pruebas locales con Docker

El flujo vigente del candidato de desarrollo es `make dev-up-first` con [http://127.0.0.1:3000](http://127.0.0.1:3000). Las instrucciones de esta página corresponden al perfil histórico de QA persistente. [Runbook de desarrollo SaaS](saas-infrastructure/MIGRATION_RUNBOOK.md)

Abrí **http://127.0.0.1:13000/saas**. Este entorno usa una base nueva en un volumen propio e identificable y un proveedor WhatsApp simulado. No es un despliegue, no valida Meta real y no inicia la Fase 05. No se creó todavía la etiqueta `saas-local-integration-validated` y no se realizó push.

Proyecto Compose explícito: `nexo-saas-qa-persistente` (pasado con `-p`). Volumen PostgreSQL: `nexo-saas-qa-persistente-postgres16`. El nombre interno de la base sigue siendo `nexo_phase01_saas_dev`; es una base nueva porque nace de un volumen vacío, no porque se renombre la base.

## Arranque

Requiere Docker local con Compose **2.17 o posterior** y un builder BuildKit capaz de resolver la imagen base frontend etiquetada localmente, Node 20.6+ para el smoke, `openssl`, y los puertos `13000`, `18001` y `18002` libres en loopback. Ejecutá todo desde la raíz del worktree. No uses los archivos `.env` de legacy, QA o producción.

La primera vez, creá un archivo privado fuera de Git (`0700` para el directorio, `0600` para el archivo). **Conservalo mientras uses el volumen:** regenerarlo no rota las contraseñas de una base ya inicializada. Los datos originales de QA no pudieron recuperarse ni verificarse; esta base nueva no es una restauración.

```sh
umask 077
mkdir -p -m 700 "$HOME/.config/nexo-comercial/saas-local"
export NEXO_LOCAL_CREDENTIALS="$HOME/.config/nexo-comercial/saas-local/credentials.env"
# Solo para el primer arranque: verificá antes que el volumen elegido no exista.
sh deploy/saas-local/new-credentials.sh "$NEXO_LOCAL_CREDENTIALS" &&
  printf 'NEXO_LOCAL_PG_VOLUME=nexo-saas-qa-persistente-postgres16\n' >> "$NEXO_LOCAL_CREDENTIALS"
```

Si ya lo aprovisionaste, solo exportá la ruta. Para consultar las contraseñas en tu equipo, abrí `less "$NEXO_LOCAL_CREDENTIALS"` en una terminal privada; no pegues su contenido en un informe. No ejecutes `docker compose config` sin `--quiet`, porque expande valores privados.

Prepará los bind mounts de solo lectura (también son necesarios en checkouts hechos con `umask 077`):

```sh
chmod a+r deploy/saas-local/bootstrap-postgres.sh deploy/saas-local/seed-*.sql deploy/saas-local/edge.cjs
chmod a+r backend/prisma/saas/roles.sql backend/prisma/saas/seed-catalog.sql

docker build --target dev -f frontend/Dockerfile -t nexo-saas-local-frontend:dev .
c() { env -i PATH="$PATH" HOME="$HOME" docker compose -p nexo-saas-qa-persistente --env-file "$NEXO_LOCAL_CREDENTIALS" -f docker-compose.saas-local.yml "$@"; }
c config --quiet
c build
c up -d --wait --wait-timeout 150
c ps -a
```

El `-p nexo-saas-qa-persistente` fija el nombre de proyecto con el que se etiquetan contenedores, redes y el volumen, por encima del `name:` del archivo Compose. La descarga de paquetes e imágenes corresponde solo al build. En operación la red de las aplicaciones y PostgreSQL es interna. Únicamente un relay TCP de destinos fijos publica puertos locales:

| URL | Uso |
|---|---|
| `http://127.0.0.1:13000/saas` | Interfaz SaaS, configurada para la simulación |
| `http://127.0.0.1:18002/api/saas/health` | API y Socket.IO de simulación |
| `http://127.0.0.1:18001/api/saas/health` | API SaaS base; conserva las rutas de plataforma, sin workers WhatsApp |

PostgreSQL 16 y Pub/Sub no tienen puertos publicados. El emulador escucha en `127.0.0.1:8680` dentro del espacio de red que comparte con el simulador. Pub/Sub avisa; PostgreSQL conserva el trabajo y el polling lo recupera si se pierde un aviso. El almacenamiento de adjuntos simulados es PostgreSQL, no una cuenta cloud; este stack no suministra bytes de multimedia al proveedor de pruebas.

## Variables y perfiles

| Variable privada generada | Uso |
|---|---|
| `NEXO_LOCAL_ADMIN_PASSWORD` | Inicialización y altas ficticias en la base |
| `NEXO_LOCAL_{MIGRATOR,RUNTIME,WORKER,PLATFORM}_PASSWORD` | Cuatro logins separados, sin contraseña compartida |
| `NEXO_LOCAL_JWT_SECRET` | Firma local de sesión, compartida por las dos API locales |
| `NEXO_LOCAL_FIXTURE_{PLATFORM,OWNER_A,OWNER_B,SHARED,RESTRICTED}_PASSWORD` | Contraseña distinta para cada cuenta `.test` |
| `NEXO_LOCAL_PG_VOLUME` | Nombre del volumen; este runbook lo fija en `nexo-saas-qa-persistente-postgres16` |

Compose exige un nombre de volumen explícito; no reutilices `nexo-saas-local-postgres16`, que identifica al QA perdido. El nombre interno del clúster PostgreSQL sigue siendo `nexo-saas-local`, condición que comprueban los seeders.

Compose arma las URLs `SAAS_RUNTIME_DATABASE_URL`, `SAAS_PLATFORM_DATABASE_URL`, `SAAS_WORKER_DATABASE_URL` y `SAAS_DATABASE_URL` según el servicio. La base interna se llama `nexo_phase01_saas_dev` en todas ellas. Fija el origen de navegador, el modo `development` y el broker de loopback. Las cookies HTTP solo se usan en este origen local. No cargues ADC, tokens de Meta, claves externas, configuración de agentes, ni credenciales de producción. La firma sintética de webhook es fija y solo sirve para este simulador cerrado.

El **simulador** usa `nexo_worker` y un proveedor sin I/O. Al iniciar, carga únicamente las líneas activas del directorio: admite cualquier subconjunto, incluso vacío. Las líneas ausentes no se pueden resolver ni usar para enrutar eventos. El gateway **receive-only no se ejecuta**: `nexo_receive` permanece `NOLOGIN`, no se configuran callbacks ni medios reales. No actives ambos perfiles sobre esta base o cola. El registro público, las campañas y los agentes SaaS siguen bloqueados.

## Datos y operaciones

`postgres` ejecuta la preparación de roles al crear un volumen vacío. `migrate` valida el schema, aplica las 21 migraciones SaaS mediante Prisma y verifica su estado. `seed` carga el catálogo, crea identidades y membresías ficticias, carga CRM y habilita gates **solo** de los activos simulados creados por primera vez. Reejecutar no restaura contraseñas, líneas desactivadas, grants revocados ni gates deshabilitados. No se aplican las 60 migraciones legacy ni se carga historial previo.

| Usuario | Rol y alcance |
|---|---|
| `owner-a@example.test` | Owner de Company A (Starter, una línea por cuota) |
| `owner-b@example.test` | Owner de Company B (Pro, dos líneas) |
| `shared@example.test` | Admin de ambas, con acceso explícito a la primera línea de cada empresa |
| `restricted@example.test` | Member en A, sin grants de línea |
| `platform@example.test` | Plataforma, operaciones administrativas en la API base |

Las dos empresas tienen branding distinto, la etiqueta `Sample` y el contacto ficticio `529611112233` con IDs distintos. Ese contacto etiquetado es el **dato ficticio identificable**; el humo además crea conversaciones y mensajes de prueba con un marcador fresco por ejecución, visibles desde la cuenta dueña. La revocación y la desactivación son pruebas de estado: probalas en una base nueva si necesitás repetir el escenario inicial.

Comprobá que el dato ficticio sigue presente después de cada operación (reinicio, respaldo, restauración de prueba):

```sh
c exec -T postgres sh -ec '
  PGPASSWORD=$NEXO_LOCAL_MIGRATOR_PASSWORD psql -X -Atq -v ON_ERROR_STOP=1 -h 127.0.0.1 \
    -U nexo_migrator -d nexo_phase01_saas_dev \
    -c "SELECT count(*) FROM saas.citizens WHERE phone = '\''529611112233'\''"
'
```

El conteo inicial es `2`. Para demostrar persistencia y no solo que el seed volvió a ejecutarse, usá el `Simulation fixture marker` único del humo y corroborá que el mismo mensaje sigue en la conversación luego de detener, levantar y recrear contenedores. Ejecutá el humo con entorno limpio:

```sh
env -i PATH="$PATH" HOME="$HOME" sh deploy/saas-local/run-smoke.sh "$NEXO_LOCAL_CREDENTIALS"
```

`run-smoke.sh` usa el `name:` fijo de Compose, que coincide con `-p`. La URL del humo es fija en loopback; no lo ejecutes contra otro entorno.

```sh
c ps -a
c stop
c up --no-build -d --wait --wait-timeout 150
# Comprobá el marcador antes y después de recrear.
c up --no-build --force-recreate -d --wait --wait-timeout 150
```

## Respaldo y restauración de prueba

Guardá el respaldo fuera del repositorio, en un directorio privado, y nunca sobrescribas un respaldo existente. Toda DDL administrativa se ejecuta con `c exec`, es decir dentro del proyecto `-p nexo-saas-qa-persistente`; nunca en otro clúster ni con `docker exec` a otro contenedor.

```sh
BACKUP_DIR="$HOME/.config/nexo-comercial/saas-local/backups"
BACKUP="$BACKUP_DIR/nexo-saas-qa-persistente-$(date -u +%Y%m%dT%H%M%SZ).dump"
(
  set -eu
  umask 077
  mkdir -p -m 700 "$BACKUP_DIR"
  test ! -L "$BACKUP_DIR"
  test "$(stat -c '%a:%u' "$BACKUP_DIR")" = "700:$(id -u)"
  partial=$(mktemp "$BACKUP_DIR/.partial.XXXXXX")
  trap 'rm -f -- "$partial"' EXIT
  c exec -T postgres sh -ec '
    PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -h 127.0.0.1 -U nexo_local_admin \
      -d nexo_phase01_saas_dev -Fc
  ' > "$partial"
  test -s "$partial"
  ln -T -- "$partial" "$BACKUP"  # publicación atómica; falla si el destino ya existe
)
```

`pg_dump -Fc` genera un volcado lógico en formato custom. No usa `--no-owner` ni `--no-acl`: conserva propietarios y ACL tal como están registrados. Los roles (`nexo_migrator`, `nexo_runtime`, `nexo_worker`, `nexo_platform`, `nexo_receive`) viven en el clúster, no en una base: se reutilizan porque la restauración de prueba se hace en el **mismo clúster**.

Restaurá solo desde un respaldo correcto y en una base nueva del mismo clúster. `nexo_saas_qa_restore` es la validación ya ejecutada: no la reutilices como destino. Generá un nombre distinto por ejecución. Nunca limpies ni borres la original; no uses `--clean`, `DROP DATABASE`, `down -v` ni `docker volume prune`.

```sh
RESTORE_DB="nexo_saas_qa_restore_$(date -u +%Y%m%d%H%M%S)"
(
  set -eu
  test -s "$BACKUP"
  c exec -T postgres sh -ec '
    PGPASSWORD="$POSTGRES_PASSWORD" psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 \
      -U nexo_local_admin -d postgres --set=restore_db="$1"
  ' sh "$RESTORE_DB" <<'SQL'
SELECT format('CREATE DATABASE %I', :'restore_db') \gexec
SELECT format('REVOKE CONNECT, CREATE, TEMP ON DATABASE %I FROM PUBLIC', :'restore_db') \gexec
SQL
  c exec -T postgres sh -ec '
    PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -h 127.0.0.1 -U nexo_local_admin \
      -d "$1" -Fc --exit-on-error
  ' sh "$RESTORE_DB" < "$BACKUP"
)
```

`pg_restore --exit-on-error` se detiene ante el primer error y no usa `--clean` ni `--no-owner`/`--no-acl`. Los propietarios y ACL de objetos (esquema `saas`, tablas, funciones, políticas RLS) se reaplican desde el volcado. Los permisos a nivel de base no se copian al restaurar sin `--create`. La restaurada queda deliberadamente reservada al administrador: la API y los roles de aplicación siguen usando solo la original. Verificá que la original quedó intacta y que la restaurada es distinta y correcta:

```sh
# Original: debe seguir devolviendo el dato ficticio.
c exec -T postgres sh -ec '
  PGPASSWORD=$NEXO_LOCAL_MIGRATOR_PASSWORD psql -X -Atq -v ON_ERROR_STOP=1 -h 127.0.0.1 \
    -U nexo_migrator -d nexo_phase01_saas_dev \
    -c "SELECT count(*) FROM saas.citizens WHERE phone = '\''529611112233'\''"
'
# Restaurada: mismo resultado, en una base separada.
c exec -T postgres sh -ec '
  PGPASSWORD="$POSTGRES_PASSWORD" psql -X -Atq -v ON_ERROR_STOP=1 -h 127.0.0.1 \
    -U nexo_local_admin -d "$1" \
    -c "SELECT count(*) FROM saas.citizens WHERE phone = '\''529611112233'\''"
' sh "$RESTORE_DB"
# Propietario del esquema saas en la restaurada (debe ser nexo_migrator).
c exec -T postgres sh -ec '
  PGPASSWORD="$POSTGRES_PASSWORD" psql -X -Atq -v ON_ERROR_STOP=1 -h 127.0.0.1 \
    -U nexo_local_admin -d "$1" \
    -c "SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = '\''saas'\''"
' sh "$RESTORE_DB"
```

## Límites

Este entorno es solo desarrollo local. No crees la etiqueta `saas-local-integration-validated`, no muevas etiquetas existentes y no hagas push. No accedas a producción, no conectes con Meta real, no registres callbacks ni medios reales, no actives campañas SaaS ni agentes IA SaaS, y no inicies la Fase 05. No modifiques migraciones ya validadas, no elimines datos ni volúmenes existentes, y no sobrescribas cambios locales ambiguos. En JavaScript y TypeScript usá `undefined` para los valores no definidos.

## Base nueva sin borrar nada

**Base nueva sin borrar nada:** detené el stack, generá otro archivo privado con `new-credentials.sh` y añadile `NEXO_LOCAL_PG_VOLUME=nexo-saas-qa-persistente-postgres16-otro` (cualquier nombre que no exista y que no sea el del volumen perdido). Apuntá `NEXO_LOCAL_CREDENTIALS` al nuevo archivo y ejecutá `c up -d --wait --wait-timeout 150`. Guardá el archivo original para volver a su volumen. No uses `down -v`, `prisma migrate reset` ni `docker volume prune`.

Si el bootstrap falla antes de terminar, revisá el log de `postgres`; no vuelvas a usar el volumen parcialmente inicializado. Verificá accesos de lectura de los archivos montados y elegí un volumen nuevo. Si el navegador no abre, usá `127.0.0.1` en vez de `localhost`, verificá los puertos y comprobá `c ps -a` y `c logs edge`. Para volver a empaquetar fuentes del frontend después de editarlas, `c build frontend && c up -d --wait frontend edge`.

## Checklist manual

No registres como aprobada ninguna prueba manual que el usuario todavía no haya ejecutado.

Entorno y provisionamiento:

- [ ] `c config --quiet` no falla y `c ps -a` muestra el proyecto `nexo-saas-qa-persistente` y el volumen `nexo-saas-qa-persistente-postgres16`. La base interna es `nexo_phase01_saas_dev`.
- [ ] El archivo de credenciales es `$HOME/.config/nexo-comercial/saas-local/credentials.env` con `0600` y su directorio `0700`. No aparece ningún secreto en logs, informes ni salidas.
- [ ] Se aplicaron las 21 migraciones SaaS (`c logs migrate`) y no se aplicaron las 60 legacy. `migrate status` termina limpio.
- [ ] Los roles `nexo_migrator`, `nexo_runtime`, `nexo_worker` y `nexo_platform` no son superusuarios, no tienen `BYPASSRLS` y no heredan de grupos privilegiados; `nexo_receive` sigue `NOLOGIN`. RLS y aislamiento por tenant se cumplen.

Flujo funcional:

- [ ] Entrá como `shared`, elegí A, pasá a B y volvé a A. Verificá branding, plan, límites, miembros, contacto y etiqueta. El mismo teléfono no debe mostrar datos de la otra empresa.
- [ ] Probá recarga/refresco y cierre de sesión. Confirmá que `restricted` no administra miembros ni cambia a B. Probá revocación desde una cuenta owner y confirmá que se respeta en un contexto ya abierto.
- [ ] Como owner, verificá integración, WABA, cuota y selección de línea. A debe ofrecer una; B, dos. Confirmá que un usuario sin grant de línea no ve conversaciones de esa línea.
- [ ] Ejecutá el humo y abrí la bandeja como `owner-a`. Verificá mensaje entrante, respuesta simulada e historial. Probá no leídos, tickets, asignación, reapertura y actualización en tiempo real donde estén disponibles.
- [ ] Probá desactivación de una línea ficticia o retiro de un grant. Confirmá que dejan de estar disponibles las operaciones que dependían de ese acceso. No cargues credenciales, números ni callbacks reales.
- [ ] Reiniciá servicios, volvé a autenticarte y comprobá que conservás la conversación y sus estados. Anotá por separado qué no ofrece el perfil o no se verificó.

Persistencia y restauración de prueba:

- [ ] El dato ficticio identificable (`529611112233` con etiqueta `Sample`) sigue presente después del reinicio, del respaldo y de la restauración de prueba.
- [ ] Ejecutá el `pg_dump -Fc` documentado y guardá el respaldo privado (`0600`) sin sobrescribir uno anterior.
- [ ] Si repetís la restauración, usá `pg_restore --exit-on-error` en una base nueva `nexo_saas_qa_restore_<fecha>`, en el mismo clúster, sin `--clean` ni `DROP`. Comprobá que la original queda intacta y la restaurada conserva el dato ficticio y los propietarios y ACL de objetos.
- [ ] No se ejecutó `down -v`, `prisma migrate reset` ni `docker volume prune`, y no se creó la etiqueta `saas-local-integration-validated`.
