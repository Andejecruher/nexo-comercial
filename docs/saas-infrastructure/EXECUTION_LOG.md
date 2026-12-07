# Registro de ejecución de la consolidación SaaS

## Inicio y aislamiento

- Checkout inicial `work@9ac8466847102c6fbd16e789d308404b24020cad`, limpio.
- Base de la candidata `origin/main@ba785aa297eafdd109716d465e833a3a084df2ff`, comprobada con `git ls-remote origin refs/heads/main`. Worktree `/workspace/worktrees/nexo-saas`, rama `feature/saas-consolidated-development`.
- Herramientas observadas. Node 24.22.3, pnpm 11.25.0 en Cloud, Docker 29.9.2 rootless con VFS, Compose 2.40.3, Chromium y PostgreSQL 16.16. `pnpm install --frozen-lockfile` completó la instalación. Los Dockerfiles activan pnpm 10.
- Baseline. 60 migraciones legacy y 21 SaaS. Los SQL históricos permanecen intactos. Se usaron solo muestras y credenciales efímeras del proyecto `nexo-comercial-saas-dev` y de un servicio de prueba aislado.

## Cambios y decisiones

- Etapa 1. Se añadieron `021_whatsapp_campaigns`, `022_offline_transfer` y `023_campaign_media`. PostgreSQL verificó ambas cadenas en bases diferentes. La ubicación de `pgcrypto` se comprobó como `public` en origen y `saas` en destino. El traslado usa lectura transaccional, mapa de pertenencia y conciliación, con destinos de identidad y línea previamente autorizados.
- Etapas 2, 4 y 5. `docker-compose.dev.yml`, `Makefile`, `deploy/saas-dev/` y `frontend/app/page.tsx` seleccionan el SaaS local. El backend simulado atiende la API, plataforma y workers en el mismo proceso. Se conservó el Compose legacy como entrada explícita de regresión.
- Etapa 3. `backend/src/saas/campaigns.ts`, `app.ts` y `frontend/features/saas/campaigns.tsx` integran campañas, plantillas, audiencia, adjuntos y transiciones. El worker usa la cola de despacho existente con verificación de sesión, plan, línea, plantilla y destinatario. Las funciones del port reciben solo los grants de cada rol.
- La prueba de revocación encontró columnas de auditoría requeridas. Se registran actor, membresía e identificador de correlación antes de confirmar una cancelación por revocación. Un ensayo concurrente con dos procesos de simulación mostró que el resultado depende de qué proceso obtenga la reserva antes de revocar. Las pruebas deterministas ejecutan un único worker con despacho controlado por la prueba.
- La revisión de seed identificó que el fixture histórico podía repoblar grants de administración o de plataforma. El seed oficial limita esos grants a inserciones nuevas y deja el fixture histórico disponible para su composición original.
- Docker falló primero por CA de proxy durante `apk add`. El secreto opcional de BuildKit resolvió esa fase. El builder VFS agotó el espacio durante la preparación de capas. Se ejecutaron Prisma y las apps con PostgreSQL 16 real y procesos locales para continuar la validación.

## Continuidad

El [informe](FINAL_IMPLEMENTATION_REPORT.md) contiene el estado de las seis etapas y la matriz individual. La [evidencia](TEST_EVIDENCE.md) registra los resultados finales y las verificaciones pendientes.

## Validación final de infraestructura y dependencias

- Se reprodujeron el agotamiento de disco y un fallo de DNS de Docker Hub. Se verificó la CA mediante BuildKit, se descargó la imagen base en el daemon local, se agrupó la imagen PostgreSQL y el backend SaaS se construyó sin instalar FFmpeg. En la última pasada Docker construyó PostgreSQL y agotó espacio durante `pnpm install` de las imágenes de aplicación.
- `make dev-down` conservó el volumen. Tras iniciar PostgreSQL otra vez permanecieron las nueve filas del traslado. Los targets `dev-up` y `dev-db-seed` rechazan la imagen backend ausente sin consultar un registro de imágenes de aplicación.
- Se volvió a ejecutar la batería SaaS con PostgreSQL real y el emulador oficial de Pub/Sub 0.8.38 verificado por SHA-256. Pasaron las 126 pruebas, incluida recepción aislada. El test HTTP del candidato comprobó también simulación, deduplicación de recibos, adjuntos y revocación.
- `pnpm audit --prod --json` detectó avisos en el lockfile de partida. Las correcciones de Next, Express, Zod, Sharp, PostCSS y dependencias HTTP/WebSocket eliminaron los siete críticos. Los avisos altos restantes se documentan en la revisión y mantienen el candidato en `NO_GO`.

- En el cierre se repitieron las 126 pruebas SaaS con el lockfile final, PostgreSQL 16 y el emulador oficial. Se recrearon ambas bases de regresión desechables para excluir los fixtures residuales. La pasada final de PostgreSQL legacy aprobó 75 pruebas con Pub/Sub y la de frontend aprobó 675 pruebas de Vitest y cuatro estructurales.
- Se retiraron la base y el lector legacy de ensayo del clúster de desarrollo. Su catálogo conserva la base de aplicación SaaS, `postgres` y las plantillas del servidor.
