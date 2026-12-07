# Instalación y migración offline SaaS

## Instalación de desarrollo

Desde la raíz de la candidata, ejecuta:

```sh
make dev-config
make dev-up-first
make dev-status
```

Abre [http://127.0.0.1:3000/saas](http://127.0.0.1:3000/saas). `make dev-config` crea `.env.saas-dev` con permisos privados y credenciales sintéticas distintas. Guarda el archivo mientras exista el volumen `nexo-comercial-saas-dev_postgres_data`. La interfaz admite `FRONTEND_PUBLIC_PORT` y la API admite `API_PUBLIC_PORT`, ambos mediante el archivo de desarrollo o variables para la invocación.

El primer arranque construye las imágenes, espera a PostgreSQL, aplica Prisma, carga los fixtures y espera a la salud del frontend, API y broker. `make dev-up` comprueba una instalación y usa sus datos actuales. `make dev-db-migrate` ejecuta la cadena de `backend/prisma/saas/migrations`. `make dev-db-seed` ejecuta el catálogo, las identidades de muestra, CRM, los recursos WhatsApp de prueba, una campaña histórica de ejemplo y la admisión de mensajes sintéticos para que el worker materialice las conversaciones y tickets.

Si una red de desarrollo usa CA propia, configura `NEXO_DEV_BUILD_CA` con la ruta del certificado o bundle confiable. Compose lo ofrece a BuildKit solo durante los pasos que acceden a registros de paquetes.

## Preparación del ensayo offline

1. Usa una copia sintética en PostgreSQL 16 llamada `nexo_phase01_legacy_test`. Aplica las 60 migraciones legacy desde `backend/prisma/migrations` exclusivamente sobre esa copia. `pgcrypto` debe pertenecer a `public`.
2. Usa un destino SaaS desechable `nexo_phase01_saas_dev` en el clúster local `nexo-saas-local`. Aplica el historial SaaS y el catálogo. En ese destino `pgcrypto` pertenece a `saas`.
3. Crea `nexo_legacy_reader` para la fuente con `LOGIN`, `CONNECT`, `USAGE` en `public` y `SELECT` en las tablas fuente. Retira los privilegios heredados de escritura, creación y temporales aplicables a esa base. Configura `default_transaction_read_only = on` para el lector.
4. Aprovisiona las empresas, identidades, membresías, líneas e integraciones destino. Crea o revisa las plantillas de referencia con su cuenta WhatsApp asociada. Las filas legacy de plantilla almacenan identificadores, por lo que el cuerpo de la plantilla se obtiene de una fuente validada aparte.
5. Expón ambas conexiones únicamente en loopback durante el ensayo mediante tu túnel local o un PostgreSQL aislado. Para el origen usa `NEXO_OFFLINE_SOURCE_URL=postgresql://nexo_legacy_reader:…@127.0.0.1:PUERTO/nexo_phase01_legacy_test?schema=public`. Para el destino usa `NEXO_OFFLINE_TARGET_URL=postgresql://nexo_migrator:…@127.0.0.1:PUERTO/nexo_phase01_saas_dev?schema=saas`. Conserva las URLs fuera de Git.

## Manifiesto explícito

```json
{
  "source": "ensayo-cliente-ficticio",
  "tenants": { "empresa-a": "10000000-0000-4000-8000-000000000001" },
  "ownership": {
    "users": { "20000000-0000-4000-8000-000000000001": "empresa-a" },
    "citizens": { "20000000-0000-4000-8000-000000000002": "empresa-a" }
  },
  "users": {
    "20000000-0000-4000-8000-000000000001": "10000000-0000-4000-8000-000000000010"
  },
  "lines": {},
  "templates": {}
}
```

En `users`, el valor es el ID de membresía SaaS. En `lines` y `templates`, es el ID de recurso SaaS. Declara propiedad de cada fila raíz en `ownership`. La opción `singleTenant` usa un alias de `tenants` solo cuando está demostrada la propiedad exclusiva de toda la fuente. Las filas dependientes heredan la empresa de su padre y el traslado verifica las demás referencias. `tagActors` y `campaignContacts` permiten vincular un actor o contacto explícito para una referencia legacy ausente.

## Ensayo, escritura y conciliación

```sh
pnpm install --frozen-lockfile
node deploy/saas-dev/transfer-legacy.cjs --dry-run manifiesto.json
node deploy/saas-dev/transfer-legacy.cjs --apply manifiesto.json
node deploy/saas-dev/transfer-legacy.cjs --apply manifiesto.json
```

Verifica el manifiesto y compara `sourceCounts` con los totales por empresa y entidad. En el ensayo, `committed` es falso porque la transacción se revierte. En la segunda corrida de escritura sobre la misma fuente deben aparecer omisiones por identidad y huella coincidentes. Ante un rechazo, el proceso devuelve un código distinto de cero y revierte el lote. Corrige el mapa o la copia de origen y repite desde el ensayo. Los reportes registran identificadores técnicos y códigos para conciliar huérfanos, conflictos de ámbito y cambios en la fuente.

El traslado conserva CRM, vínculos, historial, estados, tickets y campañas archivadas cuando hay una asignación válida. Los contactos de campaña sin referencia requieren un mapa explícito. Las identidades, integraciones y plantillas se vinculan a un destino preparado. Los binarios de adjuntos externos, asignaciones activas sin decisión de conciliación, lecturas, historiales de plantilla, datos de IA y flujos pendientes de portar requieren un procedimiento posterior. Los adjuntos de conversación aceptados conservan metadatos y su vínculo con el mensaje. Las campañas históricas llegan sin jobs, credenciales ni sesiones de despacho.

## Recuperación y vuelta al baseline

`make dev-down` conserva el volumen y el archivo de credenciales. Guarda una copia privada antes de repetir un traslado confirmado hacia otro destino. Recupera en una base sintética nueva, conserva el lote anterior para conciliar y verifica los conteos y referencias antes de aceptar el resultado. El baseline Git inicial está documentado en [reversión](ROLLBACK_PLAN.md) y el arranque legacy explícito usa `make legacy-dev-up`.
