# Plan de validación por compuertas: evidencia por caso y por candidato

> Matriz histórica de compuertas. La evidencia del candidato registra las ejecuciones reales y las verificaciones abiertas. [Informe](FINAL_IMPLEMENTATION_REPORT.md) · [Evidencia](TEST_EVIDENCE.md) · [Runbook](MIGRATION_RUNBOOK.md)

**Estado: plan, sin ejecución.** Cada caso V01–V16 demuestra un efecto observable y queda registrado por candidato con su evidencia; un resultado previo (smoke histórico, integración anterior, QA global viejo) no se traslada al candidato nuevo. Los asserts de rechazo deben verificar ausencia de cambio de estado; ningún skip de suite cuenta como aprobado. Nada aquí se ejecuta contra QA persistente o producción.

Lectura previa: [auditoría](AUDIT_REPORT.md) · [arquitectura](TARGET_ARCHITECTURE.md) · [etapas](IMPLEMENTATION_PLAN.md) · [seeds](SEED_STRATEGY.md). Reversión de un fallo en [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md).

## Reglas de evidencia

- **Por candidato:** cada V# registra commit/diff del candidato, comando exacto, salida observada y veredicto. Sin registro explícito, el caso queda "no demostrado", nunca "aprobado".
- **Rechazos sin efectos:** un guard que debe rechazar se prueba comprobando que **no** hay cambio de estado (no se crea tenant/volumen, no se escribe, no cambia contador) y que el código de salida es no cero.
- **Sin asumir:** un `it.skip`, un target ausente o una suite no corrida no son pasar. Las suites de Docker y la aceptación manual son trabajo nuevo y pendiente, no un resultado ya obtenido.
- **Ambiente sintético aislado:** toda ejecución de DB/Compose se hace en un proyecto descartable con DSN, volumen, puertos y credenciales propios. No se reutilizan los recursos del QA persistente.

## Matriz de validación

| ID | Qué demuestra | Evidencia requerida |
|---|---|---|
| V01 | Instalación limpia desde cero | `make dev-up-first` sobre destino vacío: provisiona, migra, siembra y deja runtimes/edge saludables; una reinstancia devuelve los mismos artefactos sin duplicados. |
| V02 | Historiales reproducibles; una base candidata | Reproducir 60 legacy y 21 SaaS por separado como controles sintéticos, no desplegar ambos en el candidato. Candidato con un PG, una DB de aplicación (excluir `postgres`/templates del conteo), `saas._prisma_migrations` y 21 originales + cola aditiva. Medir checksums, `migrate status`, `pg_extension`, `pg_constraint`, índices, funciones, `pg_policy`, ownership y grants; distinguir drift histórico de nuevo. Comprobar desde cero, upgrade y fallo parcial sin reanudar a ciegas. |
| V03 | Idempotencia de seeders | Doble corrida de la única cadena SaaS: cero cambios netos y sin revertir ediciones de operador; gates solo sobre integración nueva. Ver [SEED_STRATEGY.md](SEED_STRATEGY.md). |
| V04 | Persistencia tras parada | `make dev-down` + `dev-up` conserva fixtures y datos; `dev-up` no re-ejecuta migraciones/seeds ni crea volumen nuevo. |
| V05 | SaaS como entorno principal | `/` abre SaaS en el puerto `FRONTEND_PUBLIC_PORT` (default `3000`) del Compose canónico; frontend y API responden con legacy apagado. Verificar HMR, bind mounts, polling, `develop.watch`/rebuild y callers API/diagnóstico según el contrato. |
| V06 | Continuidad de módulos vigentes y campañas, sin reincorporación electoral | Probar cada flujo del inventario de compatibilidad acordado. Usar `/admin/campanas` solo como referencia de regresión; las mismas operaciones se prueban por frontend/API SaaS: plantillas, línea y adjuntos de prueba, audiencia, idempotencia, alta y despacho simulado, recibos/estados y proyección a conversaciones/tickets según contrato. Rechazar cross-tenant/line y permisos ausentes sin crear destinatarios, jobs ni eventos. Se verifica que **no** reaparece funcionalidad electoral ni se activa campaña real. |
| V07 | Aislamiento entre empresas | Con fixtures `company-a`/`company-b`, probar acceso permitido dentro de cada empresa y rechazos cruzados de lectura, escritura y vinculación. Incluir CRM, comunicaciones, tickets, líneas, campañas, plantillas, adjuntos y jobs, un usuario con membresía en ambas y otro restringido, vía API pública. |
| V08 | RLS con el rol runtime real | Consultas como `nexo_runtime` (no superuser) con contexto de transacción; ciclo de vida del pool (commit, rollback, cambio de empresa, requests concurrentes), grants de base/schema/funciones, `FORCE RLS`, `SECURITY DEFINER` con `search_path` fijado, ausencia de `BYPASSRLS`/membresías efectivas indebidas; probar también worker/receive/platform con sus credenciales y sin acceso mutuo no autorizado. |
| V09 | Sin regresiones de auth/autorización | Probar login válido/inválido, renovación, revocación, registro público deshabilitado, selección/cambio de empresa y permiso denegado por rol, con resultado HTTP y ausencia de mutaciones. Confirmar fronteras de sesión y cookies entre SaaS, plataforma y legacy, y que el proceso legacy no arranca bajo perfil SaaS. |
| V10 | Simulador correcto y sin tráfico real | El directorio de simulación opera solo sobre integraciones locales, sin credenciales/egress; evento sintético con ID estable y sin duplicación. Se verifica ausencia de envío/webhook real (no hay salida a Meta ni credenciales montadas). |
| V11 | QA/prod sin cambios | Ninguna conexión a base QA, ninguna mutación de carga de trabajo, y evidencia independiente vía inventario read-only **solo cuando esté autorizado por separado**; además testigos que niegan contacto antes de cualquier intento. El no-contacto se demuestra por preflight/aislamiento, no por ausencia de acceso. |
| V12 | Suites y builds | Backend `test`, `test:postgres`, `test:saas` con no-skip explícito y DSN aislados por configuración; frontend `test`; ambos `lint`, `typecheck` y `build`; registrar exit, stdout y stderr de las verificaciones. |
| V13 | Contratos Make públicos y compatibilidad | Los siete targets del [contrato](IMPLEMENTATION_PLAN.md#contrato-propuesto-del-makefile) se prueban incluyendo fallo parcial y destino ausente vs. existente; callers no modificados se comparan contra el comportamiento anterior. |
| V14 | Aceptación manual + ensayo de reversión | Checklist de aceptación firmada por caso sobre el candidato exacto, más el drill de [ROLLBACK_PLAN.md](ROLLBACK_PLAN.md) ejecutado y documentado. |
| V15 | Datos importables y conciliados | Fuente sintética inmutable, asignación verificable de tenant, manifests/conteos por tabla y empresa, huérfanos aislados, transacciones por lote, doble ejecución sin duplicados, sin credenciales/colas activas importadas; detener ante discrepancias. Restore verificado a destino distinto y rollback sin pérdida no detectada. |
| V16 | Legacy no es requisito | Comprobar inventario de despliegue, rutas/red y trazas de queries; arrancar con una DB SaaS y ejecutar todos los flujos V06 sin proceso, proxy/URL, credencial, esquema operativo o volumen legacy. El baseline offline no cuenta como dependencia de runtime. |

## Comandos y referencias reutilizables (solo en ambiente sintético)

- Backend (dentro del repo): `test`, `test:postgres`, `test:saas`, `lint`, `typecheck`, `build` en [`backend/package.json`](../../backend/package.json).
- Frontend: `test`, `lint`, `typecheck`, `build` en [`frontend/package.json`](../../frontend/package.json).
- Scripts SaaS locales existentes en [`deploy/saas-local/`](../../deploy/saas-local/): `run-smoke.sh`, `test-bootstrap.sh`, `test-simulation.cjs`, `test-recovery-docs.cjs`. Se reutilizan **solo** dentro del ambiente sintético aislado; no se apuntan directamente a QA.

Estos scripts y targets son referencias para el ensayo, no resultados ya obtenidos. El plan no ordena ejecutarlos en esta entrega documental.

## Lo que no se asume ni se ejecuta

- No suites Docker ni aceptación manual nuevas hasta autorización de implementación; los resultados históricos se distinguen de los pendientes.
- No se ejecutan los targets destructivos (`docker-reset-dev-volumes`, `dev-db-reset-seed`) ni `docker compose down -v` sobre entornos existentes.
- No se incluyen comandos copy-paste peligrosos: cada paso de ejecución se redacta como referencia a script/target versionado, no como línea de shell destructiva.

## Check de salida

- [ ] Cada V# tiene por candidato: comando exacto, salida observada y veredicto.
- [ ] Los asserts de rechazo prueban ausencia de cambio de estado y código no cero.
- [ ] Ningún skip se reporta como aprobado; las suites Docker/manual figuran como pendientes.
- [ ] Toda ejecución de DB/Compose usa destino descartable aislado, sin contacto QA/prod.

## Próximo paso

Usar esta matriz como compuerta de las etapas 0–5 de [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md); la autorización de implementación es la que habilita correr V01–V16, no este documento.
