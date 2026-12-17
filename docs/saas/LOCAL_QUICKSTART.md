# Nexo Comercial — arranque local del SaaS

Este recorrido inicia PostgreSQL 16, aplica migraciones forward-only e instala un dataset
sintético con cuatro empresas. Usá Node.js 24.24.0 (`.nvmrc`) y pnpm mediante Corepack.

## 1. Prepará el checkout

```bash
git clone <URL-del-repositorio>
cd nexo-comercial
corepack pnpm install --frozen-lockfile
cp -n env.saas-local.example .env
cp -n backend/.env.example backend/.env
```

La fuente de configuración del perfil local es `env.saas-local.example`. El archivo
`.env.example` no es legible por la política de permisos de este entorno de agente, así que no se
edita aquí; no mantengas valores contradictorios entre ambos: para el perfil SaaS local usá
`env.saas-local.example`.

En `.env`, configurá `POSTGRES_USER` y una contraseña PostgreSQL exclusivamente local.
Definí `NEXO_SEED_ADMIN_PASSWORD`, `NEXO_SEED_OWNER_PASSWORD` y `NEXO_SEED_MEMBER_PASSWORD`
(mínimo 12 caracteres, máximo 72 bytes). El correo de administración de ejemplo es
`platform@demo.example.test`. Activá `NEXO_SEED_ALLOW_CORE=1` y `NEXO_SEED_ALLOW_DEMO=1`
para la inicialización. No versionés los archivos con contraseñas.

Completá `backend/.env` con claves locales propias para `JWT_SECRET`, `JWT_REFRESH_SECRET`
y `ENCRYPTION_KEY`, `BASE_URL=http://localhost:8000`, `FRONTEND_URL=http://localhost:3000`
y marcadores **no funcionales** para los campos `WHATSAPP_*` requeridos por el runtime
legado. No cargues credenciales de proveedores. Compose define el `DATABASE_URL` dedicado.

## 2. Iniciá PostgreSQL y autorizá el destino

```bash
docker compose -f docker-compose.saas-local.yml up -d --wait postgres
docker compose -f docker-compose.saas-local.yml exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U nexo -d nexo_saas_local \
  -c "COMMENT ON DATABASE nexo_saas_local IS 'nexo:seed:local:v1'"
```

El comando usa el usuario y la base por defecto del perfil; si los cambiaste, ajustá ambos
argumentos y el comentario. Esta marca solo se pone en una base dedicada al desarrollo local.
El PostgreSQL del perfil escucha en `127.0.0.1:5433` desde el host.

## 3. Migrá, sembrá y verificá

```bash
docker compose -f docker-compose.saas-local.yml run --rm migrator
docker compose -f docker-compose.saas-local.yml --profile tools run --rm seeder
docker compose -f docker-compose.saas-local.yml --profile tools run --rm seeder pnpm db:seed:verify
```

El seeder comparte el volumen de imágenes con la API. Para consultar el estado sin exigir
que el dataset esté completo, reemplazá `db:seed:verify` por `db:seed:status`.
La migración efectiva al inicio de Phase 7.2 es `00000000000111_tenant_capability_source`.

## 4. Entrá a la plataforma

```bash
docker compose -f docker-compose.saas-local.yml up -d --build api frontend
```

1. Abrí <http://localhost:3000/login> y accedé con el SUPER_ADMIN configurado para
   consultar empresas, roles, planes, suscripciones y presupuestos.
2. Entrá como `owner.alfa@demo.example.test` con `NEXO_SEED_OWNER_PASSWORD`. Desde `/admin`,
   probá CRM, conversaciones, tickets, campañas, inventario y catálogo.
3. Abrí el [catálogo público de Alfa](http://localhost:3000/catalogo/nexo-demo-alfa).
   `db:seed:status` muestra los slugs efectivos si ya existían fixtures históricos.

Más cuentas y recorridos: [guía demo](DEMO_ENVIRONMENT_GUIDE.md) ·
[matriz de acceso](DEMO_USERS_AND_PERMISSIONS_MATRIX.md).

## Alternativa: servicios en el host

Con PostgreSQL local ya corriendo, prepará y marcá la base dedicada con su propietario.
Usá el asistente `scripts/local/saas-local.sh` con el contenedor de PostgreSQL del perfil
dev del repositorio, o ejecutá los comandos [directos de pnpm](DATABASE_SEEDING_GUIDE.md).

```bash
pnpm saas:doctor   # requisitos, archivos de entorno y variables requeridas (sin imprimir valores)
pnpm saas:setup    # doctor, migrate deploy, seed all, verify e información de URLs/cuentas
pnpm saas:start    # API :8000 y frontend :3000
pnpm saas:status
pnpm saas:stop
```

`pnpm dev:setup` es un alias de `pnpm saas:setup`. Los mismos comandos existen como
`scripts/local/saas-local.sh doctor|setup|start|status|stop|info`. El asistente lee las
contraseñas locales de `.env.saas-dev` (nombres `NEXO_SEED_*` o los históricos
`NEXO_LOCAL_FIXTURE_*`) y nunca las imprime. `setup` es no destructivo: no reescribe
contraseñas ni configuraciones existentes.

El asistente carga las variables de PostgreSQL desde `.env` y permite usar `.env.saas-dev`
para los valores privados del seeder. `mail list` consulta el buzón local. `restart` conserva
el dataset y los archivos; `stop` detiene únicamente los procesos que inició el asistente.

Para Docker, `docker compose -f docker-compose.saas-local.yml stop api frontend` detiene los
servicios de aplicación y conserva PostgreSQL, buzón e imágenes.
