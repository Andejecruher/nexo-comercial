# Nexo Comercial SaaS: pruebas locales con Docker

Abrí **http://127.0.0.1:13000/saas**. Este entorno usa una base nueva y un proveedor WhatsApp simulado. No es un despliegue, no valida Meta real y no inicia la Fase 05.

## Arranque

Requiere Docker local con Compose **2.17 o posterior** y un builder BuildKit capaz de resolver la imagen base frontend etiquetada localmente, Node 20.6+ para el smoke, `openssl`, y los puertos `13000`, `18001` y `18002` libres en loopback. Ejecutá todo desde la raíz del worktree. No uses los archivos `.env` de legacy, QA o producción.

La primera vez, creá un archivo de credenciales exclusivo y privado, fuera del repositorio. Preferí un directorio persistente bajo tu directorio de usuario (`0700`, archivo `0600`) en vez de `/tmp`. **Conservalo mientras uses el volumen:** volver a generar contraseñas no rota las de una base ya inicializada. Si una base de QA ya existía y no encontrás el volumen o el archivo, verificá el contexto Docker y la copia de seguridad antes de arrancar: una base nueva no recupera los datos de esa sesión.

```sh
umask 077
mkdir -p "$HOME/.nexo-saas-local"
export NEXO_LOCAL_CREDENTIALS="$HOME/.nexo-saas-local/development.credentials"
sh deploy/saas-local/new-credentials.sh "$NEXO_LOCAL_CREDENTIALS"
```

En cada sesión, ajustá `NEXO_LOCAL_CREDENTIALS` a la ruta del archivo ya creado. Prepará los bind mounts de solo lectura (también son necesarios en checkouts hechos con `umask 077`):

```sh
chmod a+r deploy/saas-local/bootstrap-postgres.sh deploy/saas-local/seed-*.sql deploy/saas-local/edge.cjs
chmod a+r backend/prisma/saas/roles.sql backend/prisma/saas/seed-catalog.sql

docker build --target dev -f frontend/Dockerfile -t nexo-saas-local-frontend:dev .
c() { env -i PATH="$PATH" HOME="$HOME" docker compose --env-file "$NEXO_LOCAL_CREDENTIALS" -f docker-compose.saas-local.yml "$@"; }
c config --quiet
c build
c up -d --wait --wait-timeout 150
c ps -a
```

La descarga de paquetes e imágenes corresponde solo al build. En operación la red de las aplicaciones y PostgreSQL es interna. Únicamente un relay TCP de destinos fijos publica puertos locales:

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
| `NEXO_LOCAL_PG_VOLUME` (opcional) | Nombre del volumen; default `nexo-saas-local-postgres16` |

Compose arma las URLs `SAAS_RUNTIME_DATABASE_URL`, `SAAS_PLATFORM_DATABASE_URL`, `SAAS_WORKER_DATABASE_URL` y `SAAS_DATABASE_URL` según el servicio. Fija el origen de navegador, el modo `development` y el broker de loopback. Las cookies HTTP solo se usan en este origen local. No cargues ADC, tokens de Meta, claves externas, configuración de agentes, ni credenciales de producción. La firma sintética de webhook es fija y solo sirve para este simulador cerrado.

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

Las dos empresas tienen branding distinto, la etiqueta `Sample` y el contacto ficticio `529611112233` con IDs distintos. El humo crea conversaciones y mensajes de prueba visibles desde la cuenta dueña. La revocación y la desactivación son pruebas de estado: probalas en una base nueva si necesitás repetir el escenario inicial.

```sh
sh deploy/saas-local/run-smoke.sh "$NEXO_LOCAL_CREDENTIALS"
c logs --tail=120 postgres migrate seed api simulation simulation-broker frontend
c restart postgres api simulation frontend
c up -d --wait --wait-timeout 150
c stop                # conserva contenedores y datos
# c down              # elimina solo los contenedores y redes de este Compose, conserva el volumen
```

**Base nueva sin borrar nada:** detené el stack, generá otro archivo privado con `new-credentials.sh` y añadile `NEXO_LOCAL_PG_VOLUME=nexo-saas-local-postgres16-otro` con un nombre de volumen que no exista. Apuntá `NEXO_LOCAL_CREDENTIALS` al nuevo archivo y ejecutá `c up -d --wait --wait-timeout 150`. Guardá el archivo original para volver a su volumen. No uses `down -v`, `prisma migrate reset` ni `docker volume prune`.

Si el bootstrap falla antes de terminar, revisá el log de `postgres`; no vuelvas a usar el volumen parcialmente inicializado. Verificá accesos de lectura de los archivos montados y elegí un volumen nuevo. Si el navegador no abre, usá `127.0.0.1` en vez de `localhost`, verificá los puertos y comprobá `c ps -a` y `c logs edge`. Para volver a empaquetar fuentes del frontend después de editarlas, `c build frontend && c up -d --wait frontend edge`.

## Checklist manual

- [ ] Entrá como `shared`, elegí A, pasá a B y volvé a A. Verificá branding, plan, límites, miembros, contacto y etiqueta. El mismo teléfono no debe mostrar datos de la otra empresa.
- [ ] Probá recarga/refresco y cierre de sesión. Confirmá que `restricted` no administra miembros ni cambia a B. Probá revocación desde una cuenta owner y confirmá que se respeta en un contexto ya abierto.
- [ ] Como owner, verificá integración, WABA, cuota y selección de línea. A debe ofrecer una; B, dos. Confirmá que un usuario sin grant de línea no ve conversaciones de esa línea.
- [ ] Ejecutá el humo y abrí la bandeja como `owner-a`. Verificá mensaje entrante, respuesta simulada e historial. Probá no leídos, tickets, asignación, reapertura y actualización en tiempo real donde estén disponibles.
- [ ] Probá desactivación de una línea ficticia o retiro de un grant. Confirmá que dejan de estar disponibles las operaciones que dependían de ese acceso. No cargues credenciales, números ni callbacks reales.
- [ ] Reiniciá servicios, volvé a autenticarte y comprobá que conservás la conversación y sus estados. Anotá por separado qué no ofrece el perfil o no se verificó.
