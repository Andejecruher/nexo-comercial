# Fase 04.3.1 · Concurrencia y suspensión de emergencia

**Alcance:** PostgreSQL desechable, Pub/Sub emulado y adaptador simulado. No se habilitó Meta, no se registró un webhook público y los 24 casos reales permanecen sin ejecutar. Checkpoint de comparación: `e384978f0589886242c41dd7125abdb87db09de8`.

## Hallazgos originales

| ID / severidad inicial | Reproducción con migraciones 00–18 | Corrección incremental 19 | Aceptación |
| --- | --- | --- | --- |
| P43-R01 · HIGH | Dos conversaciones del mismo ámbito piloto. La segunda transacción REPEATABLE READ fijó su instantánea antes de reservar y cerrar el primer intento. Devolvió autorización y se persistieron dos reservas. Una primera prueba con un solo hilo enmascaró el fallo por conflicto sobre la conversación; se separaron los contactos. | Se actualiza físicamente la misma fila de control al reservar o liquidar, sin alterar el epoch visible. Una transacción con instantánea anterior falla con 40001 o, al volver a entrar con instantánea vigente, ve el cupo consumido. | En la [prueba dirigida](../../../../backend/src/__tests__/saas/whatsapp-pilot-safety.postgres.test.ts) la segunda autorización falla con 40001, queda una reserva y el nuevo intento transaccional no reserva dentro de la ventana. Se conservan los casos de 59/60 s, UTC, reaper e intento ambiguo. |
| P43-R02 · HIGH | Una admisión estaba en espera de un lock READ COMMITTED y otra ya poseía una instantánea REPEATABLE READ. Tras confirmar la designación, ambas admitieron un evento en la otra línea (dos filas). | La designación actualiza la tupla del tenant antes de instalar el control. El inicializador solo admite READ COMMITTED; así su consulta posterior a la espera no puede ocultar trabajo ordinario previamente autorizado. La admisión adquiere primero un lock compartido del tenant y valida la línea en una nueva sentencia: READ COMMITTED ve la designación que acaba de confirmar; REPEATABLE READ aborta si es anterior a ella. | La prueba dirigida espera con `pg_blocking_pids`: 42501 y 40001 respectivamente, cero filas de la otra línea. Se preserva la inmutabilidad de la designación; no se trasladan trabajos, reservas ni cuotas. |
| P43-R03 · HIGH | Con sesión de plataforma válida, una versión obsoleta produjo 40001. No se confirmó suspensión. | La suspensión valida operador, sesión y lock sin exigir CAS. Sí se mantiene CAS para armar, editar destinatarios y conciliar. Se agregó una lectura mínima de estado para operador y un port interno que reintenta solo errores de serialización en nuevas transacciones (hasta tres intentos); otros fallos devuelven «no confirmado». | Pruebas dirigidas verifican parada obsoleta y repetida, única auditoría de transición, rechazo con sesión revocada, y permisos mínimos del lector. Los recibos autorizados de intentos anteriores siguen disponibles. |

[SQL incremental](../../../../backend/prisma/saas/migrations/00000000000019_whatsapp_pilot_concurrency/migration.sql) · [port de operador](../../../../backend/src/saas/whatsapp-events/pilot-operator.ts) · [telemetría](../../../../backend/src/saas/whatsapp-events/pilot-telemetry.ts).

## Serialización y límites

- **Designación:** lock exclusivo y actualización de la fila del tenant, comprobación de trabajos existentes y escritura del ámbito en la misma transacción. La autorización que bloquea el tenant primero se ordena frente a esa escritura; si gana antes, opera bajo el estado anterior. No se amplía la capacidad de asignar otro ámbito.
- **Despacho:** línea y actor se validan antes de autorizar. El intento serializa la escritura del Outbox y la reserva mediante el control; se revalida cuota y destinatario, y la reserva y la transición se confirman juntas. No se sostiene una transacción esperando al proveedor.
- **Suspensión y cambios:** operador/sesión primero, fila de control después y revalidación de vencimiento al adquirirla. La primera suspensión manual en esa generación cierra el despacho e invalida autorizaciones pendientes mediante el epoch; repeticiones no agregan auditoría duplicada. A partir del commit no se autorizan más intentos hasta un armado explícito y consistente. Una reserva que cruzó ese punto antes de la suspensión sigue siendo anterior a esta; no hay atomicidad entre PostgreSQL y una llamada externa, ni cancelación retroactiva.
- **Conflictos:** una instantánea obsoleta se rechaza cuando corresponde. Solo la orden de suspensión intenta de nuevo en una transacción nueva con nueva autorización, como máximo tres veces para 40001/P2034. Ante una conexión no disponible o un commit incierto el resultado es «no confirmado», nunca éxito deducido. No hay retries del proveedor ni de un resultado `unknown`.

## Verificación dirigida

Las pruebas dirigidas pasan con el cambio incremental. La validación completa, el resultado independiente y el veredicto constan a continuación. La advertencia de tipado de la fábrica de telemetría se corrige con un contrato explícito, sin cambios de reglas ni etiquetas sensibles.


### Carrera inversa de designación

La primera revisión propuso el orden inverso a la prueba original: una transacción del inicializador fija una instantánea REPEATABLE READ y después un worker ordinario confirma una autorización de despacho en el mismo tenant. Se reprodujo en la primera implementación de 19: la designación vieja se aceptó (la prueba revirtió su efecto). La corrección aplica READ COMMITTED solo al puerto privilegiado de inicialización; no cambia la configuración del pool ni de legacy. Ahora esa llamada devuelve 0A000 antes de alterar el control, una nueva llamada READ COMMITTED devuelve 23514 al observar el trabajo en curso, y el trabajo ordinario puede registrar su resultado como antes. Verificación dirigida final: **13/13**.

La mutación del operador vuelve a comprobar la sesión luego de adquirir la fila de control. Una espera no prolonga artificialmente el tiempo de validez de la autorización. El puerto de suspensión sigue informando estado no confirmado cuando no obtiene un commit conocido.

## Revisión independiente

**JUDGMENT: APPROVED ✅**, revisión acotada final sobre el manifest `d9e16fd288938339a9e25c38ec18a83b726c73b223576d86c7110ff945062191`. Ambos revisores verificaron los cinco archivos y concluyeron que no había hallazgos nuevos o pendientes. La primera revisión no terminó por capacidad del servicio; su observación preliminar sobre el orden inverso se reprodujo localmente y se corrigió antes de esta revisión final. Un ajuste posterior exclusivamente de anotación TypeScript en la prueba no altera ninguna operación ni el SQL revisado. No hubo escaneo Daybreak ni recibo nativo.

Sondeos independientes sobre PostgreSQL: las tres tablas del piloto mantienen RLS habilitada y forzada; runtime y worker no ejecutan inicialización, lectura ni mutación del operador o escrituras directas de Outbox. El rol de plataforma puede leer el estado mínimo y ejecutar la mutación autorizada, pero no consultar directamente el control ni designar. El upgrade de un entorno sin designación conserva cero controles, intentos y auditorías; no arma el piloto.

## Evidencia y límites de pruebas

- La suite del piloto usa conexiones independientes y esperas observadas con `pg_blocking_pids`, además de pruebas de la ventana diaria y el reaper ya existentes. La prueba de parada concurrente observó que el armado confirmó primero, que la suspensión con epoch anterior confirmó después y que un nuevo encolado fue denegado. Ante el lock de control retenido, el port indicó «no confirmado»; liberado el lock, confirmó una suspensión idempotente.
- El agotamiento de reintentos y una indisponibilidad o resultado sin confirmación se verificaron por inyección en el puerto, además de la contención real de PostgreSQL. No se cortó una red física, no se validó el proveedor real, ni se pretende revertir una llamada que ya cruzó la autorización.
- Los 24 casos reales continúan pendientes. Antes de ejecutar cualquiera se requiere autorización separada, infraestructura fuera de producción y verificación de controles aplicables con el adaptador e identidades del entorno real. La instrumentación conserva el límite anterior: la proyección agregada existe, no se probó la entrega de alertas reales ni se diferencian todos los rechazos por causa.

## Regresión integral y decisión

| Control | Fase 04.3 | Fase 04.3.1 |
| --- | ---: | ---: |
| Backend | 1.761 | 1.764/1.764 en 184 suites |
| Frontend | 673 | 673/673 en 109 archivos |
| Estructural | 4 | 4/4 |
| HTTP/PostgreSQL SaaS | 81 | 86/86 en 13 suites |
| PostgreSQL legacy | 75 | 75/75 en 12 suites |

Sin omisiones. Se verificaron ambos esquemas y generación de Prisma, instalación nueva (20 migraciones SaaS y 60 legacy), upgrade poblado 18→19 sin diferencias, tipado, lint y los dos builds. Backend conserva **14 advertencias heredadas y ninguna nueva**. El conjunto SaaS incluye RLS con rol runtime, pool, H1–H4, Pub/Sub emulado y regresiones de JD-01 y AV-03; frontend incluye AV-01/02. La [verificación aislada](../PHASE_04_REPORT.md) mantiene separados resultados de simulación y autorización operativa.

**GO técnico para solicitar autorización del piloto**, no para ejecutarlo; NO-GO vigente para ejecutar con Meta, producción y Fase 05. Se cierran P43-R01/02/03 en el alcance simulado. HEAD permanece en `e384978f`, sin archivos staged, commits nuevos ni push. Se revalidaron hashes de los diez archivos ajenos y las migraciones 00–18, y referencias previas de main y etiquetas.
