# Implementación por compuertas: de candidato aislado al SaaS oficial

> Plan histórico de las seis etapas. El informe registra la implementación efectiva, las compuertas abiertas y el estado de aceptación. [Informe](FINAL_IMPLEMENTATION_REPORT.md) · [Evidencia](TEST_EVIDENCE.md) · [Runbook](MIGRATION_RUNBOOK.md)

**Estado: planificación, sin autorización de implementación.** Primero demostrar una base SaaS única y la paridad funcional sin alterar el default. El [plan de base](DATABASE_CONSOLIDATION_PLAN.md) elige las 21 migraciones SaaS intactas más una cola aditiva; la [matriz legacy](LEGACY_DEPENDENCY_MATRIX.md) define qué se debe portar y qué está pendiente de confirmación. El corte es un acto posterior explícito. Si alguna compuerta falla, no se promueve el candidato ni se reutiliza el entorno QA.

## Contrato propuesto del Makefile

Todos los targets resuelven el mismo proyecto, `docker-compose.dev.yml` y env SaaS exclusivo de desarrollo, sin fallback a QA/prod. Las operaciones de escritura se serializan con un lock por proyecto; fallos devuelven código no cero, etapa identificable y diagnóstico sin secretos. Jobs `migrate`/`seed` no quedan en el grafo de arranque ordinario; no confiar en contenedores one-shot terminados como única marca de instalación.

| Target | Resultado verificable |
|---|---|
| `make dev-up-first` | Preflight de destino, dependencias, puertos e imágenes → provisión nueva o validación explícita de un candidato propio → build y PG/broker saludables → historial SaaS y sus adiciones sobre la única base de aplicación → seeds en orden → runtimes/edge saludables. Si una etapa falla, no iniciar runtimes nuevos contra datos incompletos; reportar cuáles etapas quedaron aplicadas. Reinvocación segura, sin reset ni adopción de volúmenes desconocidos. |
| `make dev-up` | Arranca la instalación SaaS existente; comprobar identidad/estado sin escribir y esperar readiness acotada. No reconstruye ni ejecuta bootstrap, migraciones o seeds de DB ni crea un volumen PG nuevo. Si falta instalación, imagen o hay migraciones pendientes, aborta con el remedio explícito; no inicializa por sorpresa. |
| `make dev-down` | Equivalente de `down` sin borrar volúmenes, solo en el proyecto SaaS resuelto. No tocar jobs/servicios ajenos ni usar opciones de limpieza destructivas. |
| `make dev-db-seed` | Ejecuta la única cadena lógica de fixtures sobre la base SaaS al día; no hace `migrate`, no resetea ni recrea volúmenes. Fallar en DB sin bootstrap, esquema desactualizado o target no dev. |
| `make dev-db-migrate` | Aplica solo pendientes mediante `migrate deploy` del único historial SaaS, con CLI fijada en repo y DSN de migrador. Comprobar versión/identidad y emitir `migrate status` al final. No ejecuta seed, `db push`, `reset`, `resolve` automático ni modifica SQL aplicado. |
| `make dev-logs` | Conserva seguimiento y `--tail=200`; `SERVICE` opcional, validado, útil para llamadas de scripts. No arranca servicios. |
| `make dev-status` | Consulta estado, salud y jobs del proyecto sin iniciar, reconstruir, migrar ni imprimir secretos. Definir y probar código de salida ante ausencia del proyecto y fallo real de Compose; estado detenido no es por sí mismo una escritura ni un error de consulta. |

**Transición de callers.** `dev-up-fast` conserva ruta sin build. Mantener `dev-migrate`/`migrate-dev` como alias documentados del nuevo target solo cuando se apruebe cambiar su contexto; antes, retienen el significado anterior. `dev-up` hoy hace build: ofrecer un target explícito de rebuild y actualizar callers que dependan de ese efecto antes del corte. Auditar `stack-dev-*`, `infra-*`, `*-up`, `logs*`, `dev-watch`, `dev-backend-rebuild`, `smoke-docker`, `test-docker*`, `smoke` y `validate`, CLI y nombres de servicios, códigos de salida, puertos, `SERVICE=…`, paths de env y mounts. No redirigir silenciosamente scripts al nuevo PG. Mantener intactos QA, prod y GCP. No mapear `docker-reset-dev-volumes` o `dev-db-reset-seed` al candidato; aislarlos o bloquearlos con mensaje explícito dentro del nuevo modo y sin ejecutarlos durante el trabajo.

**Regresión legacy.** Si se necesita un baseline ejecutable, usar un candidato sintético separado y explícito durante la transición, con versión, flujos y criterio de retiro. El producto SaaS no conecta a su base, no monta sus sesiones y no depende de sus servicios. Ninguno de los siete targets levanta legacy; una ruta legacy no acredita paridad.

## Etapas y criterios de salida

| Etapa | Trabajo propuesto después de autorizar | Evidencia para permitir la siguiente |
|---|---|---|
| 0. Ensayo aislado | Autorizar proyecto descartable y debidamente identificado, fixtures sintéticos, puertos/config/volúmenes propios. Registrar baseline Git, recursos que no se pueden tocar y comandos Make/CI que dependen del stack anterior. | Preflight rechaza selectores peligrosos sin contactar la DB ni el daemon remoto, inventario sin secretos y aprobación de la matriz de compatibilidad inicial. |
| 1. Datos y roles | Establecer baselines 21/60 **por separado** en destinos sintéticos. Sobre un destino nuevo SaaS, ensayar actualización, roles, catálogo y transformación representativa de datos legacy con mapeos y conciliación por empresa. Medir checksum, drift, restore y cliente. | V02, V07–V08, V15 de [validación](VALIDATION_PLAN.md); migraciones intactas y registro de descartes. Prohibido instalar ambas cadenas en la base candidata. |
| 2. Candidato Compose | Ensayar `docker-compose.dev.yml` como entrada SaaS en un checkout/proyecto de candidato, con la única base, puerto UI 3000 configurable, hot reload, jobs, cadena lógica de seeds, health y simulador. No cambiar todavía el flujo habitual. | V01, V03–V05, V10–V11; doble corrida y evidencia sin egress. |
| 3. Ports SaaS y paridad | Portar campañas WhatsApp, plantillas y flujos vigentes confirmados: auth, CRM, conversaciones/tickets y demás brechas de la [matriz](LEGACY_DEPENDENCY_MATRIX.md). Mantener dobles locales y avanzar por módulo con datos aditivos, no arrancar legacy para atender SaaS. | V06–V10; paridad en SaaS sin legacy, sin efectos reales ni funcionalidades electorales. |
| 4. Ensayo de corte | Ejecutar contrato de los siete targets, aliases, hot reload, suites, build, lint y pruebas de reversión; comparar los callers no modificados. Revisar el candidato y obtener aceptación manual con evidencia por caso. | V12–V16 y [reversión](ROLLBACK_PLAN.md) ensayada; aprobación explícita del corte. |
| 5. Corte autorizado | Hacer SaaS predeterminado de los siete targets, actualizar ayuda y docs y retirar dependencias solo después de validar cada reemplazo. No promover a QA/prod ni borrar recursos/historias. | Repetir los criterios sobre el commit o diff exacto del corte, con manual firmado; detener y revertir si se rompe un contrato o frontera. |

## Inventario de archivos potencialmente afectados

| Superficie | Alcance posible, no cambios en esta entrega |
|---|---|
| `Makefile`, `docker-compose.dev.yml` | Composición SaaS predeterminada, jobs, guards, targets, aliases y ayuda. Un candidato temporal de ensayo no es un segundo default. |
| Scripts/plantillas nuevas bajo `deploy/` y docs locales | Preflight, bootstrap dev exclusivo, credenciales locales, runner de migración/seed y smoke. Reusar código de `deploy/saas-local/` sin cambiar comportamiento de esa ruta histórica; si un guard o nombre no encaja, crear una entrada dev separada. No modificar `.env` locales existentes. |
| `backend/Dockerfile`, `frontend/Dockerfile`, `frontend/Dockerfile.saas-local`, sus `.dockerignore`, `frontend/app/page.tsx`, `frontend/app/saas/` y config de routing | Solo si se verifica necesidad de imagen/hot reload o selector de landing dev. No alterar contratos de builds históricos/QA/prod; una imagen/tag nuevo es preferible si los cambia. |
| `backend/prisma/saas/seed-catalog.sql`, `deploy/saas-local/seed-*.sql`, `backend/prisma/seed/`, `backend/src/saas/`, servicios/rutas legacy de campañas | Referencias para reutilización y pruebas. Extensiones dev aditivas y adaptadores fake dedicados; no retocar los 81 SQL aplicados ni debilitar roles, RLS o guards. |
| `.github/workflows/backend-ci.yml`, suites backend/PG/SaaS/frontend, pruebas de comandos y docs de contenedores | Extender matrices en CI aislada, cubrir ambas rutas de immutabilidad y validar la nueva composición con valores sintéticos. Sin jobs conectados al QA/prod existentes. |
| Protegidos | `docker-compose.saas-local.yml` y runbook usados por QA persistente, `docker-compose.qa.yml`, `docker-compose.prod.yml`, configuraciones reales, carpetas/worktrees y volúmenes existentes: sin modificaciones. |

**Decisión actual: NO-GO para implementar o cortar.** La siguiente autorización solicitada es solo para la etapa 0 y, si sus guardas quedan demostradas, el ensayo sintético de la etapa 1. No permite cambiar el default, hacer commits, publicar ni utilizar datos persistentes existentes.
