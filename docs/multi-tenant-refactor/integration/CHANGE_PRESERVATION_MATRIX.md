# Matriz de preservación de cambios — consolidación SaaS final

> La reconciliación no requiere reaplicar el PR ni copiar cambios locales ya presentes. El inventario local y las exclusiones están debajo.

## 1. Alcance

Matriz que identifica cada cambio relevante y su destino, agrupada por cambio (no por los 243 archivos del PR). Columnas: fuente, rama/PR, funcionalidad, presencia en `main` local, `origin/main`, feature, candidato QA, equivalencia, decisión y evidencia.

Clasificaciones aplicadas (S4, S7): presente e idéntico · presente con SHA diferente · presente con evolución posterior · pendiente de integrar · conflicto legítimo · sustituido justificadamente · artefacto generado · secreto o configuración privada · pendiente de decisión.

## 2. Matriz agrupada por cambio

| Cambio | Fuente | Rama/PR | Archivos afectados (grupos principales) | Funcionalidad | main local | origin/main | feature | QA | Equivalencia | Conflicto nuevo | Decisión | Evidencia |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| C01 Núcleo | `2fc52dd` | feature | `backend/src/saas`, `backend/prisma/saas`, `frontend/features/saas`, `08-phase-01` | H1–H4, empresas, roles, RLS, branding, planes, contactos | Sí | Squash | Sí | Sí | SHA distinto en remoto | No | Conservar | Etiqueta fase 01 v2; SQL core/runtime/branding/vertical |
| C02 Integración | `edaf649` | feature | `backend/src/saas/whatsapp-*`, migración 05, `09-phase-02` | Integraciones, WABA, líneas, credenciales cifradas | Sí | Squash | Sí | Sí | SHA distinto en remoto | No | Conservar | Etiqueta fase 02, árbol SaaS, prueba de credenciales |
| C03 Conversación | `d0b88d1` | feature | `backend/src/saas/conversation-history.ts`, migración 06, `10-phase-03` | Conversaciones, mensajes, tickets | Sí | Squash | Sí | Sí | SHA distinto en remoto | No | Conservar | Etiqueta fase 03; pruebas de historial frontend |
| C04 Simulación | `e384978` | feature | `backend/src/saas/whatsapp-events`, migraciones 07–16, `11-phase-04` | Inbox, batching, claims, outbox, recibos, realtime, atención | Sí | Squash | Sí | Sí | SHA distinto en remoto | No | Conservar | Etiqueta de simulación; regresiones SaaS backend |
| C05 Piloto | `23747b9` | feature | `backend/src/saas/whatsapp-events/pilot-*`, migraciones 17–19, `11-phase-04/pilot` | Cuotas y suspensión de emergencia | Sí | Squash | Sí | Sí | SHA distinto en remoto | No | Conservar | Etiqueta pilot-ready; pruebas de operador/telemetría |
| C06 Receive-only | `34cf91e` | feature | Ingress receive-only, migración 20, `backend/scripts/inbound-acceptance`, `11-phase-04/pilot` | `nexo_receive`, 50 casos y arnés TLS/proxy/red | Sí | Squash | Sí | Sí | SHA distinto en remoto | No | Conservar | Etiqueta receive-only; integridad del arnés; rol observado |
| C07 URLs y puertas | `9f34d41` / `9cc3557` | PR #3 | 13 rutas del tip: Compose QA/prod, plantillas, seeder, registros y docs | URLs públicas, configuración y puertas de fase | No | Sí | Sí | Sí | Squash; roadmap evolucionado | No | No reaplicar; R3 cerrado después en C16 | Igualdad de árbol feature/squash; `git diff --name-status 34cf91e 9f34d41` |
| C08 Fixtures PostgreSQL | `64d2fd7` | main local | `deploy/saas-local` (bootstrap, credenciales, fixtures PostgreSQL) | Aprovisionamiento aislado | Sí | No | No | Sí | Mismo historial | No | Conservar | Ancestro de QA; bootstrap y migración aislada |
| C09 Simulador | `32877e8` | main local | `deploy/saas-local` (simulación, seeds y pruebas) | Runtime WhatsApp simulado | Sí | No | No | Sí | Evoluciona en C12 | No | Conservar | Ancestro de QA; suites del simulador |
| C10 Docker | `1415e82` | main local | Compose SaaS local, relay y Dockerfiles dedicados | Docker SaaS local | Sí | No | No | Sí | Compose evoluciona en C14 | No | Conservar | Config efectiva sintética; puertos y redes observados |
| C11 Humo y guía | `96505dd` | main local | `deploy/saas-local` (humo), `docs/saas-local.md`, roadmap | Prueba de humo y operación local | Sí | No | No | Sí | Docs evolucionan | No | Conservar | Ancestro de QA; comparaciones por ruta |
| C12 Líneas inactivas | `f5793e4` | integración | `simulation.cjs`, `test-simulation.cjs`, `docs/saas-local.md` | Arranque con cualquier subconjunto activo | No | No | No | Sí | Corrección posterior | No | Conservar | Regresión dirigida e independiente; falla original en `main` |
| C13 Merge | `f8a8003` | integración | Delta de C07 contra primer padre; roadmap reconciliado | Integra el PR al historial local | No | — | — | Sí | Dos padres, no replay | No se abrió otro merge | Conservar | `git show -s --format=%P f8a8003`; `git diff --name-status f5793e4 f8a8003` |
| C14 QA persistente | `b0b1ee5` | QA | Compose local y reportes/runbook QA | Volumen y QA persistente | No | No | No | Sí | Evolución posterior | No | Conservar | Cuatro copias locales contrastadas byte a byte con QA |
| C15 Recuperación | `14bc479` | QA | `docs/saas-local.md`, `deploy/saas-local/test-recovery-docs.cjs` | Respaldo y restauración fail-closed | No | No | No | Sí | Evolución posterior | No | Conservar | Regresiones Node; dump y restore verificados |
| C16 Cierre R3 | `c0588e6` | consolidación | `.env.example` | Evitar que las URLs públicas del ejemplo queden en los argumentos de build al usar la plantilla | No | No | No | No en `14bc479`; sí en el candidato | Dos valores vaciados | No | Conservar la corrección aislada del propietario | Git `+2/−2` en una ruta, evidencia sanitizada del propietario y Compose sintético |

Para cualquier fila con commit, `git show --format= --name-status <commit>` enumera sus archivos; para el merge, usá `git diff --name-status f5793e4 f8a8003`. La evidencia de presencia es la [ascendencia verificada](GIT_HISTORY_AUDIT.md) y la [identidad del árbol del squash](PULL_REQUEST_RECONCILIATION.md), no solo el número de commits. No hubo conflictos de merge nuevos; el `ROADMAP.md` es la única ruta existente que difiere del árbol del PR y su delta documenta el entorno local.

| Rutas locales originales | Estado/procedencia | Presencia / evidencia | Decisión |
|---|---|---|---|
| `docker-compose.saas-local.yml`, `docs/saas-local.md` | ` M` en `saas-local` | `cmp` byte por byte con QA: iguales | Presente e idéntico; no copiar |
| `docs/saas-local-integration.md`, `docs/saas-local-qa.md` | `??` en `saas-local` | `cmp` byte por byte con QA: iguales | Presente e idéntico; no copiar |
| `odd/tasks/nexo-saas-local-docker.md`, `odd/tasks/nexo-saas-qa-close.md`, `odd/tasks/nexo-saas-qa-persistente.md` | `??` en `saas-local` | Tres registros de tareas previas, inventariados con SHA-256 | Preservar íntegros en privado; usar evidencia corroborable en los informes, no copiar registros completos |
| `frontend/next-env.d.ts`, `frontend/tsconfig.tsbuildinfo` | ` M` en `main` | Tipos generados por Next (cambia ruta `.next/dev`) y caché de TypeScript | Artefactos generados; preservar bytes originales, no incorporar |
| `docker_nuke.sh` | `??` en `main` | Snapshot preservado con su hash; clasificación en §2b | No ejecutar, versionar ni sobrescribir |
| Credenciales y archivos privados ignorados | Fuera del inventario de cambios versionables | No se abrió ni copió su contenido | Configuración privada; se conserva en su ubicación original |

## 2b. Clasificación individual de los seis archivos no incorporados al candidato (S13, cierre T7)

Los seis archivos del inventario local que no se incorporaron al candidato se clasifican individualmente. Ninguno contiene un cambio funcional legítimo pendiente; se preservan en su ubicación original o en el respaldo privado, sin sobrescribirlos, versionarlos ni ejecutarlos.

| Archivo | Estado/procedencia | Clasificación | Contenido | Decisión |
|---|---|---|---|---|
| `frontend/next-env.d.ts` | ` M` en `main` | Artefacto generado | Tipos generados por Next; solo cambia la ruta de desarrollo `.next/dev` | No incorporar; se regenera con cada build |
| `frontend/tsconfig.tsbuildinfo` | ` M` en `main` | Artefacto generado | Caché incremental JSON de TypeScript | No incorporar; se regenera |
| `docker_nuke.sh` | `??` en `main` | Configuración privada / script local de mantenimiento | Marcadores estáticos de prune global, volúmenes y borrado de contenedores; no se ejecutó durante esta auditoría y no es código de producto | Preservar en privado; no ejecutar, versionar ni sobrescribir |
| `odd/tasks/nexo-saas-local-docker.md` | `??` en `saas-local` | Documentación / evidencia de decisión | Rastro de decisión inicial de integración/Docker/bootstrap | Preservar íntegro; usar evidencia corroborable en informes, no copiar registro completo |
| `odd/tasks/nexo-saas-qa-close.md` | `??` en `saas-local` | Documentación / evidencia | Cierre y validación histórica de QA | Preservar íntegro; usar evidencia corroborable en informes, no copiar registro completo |
| `odd/tasks/nexo-saas-qa-persistente.md` | `??` en `saas-local` | Documentación / evidencia | QA persistente previo y evidencia de restauración | Preservar íntegro; usar evidencia corroborable en informes, no copiar registro completo |

Tres logs asociados se preservan en privado como evidencia y no son fuente de ejecución. Los hashes SHA-256 de las diez rutas observadas y los cuatro hashes de índice constan en el inventario privado; no se copian valores privados a esta matriz.

**Decisión del propietario (S17):** acepta la ausencia del manifiesto histórico como limitación documental, no como prueba de preservación byte por byte. Acepta la clasificación de los seis archivos: permanecen preservados y fuera del candidato. No reabrir la búsqueda ni la auditoría.

## 3. Comparaciones de contenido (comandos reproducibles)

```bash
# Feature vs candidato QA: 18 adiciones + 1 modificación (ROADMAP)
git diff --name-status 9f34d41 14bc479

# main local vs corrección del simulador (f5793e4): 3 archivos
git diff --stat 96505dd f5793e4

# Ancestro común y base del PR (9ac8466) vs merge f8a8003: PR + local
git diff --stat 9ac8466 f8a8003
```

- `main` vs `f5793e4`: modifica `deploy/saas-local/simulation.cjs`, `deploy/saas-local/test-simulation.cjs`, `docs/saas-local.md`.
- Ancestro común `9ac8466` vs `f8a8003`: contenido acumulado (PR + evolución local); no se re-enumeran los 243 archivos del PR.

## 4. Funcionalidades obligatorias conservadas (S5, sección 8)

Presencia por equivalencia de árbol (el candidato `14bc479` contiene el árbol completo del PR vía squash + evolución local). Rutas de referencia:

| Funcionalidad | Referencia documental |
|---|---|
| Núcleo multi-tenant, identidad, membresías, RBAC | `docs/multi-tenant-refactor/02-core/IDENTITY_AND_RBAC.md` |
| RLS | `docs/multi-tenant-refactor/05-security/RLS_POLICIES.md`, `docs/multi-tenant-refactor/08-phase-01/RLS_IMPLEMENTATION.md` |
| Permisos | `docs/architecture/rbac-permission-catalog.md` |
| Realtime / WebSocket | `docs/realtime-durable-operations.md`, `docs/realtime-websockets-guide.md`, `docs/multi-tenant-refactor/11-phase-04/REALTIME_AND_WEBSOCKET.md` |
| Campañas WhatsApp legacy | `docs/multi-tenant-refactor/04-whatsapp/CAMPAIGN_PRESERVATION.md`, `docs/campanas-whatsapp.md` |
| Seguridad / hallazgos | `docs/multi-tenant-refactor/05-security/TENANT_SECURITY_DESIGN.md`, `docs/security/security-findings.md` |
| Recepción receive-only, 50 casos y TLS/proxy/red | `docs/multi-tenant-refactor/11-phase-04/pilot/INBOUND_ACCEPTANCE_MATRIX.md`, `TLS_AND_PROXY_VALIDATION.md`, `INBOUND_NETWORK_ISOLATION.md` dentro de `pilot/`; `backend/scripts/inbound-acceptance/` |
| Suscripciones, contactos/etiquetas y sesiones | `docs/multi-tenant-refactor/02-core/PLANS_AND_MODULES.md`, `docs/multi-tenant-refactor/08-phase-01/CONTACTS_VERTICAL_SLICE.md`, `backend/prisma/saas/tests/` |
| Credenciales, WABA y líneas | `docs/multi-tenant-refactor/09-phase-02/CREDENTIALS_SECURITY.md`, `WABA_AND_INTEGRATIONS.md` en esa fase; `backend/src/saas/whatsapp-credentials.ts` |
| Docker, semillas y recuperación | `docker-compose.saas-local.yml`, `deploy/saas-local/`, `docs/saas-local.md` |

## 5. Migraciones (S5, sección 9)

| Grupo | Cantidad | Ubicación |
|---|---|---|
| SaaS (numeradas 00–20) | 21 | `backend/prisma/saas/migrations/` (`00000000000000_saas_core` … `00000000000020_whatsapp_receive_only`) |
| Legacy | 60 | `backend/prisma/migrations/` |

No se modificaron migraciones validadas; no se aplicaron migraciones legacy sobre la base SaaS; no se recreó la base de datos ni se eliminó el volumen QA.

## 6. Campañas legacy vs electoral (S5)

- Se conservan las **campañas WhatsApp legacy comerciales** (`Campaign`, `CampaignRecipient`, `CampaignAttachment`, `campaigns`/`campaign_recipients`/`campaign_attachments`).
- No se reintroducen funcionalidades exclusivamente electorales retiradas (precampañas, metas e indicadores, catálogo electoral, estructuras, coordinadores/líderes, promovidos con OCR INE). La permanencia de roles o utilidades OCR no reactiva los módulos retirados. Referencia: `docs/database-refactor/DATABASE_AUDIT.md`, `docs/database-refactor/DATABASE_CHANGELOG.md`.

## 7. Hallazgos abiertos y decisiones pendientes

- **R3-qa-public-urls (S18):** cerrado en `c0588e6` en el worktree candidato. Los metadatos Git, la evidencia sanitizada del propietario y el sondeo de Compose se detallan en el informe. La aceptación manual del candidato sigue pendiente.
- No apareció ningún parche de producto adicional entre los cambios locales inventariados; el histórico 14/14 no se atribuye a una verificación nueva porque falta su manifiesto. Última búsqueda acotada (T7): los antiguos `/tmp/nexo-integration.1BhWME` y su contraparte en `/var/tmp` están ausentes; las 22 referencias del bundle coinciden con el respaldo, 10/10 hashes originales, 4 hashes de índice y cuatro coincidencias de archivos locales. Los seis archivos restantes quedan clasificados individualmente en la sección 2b. El SHA-256 de las diez rutas observadas está en el inventario privado.
- El [informe del candidato](CONSOLIDATED_CANDIDATE_REPORT.md) detalla qué quedó verificado y los bloqueantes de `main`.
