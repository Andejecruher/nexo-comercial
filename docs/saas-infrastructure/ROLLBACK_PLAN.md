# Plan de reversión: detener el proyecto dev sin tocar datos protegidos

**Estado: plan, sin ejecución.** La reversión actúa solo sobre el proyecto de desarrollo del candidato, de forma acotada y no destructiva: conserva tanto los volúmenes nuevos como los anteriores, restaura la selección previa de Make y de rutas/archivos sin sobrescribir cambios locales, y no ejecuta ningún comando Git destructivo. No toca QA persistente, QA de despliegue ni producción, y no da por hecha la aceptación manual. Un fallo que no sea reversible dentro de la base única se contiene con una corrección aditiva o restauración a un destino sintético nuevo; nunca reescribiendo historial ni volviendo el runtime legacy dependencia del SaaS.

Lectura previa: [auditoría](AUDIT_REPORT.md) · [arquitectura](TARGET_ARCHITECTURE.md) · [etapas](IMPLEMENTATION_PLAN.md). El ensayo de este procedimiento es la compuerta V14 de [VALIDATION_PLAN.md](VALIDATION_PLAN.md).

## Cuándo se activa

- Falla una compuerta V01–V16 sin hipótesis de corrección dentro del alcance autorizado.
- Se detecta contacto o contaminación cruzada de destino, volumen, DSN, puerto o archivo de entorno.
- Se rompe un contrato Make público, una frontera de roles/RLS, aislamiento de campañas o la conciliación de datos por empresa.
- La aceptación manual no se obtiene o se revoca para el candidato.
- Un cambio compartido del rollout resulta no reversible en su estado actual.

## Quick path

1. Confirmar el proyecto dev del candidato por su identificador resuelto y **no** continuar si el selector apunta a otro destino.
2. Detener nuevas escrituras y dispatch del candidato; `make dev-down` (o su equivalente explícito) acotado a ese proyecto, sin borrar volúmenes. Si pudo haber mutación en el destino incorrecto, contener y escalar; no intentar compensación automática.
3. Restaurar la selección previa de Make/Compose/archivo/env y la ruta/archivo de selección anterior, sin sobrescribir cambios locales preexistentes.
4. Verificar que el entorno histórico y los volúmenes nuevos/anteriores siguen presentes; guardar evidencias de datos posteriores al corte sin volcar secretos. Si hubiera escrituras nuevas, volver el selector no revierte esos datos: conciliar antes de reabrir escritura y no hacer dual-write.
5. Registrar evidencia de reversión (estado, volúmenes, rutas) y pedir nueva aprobación antes de reintentar.

## Matriz de reversión por tipo de cambio

| Cambio | Reversión | Condición |
|---|---|---|
| Contenedores/servicios del candidato | `down` sin `-v` sobre el proyecto acotado. | Nunca `down -v`; no tocar jobs/servicios ajenos. |
| Selección de Make, Compose file, `-p`, env, ruta/archivo de selección | Restaurar la configuración anterior de forma no destructiva. | No sobrescribir cambios locales preexistentes; conservar los archivos nuevos para inspección. |
| Volúmenes nuevos del candidato | Conservarlos (no eliminar). | El respaldo nuevo de dev se verifica; su restauración es **solo TEST**, lado a lado, bajo autorización separada. |
| Volúmenes/estado anteriores | No se tocan. | La coexistencia no reutiliza ni sobrescribe recursos viejos. |
| Migraciones/SQL | **No** ejecutar SQL de `down`, no reescribir ni rebaselinar migraciones aplicadas. | Un historial desviado se aísla o se reemplaza con destino nuevo; nunca se edita. Las 60 legacy no se aplican como reversión del historial SaaS. |
| Importación y campañas | Abortar lote no confirmado; preservar bitácora de mapeos y checkpoints, aislar filas en cuarentena y desactivar dispatch simulado si hay divergencia. | Si hubo lotes confirmados, conciliar por tenant y planificar corrección aditiva; no borrar masivamente ni reproducir envíos. |
| Cambio compartido no reversible | Roll-forward o nuevo volumen/destino dev. | Decisión explícita, no reversión automática. |
| QA/prod, aceptación manual | Fuera de alcance; no se asume que "ya se hizo manual". | Cualquier contacto o aprobación requiere autorización nueva. |

## Límites y prohibiciones

- Sin comandos Git destructivos (`reset`, `clean`, `checkout`, `restore`, `rebase`); los cambios locales preexistentes se preservan.
- Sin eliminación de bases de datos ni volúmenes existentes; sin `docker compose down -v` sobre entornos existentes.
- Sin `SQL down` ni reescritura de las 81 migraciones validadas.
- Sin tocar `docker-compose.saas-local.yml`/runbook del QA persistente, `docker-compose.qa.yml`, `docker-compose.prod.yml` ni sus despliegues.

## Verificación post-reversión

- [ ] El proyecto dev del candidato está detenido y el entorno anterior vuelve a ser el camino predeterminado.
- [ ] Volúmenes nuevos y anteriores presentes, sin datos borrados; respaldo nuevo de dev verificado y restaurado **solo** en TEST lado a lado con autorización separada.
- [ ] Ningún cambio local preexistente fue sobrescrito; rutas/archivos de selección anteriores restaurados.
- [ ] No se ejecutó comando Git destructivo ni SQL de downgrade.
- [ ] Evidencia registrada y nueva aprobación solicitada antes de reintentar.

## Próximo paso

Ensaya este procedimiento como parte de V14 durante la etapa 4 de [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md); la autorización de implementación es requisito previo para ejecutarlo.
