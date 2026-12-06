# Fase 04.4-B.1 · Aceptación del gateway de ingreso

**Recepción real: NO-GO para solicitar autorización.** No hay evidencia de los controles efectivos de un entorno concreto. Los 24 casos de la [matriz real](LIVE_TEST_MATRIX.md) quedan en `NOT RUN`. No se usaron Meta, credenciales reales, callbacks externos ni recursos con costos; no se habilitaron send, media, campañas o IA, ni se descargó multimedia.

**Decisión técnica actualizada: GO para cerrar Fase 04.4-B exclusivamente en simulación.** La [ronda 04.4-B.1-R](INBOUND_FINAL_ACCEPTANCE_REPORT.md) ejecutó directamente #20 y #30, dejó **50 `PASS`, 0 `FAIL`, 0 `NOT RUN`, 0 `BLOCKED` y 0 `NOT APPLICABLE`** en la matriz dry y obtuvo un dictamen independiente final favorable para el candidato funcional identificado. No habilita recepción real ni acredita despliegue.

## Matriz y efecto observable

- [50 requisitos originales y evidencia por caso](INBOUND_ACCEPTANCE_MATRIX.md): se conserva el ID, nombre de prueba, entorno, resultado, límite y fecha. Las pruebas separadas no se presentan como un único recorrido.
- [FSM, IA, campañas y cero despachos](INBOUND_SIDE_EFFECTS_VALIDATION.md): FSM legacy elegible, agente enlazado pero no autorizado y campaña existente en cola. Se proyecta el texto firmado; al reiniciar el perfil, el poller recupera sin consumir la campaña. Cero filas de envío, intentos de piloto, mensajes salientes o jobs de media en el fixture; sin constructores FSM/IA/campañas/proveedor ni `fetch`; el espía TCP de Node observa solo loopback. No equivale a inspección universal de transportes ni a ejecutar automatización habilitada.
- [ACL de `nexo_receive`](RECEIVE_ONLY_ROLE_SECURITY.md): cinco puertos de aplicación `SECURITY DEFINER`, sin acceso directo a tablas/columnas/secuencias, membresías, propiedad o permisos elevados. Las 36 funciones `pgcrypto` ejecutables por `PUBLIC` están diferenciadas de esos puertos. Preparación idempotente en bases desechables nuevas y pobladas. RLS y limpieza de identidad se comprueban con el mismo PID en el pool.

## Infraestructura simulada · 2026-12-05

[Red](INBOUND_NETWORK_ISOLATION.md), [TLS y proxy](TLS_AND_PROXY_VALIDATION.md) y [redacción](VERIFY_TOKEN_REDACTION.md) se reproducen con `node backend/scripts/inbound-acceptance/run.cjs`, imágenes en caché, fuentes de solo lectura y sin puertos publicados. Job 31: TLS 1.3, certificado efímero verificado por IP SAN, rechazo para certificado no confiable, preservación de bytes firmados y límite de cuerpo de 256 KiB. Proxy de ruta exacta, métodos GET/POST, sin rutas internas/legacy/simulación; 45 respuestas y cuatro flujos capturados en memoria, sin marcadores del Verify Token ni query de verificación. Dos sumideros del host, IPv4 e IPv6, atendieron controles positivos pero no recibieron tráfico del namespace aislado. Esa prueba local usa handlers reales con directorio/journal de fixture y Pub/Sub emulado; no es una prueba del host futuro ni un firewall por puerto.

Preflight: job 29 demostró que fallar un subtest TAP dejaba continuar al padre y arrancar `fixture.cjs`. Se movieron las aserciones a la prueba padre, antes de TLS y listeners de aplicación; job 31 verificó terminación con el error esperado (TAP exit 1, verificador exit 0) sin arranque de hijos, y en positivo **10/10 TAP** (9 subtests y su padre).

## Regresiones y trazabilidad

| Ejecución aislada | Resultado observado |
| --- | --- |
| Inicial, jobs 24 y 26 | Backend funcional pasó, pero un `unbound-method` hizo fallar lint; frontend 674/675 (`/Cliente/` no apareció mientras cargaban líneas autorizadas), aunque pasaron tipo/lint/build y los 4 controles estructurales. No son corridas verdes globales. |
| Frontend, job 30 | Mismo snapshot, con dos workers y sin tocar timeouts: 675/675 en 110 archivos, 4/4 estructurales y typecheck/lint/build. El problema previo no se reprodujo; no se atribuye a una causa demostrada. |
| Backend integral, jobs 32 y 37 | El job 32 validó el candidato previo al último delta de pruebas; el job 37 repitió el mismo conjunto sobre el snapshot final: 1792/1792 unitarias/integración en 186 suites, 122/122 SaaS en 14 y 75/75 PostgreSQL legacy en 12, recién ejecutadas. Validación/generación de ambos clientes Prisma, instalación nueva (21 migraciones SaaS, 60 legacy), tipado de código/pruebas, build y lint. |
| Reinicio del perfil con fixtures, jobs 33–34 | 122/122 SaaS en fresco (14 suites); upgrade poblado desde `23747b93` y 61/61 focales en cinco suites, pruebas repetidas y no adicionales. |
| Proceso del SO, job 35 | PIDs 418/456/495: uno con flag por defecto y dos habilitados consecutivos; sin designación ni etapas salientes. No se combina con el escenario de campaña como si lo hubiera ejecutado. |
| Validación focal del último delta de pruebas, job 36 | 4/4 dirigidas, 32 excluidas por el filtro deliberado: ACL, RLS, reinicio con espía TCP y rechazos HTTP por WABA o línea incorrecta. Tipado de pruebas y lint pasaron. |

**Backend lint:** 0 errores, 14 advertencias heredadas cotejadas por archivo, línea, columna y regla (`@typescript-eslint/explicit-module-boundary-types`): `branding.ts` 56:8, 74:8; `crm.ts` 114:3, 123:3, 136:3, 141:3, 147:3, 153:3, 160:3, 165:3, 182:3; `identity.ts` 36:42, 37:28, 52:8.

[Inventario local](LOCAL_WORKTREE_INVENTORY.md): 30 tracked modificados, 19 untracked y 0 staged a la entrada. El nuevo manifiesto pre-edición de 49 rutas tiene SHA-256 `cc868b0a44ec507a819de0da9c60e296b3804fca24f36fa86a490565b546f985`. No reconstruye los bytes del manifiesto histórico faltante (10 citados; 13 observados en la ronda anterior). `frontend/tsconfig.tsbuildinfo` está versionado y se preservó: blob del índice/checkpoint `56fe8a2842e12b3852a611a33725086ad5907ddf`, blob de trabajo `7ae4be4d354a922250e4bdf195be4172819c29e7`. Excluirlo de un eventual commit de esta fase. HEAD y tag resuelto a commit `23747b93cedb18585495b20d84c5bacd2fe17c3d`; rama `feature/whatsapp-controlled-pilot`.

## Revisión previa B.1 y entorno futuro

El resultado independiente de B.1-R reemplaza la falta de dictamen de B.1 para la simulación. Se conserva debajo el historial de las revisiones interrumpidas; ninguna generó recibo nativo.

El estado de los hallazgos se registra en la [revisión de seguridad](INBOUND_GATEWAY_SECURITY_REVIEW.md). La auditoría independiente final quedó **parcial**: informó que no encontró HIGH/CRITICAL causal y precisó los límites de #20, #30, #42, #47 y #49, ya reflejados en la matriz, pero el subagente falló por cuota antes de emitir un veredicto completo. No se cuenta como revisión independiente terminada ni como recibo nativo de Gentle AI.

La revisión nativa se intentó sobre el candidato de workspace `f96c75c062b52199686c414c9146f05e2a675b69` y se detuvo en preflight con `lens_context_budget_exceeded`; no creó autoridad (`mutation_outcome=none`) ni recibo. La continuación exigía dividir el candidato en commits más pequeños, incompatible con la prohibición explícita de commits de esta ronda, por lo que no se reintentó ni se eludió el límite. Las precisiones documentales posteriores tampoco se presentan como revisadas por ese proveedor.

No se solicitará recepción real: faltan inventario y responsables del entorno, DNS y TLS efectivos, política de red probada desde el namespace real, redacción observada en proxy/logs/trazas del entorno, verificación de roles y procedimiento de suspensión. Cualquier acceso a Meta, publicación del callback o actividad del piloto requiere autorización posterior y separada. Ninguna de estas evidencias habilita Fase 05, Fase 06 o producción.
