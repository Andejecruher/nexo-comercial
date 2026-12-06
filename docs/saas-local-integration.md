# Integración SaaS local — registro de validación

**Alcance:** integración Git local y nuevo QA con datos ficticios. Los datos originales de QA no pudieron recuperarse ni verificarse. La aprobación manual histórica no se transfiere al entorno nuevo. Consultá el [informe anterior](saas-local-qa.md) y el [runbook de QA](saas-local.md).

## Reconciliación Git

- Base local: `96505dd5ad9a29aab581e09dc9e7d22092035915`; checkpoint receive-only: `34cf91ec10c0325e421beeee143d37ccaedf446c`.
- Remoto observado por HTTPS (sin escribir refs remotas): `9cc3557f1e9344d659ee6f687e20fe1a9db1211e`. SSH no autenticó. El commit squash de GitHub acredita a Antonio Cruz Hernández como autor y a Cursor como coautor. Su padre y ancestro común original es `9ac8466847102c6fbd16e789d308404b24020cad`; el árbol completo es idéntico a `9f34d41` (`b898135616450e6d0116b58b4b577d2b36a83252`).
- La corrección `f5793e4547d85d3c518cbbd1b5c42625d4eed54c` inicializa el simulador con cualquier subconjunto de fixtures activos; no permite resolver líneas ausentes. Node: RED reprodujo los rechazos; GREEN 11/11. Verificación independiente focalizada PASS; cierre nativo focalizado `review-5543f92b94bd103a`. Ninguno es aprobación del candidato completo.
- Merge `f8a80036f573638cc1070640fc0fd700a947798b` en `integration/saas-qa-persistente`, con las dos puntas como ancestros. Se tomaron las versiones remotas de `.gitignore`, `PHASE_04_REPORT.md` y `PILOT_CHECKPOINT_REPORT.md`, que no tenían cambios locales desde el checkpoint. `ROADMAP.md` combina la nota histórica NO-GO remota y el enlace local al QA simulado. Las versiones legítimas de Caddy/URLs públicas, plantillas de entorno, registros y ajuste de formato del seeder legacy se conservan sin usarlas para arrancar QA.
- El manifiesto de exclusiones original no quedó disponible. La comparación entre el checkpoint y el árbol remoto reconstruye doce rutas que coinciden byte a byte en el candidato: `.atl/.skill-registry.cache.json`, `.atl/skill-registry.md`, `.env.example`, `.gitignore`, `backend/.env.example`, `backend/prisma/seed/dev/ai-module.seed.ts`, `docker-compose.prod.yml`, `docker-compose.qa.yml`, `docs/multi-tenant-refactor/07-implementation/PENDING_DECISIONS.md`, `docs/multi-tenant-refactor/11-phase-04/PHASE_04_REPORT.md`, `docs/multi-tenant-refactor/11-phase-04/pilot/PILOT_CHECKPOINT_REPORT.md` y `odd/tasks/nexo-whatsapp-phase-04-4-a.md`. `ROADMAP.md` es el resultado de conservar ambas adiciones, no una coincidencia byte a byte. Las otras dos rutas preservadas en el árbol principal son `frontend/next-env.d.ts` y `frontend/tsconfig.tsbuildinfo`: sus archivos mantienen los SHA-256 iniciales y no se agregaron al candidato. El índice de `next-env.d.ts` cambió de preparado a no preparado durante la sesión, sin cambio en sus bytes de trabajo; no se reescribió el índice para intentar restaurar un estado ambiguo. No se ejecutó ni agregó `docker_nuke.sh`.
- **Bloqueo de integración**: la revisión nativa del merge `review-a33f5234c54e128d` quedó en `correction_required` por `R3-qa-public-urls`. El QA heredado puede incorporar al frontend las URLs de ejemplo de producción al copiar la plantilla. `docker compose config --no-env-resolution` con valores sintéticos reprodujo el fallo; las URLs explícitas se conservaron en QA y producción. No se ejecutó ninguno de esos servicios. El stack SaaS local no lee esa plantilla. El usuario autorizó cambiar solo esos dos defaults; el guard del harness bloqueó la escritura a la plantilla versionada. No se cambió la plantilla ni se avanzó `main`.

## Publicación y automatizaciones

El informe anterior decía que un push podía activar directamente los dos workflows; las declaraciones `on:` de los archivos versionados corrigen esa afirmación:

| Automatización versionada | Disparadores y efecto observado en configuración |
|---|---|
| `.github/workflows/backend-ci.yml` | `pull_request` a `main` con filtros, cron semanal, `workflow_dispatch` y `workflow_call`. No declara `push`. Los checks usan servicios de CI y builds de Docker con `push: false`. |
| `.github/workflows/quality.yml` | `pull_request` a `main` con filtros frontend/workspace y `workflow_call`. No declara `push`. El build Docker declara `push: false`. |
| `.github/actions/` | Acciones compuestas: preparar Node/pnpm y autenticar GCP/Docker; no son disparadores ni despliegues por sí mismas. |
| `docs/deploy/deploy-gcp.yml`, `scripts/deploy-gcp-local.sh`, `deploy-infrastructure.sh`, Compose QA/producción | Material de despliegue/manual o fuera de `.github/workflows`; no se ejecutó. |

Un futuro push cambiaría `main` remoto si es aceptado. No hay un despliegue por `push` declarado en estos archivos. No se verificaron reglas y GitHub Apps del servidor, webhooks, repositorios llamadores ni integraciones/deploys externos; no se garantiza ausencia de efectos fuera del repositorio. No ejecutar un push como prueba.

## Evidencia técnica

Las 21 migraciones SaaS y las 60 legacy permanecen idénticas al checkpoint. El código operativo de backend respecto del checkpoint no cambió salvo formato en el seeder de IA legacy (no ejecutado); en frontend solo se agregaron el Dockerfile local y su `.dockerignore`. Los dos ejemplos de ambiente fusionados no se cargan en el proyecto aislado.

Las pruebas amplias previas (backend 1.790 + fan-out 2/2, frontend 675, PostgreSQL legacy PASS y SaaS 126/126, matriz receive-only 50/50) se conservan como evidencia del código compartido y de sus perfiles originales, no como ejecuciones nuevas del entorno persistente. El fan-out anterior terminó con aviso de teardown de Jest; no se volvió a ejecutar como parte de este cambio porque no cambió su composición ni su archivo. La verificación del emulador y mensajería del stack en esta ronda usa el smoke local.

## QA persistente observado

| Control | Resultado |
|---|---|
| Compose | `nexo-saas-qa-persistente`; red `default` interna, red `browser` para el relay; solo edge publica en loopback `13000`, `18001`, `18002`. PostgreSQL 16, emulador Pub/Sub y API simulada comparten el proyecto, sin puertas directas desde el host. |
| Build | Frontend base y app compilados. La reconstrucción fría de backend quedó detenida tras un timeout de descarga de npm y no se registró como aprobada. Se reutilizó el builder local tras comparar 720 hashes de fuentes, migraciones y entradas de build; solo se excluyó el cambio de espacios del seeder legacy de IA, no ejecutado. |
| Aprovisionamiento | `migrate` y `seed`: salida 0. Catálogo de 21 migraciones terminadas, ninguna legacy en esta base. Roles efectivos sin privilegios elevados o membresías heredadas; `nexo_receive` sin login. RLS forzada en contactos, conversaciones y mensajes. Company A/Starter y Company B/Pro, branding distinto, cinco membresías y el administrador de plataforma; dos contactos con el mismo teléfono y etiquetas del ámbito de cada tenant; tres líneas activas. |
| Smoke | PASS: cuentas de ambos propietarios, `shared`, `restricted` y `platform`, aislamiento CRM, registro deshabilitado, rotación y revocación de sesión, webhook sintético, respuesta del proveedor simulado y recibo aplicado. |
| Persistencia | El marcador `saas-local-smoke-7aeb1f81-b031-4cf8-b030-711825bb221d` tiene entrada y respuesta con los mismos IDs tras `stop` → `up` y tras `up --force-recreate`. Cambió el ID del contenedor PostgreSQL, no el volumen `nexo-saas-qa-persistente-postgres16`. |
| Respaldo y restauración | `pg_dump -Fc`: 452.775 bytes, modo `0600`, fuera de Git; `pg_restore --exit-on-error` en `nexo_saas_qa_restore`: PASS. Conservó los IDs, el propietario de `saas` y las 21 migraciones. Los roles de aplicación no pueden conectarse a la restaurada; la base principal conservó ambas filas. |

La revisión independiente de `b0b1ee5` fue **NO-GO para integrar en `main` y GO para QA manual de navegador**. Detectó dos problemas en el runbook (variable de contraseña y continuación tras un fallo de respaldo o creación de destino), además del bloqueo nativo del merge. Se corrigió el runbook y se verificaron ambos fallos con pruebas RED/GREEN. Se ejecutaron los bloques corregidos literalmente: se creó un respaldo nuevo de 452.775 bytes y se restauró en `nexo_saas_qa_restore_20261206061136`; original y restaurada devolvieron `2` contactos y `saas` mantuvo el propietario `nexo_migrator`. El hallazgo nativo del merge sigue abierto.

## Límites pendientes

- P44-B.1-R-REVIEW-01 y -02: revisión del catálogo de privilegios de infraestructura externa y coexistencia de roles de simulación/receive-only; este QA usa exclusivamente simulación y deja a `nexo_receive` sin login.
- Meta real: 0/24, fuera de autorización. No se implementó Fase 05, ni se habilitaron campañas SaaS, agentes IA SaaS ni callbacks externos.
- El checklist manual nuevo está sin ejecutar. No se crea ni mueve la etiqueta `saas-local-integration-validated`.
