# Matriz de validación propuesta · no ejecutada

Los 24 casos están **pendientes**. `L1` usa una línea y una WABA dedicadas; `L2` requiere segunda línea dedicada de la misma WABA; `W2` requiere una segunda WABA de prueba e identidad autorizadas. `SECO` es un ensayo local con fixtures firmados y proveedor ficticio, sin salida hacia Meta. El primer piloto no incluye L2/W2; las regresiones locales entre ámbitos son previas y no sustituyen la validación real de una expansión autorizada.

Registrar caso, versión, ventana UTC, rol, resultado y correlación interna saneada. No guardar cuerpos, teléfonos, secretos, firmas, URLs de medios, ni identificadores externos completos en la evidencia ordinaria. No probar fallas sobre Meta o producción; provocar duplicados, desorden, fallos y carreras en el harness local. Verificar recepción con envío deshabilitado antes de cualquier respuesta autorizada.

| ID | Caso y entorno mínimo | Procedimiento propuesto | Criterio de aceptación |
| --- | --- | --- | --- |
| 01 | Verificación del webhook · SECO → L1 | Probar modo y desafío correctos e incorrectos en local; con permiso, registrar solo el callback de prueba. | HTTPS válido; desafío exacto solo con modo y token válidos; negativo sin persistencia ni secretos en logs. |
| 02 | Validación de firma · SECO → L1 | Comprobar fixture firmado, sin firma y cuerpo alterado en local; observar un POST legítimo del entorno de prueba. | Solo firma válida del cuerpo original supera admisión. |
| 03 | Resolución de app, WABA y línea · L1; L2/W2 para separación real | Correlacionar la aplicación por su callback/credencial, el ID de entrada con la WABA y el Phone Number ID con la línea; usar fixtures de combinación ajena en seco. | Un único ámbito confiable; combinación desconocida o inconsistente no escribe. |
| 04 | Recepción de texto · L1 | Un participante consentido envía un texto sintético desde su dispositivo. | Se registra un evento de texto del tenant, integración y línea esperados. |
| 05 | Persistencia durable · SECO → L1 | En seco detener/reanudar el worker tras confirmar recepción y provocar interrupciones antes/después de commit en el harness; observar una recepción legítima. | No hay éxito antes de commit; el evento confirmado reaparece por sondeo y no se multiplica. |
| 06 | Canonicalización · L1 | Enviar dos mensajes normales del mismo participante en el mismo ámbito. | Misma conversación canónica, vínculos inequívocos y ninguna duplicación de contacto. |
| 07 | Aparición en bandeja · L1 | Abrir bandeja vacía con dos sesiones autorizadas antes del mensaje. | Ambas la actualizan; quien no tiene alcance no obtiene contenido ni invalidación privada. |
| 08 | Respuesta humana · L1 | En ventana válida y armada, enviar una sola respuesta desde la bandeja; fuera de ventana y automatismos, solo negativos en seco. | Solo el operador habilitado y destinatario permitido generan un despacho; se consume presupuesto antes de contactar al proveedor. |
| 09 | Aceptación por Meta · L1 | Correlacionar la respuesta exitosa del caso 08 en el estado durable sin reenviar. | Referencia del proveedor persistida una vez; aceptación no se interpreta como entrega. |
| 10 | Recibo de entrega · L1 | Observar el recibo natural del caso 08 y correlacionarlo a la línea original. | Solo el mensaje y ámbito correctos muestran entrega; no se sintetiza si no llega. |
| 11 | Recibo de lectura · L1 | Leer el mensaje en el dispositivo de prueba con comprobantes de lectura habilitados; observar el evento. | Se actualiza la lectura si llega; no se confunde con recepción/entrega ni se declara éxito por omisión. |
| 12 | Duplicados · SECO L1 | Reproducir dos veces el mismo ID en una fixture local y repetir un recibo. | Una persistencia relevante y un solo efecto; no solicitar reenvíos a Meta. |
| 13 | Eventos tardíos · SECO L1 | Entregar fixtures de estado y mensaje fuera de orden, incluido uno más antiguo recibido tras marcar como leído. | Sin regresar estados, sin alterar orden de historial; el mensaje nuevo en almacenamiento se cuenta como no leído. |
| 14 | Reapertura · L1 | Resolver la conversación de prueba y pedir al participante un nuevo mensaje. | Conserva la conversación canónica y el historial; abre un nuevo ticket activo. |
| 15 | No leídos · L1 | Dos integrantes autorizados; marcar lectura con uno y recibir un nuevo mensaje. | Marcadores por integrante; no cambia la lectura del otro operador. |
| 16 | Recepción multimedia · L1 | Recibir un archivo sintético admitido desde el participante. | Se enlaza al mensaje correcto y se procesa sin registrar contenido o URLs. |
| 17 | Descarga autorizada · L1 | Descargar como actor autorizado; revocar permiso y repetir la petición. | Solo se accede con permiso vigente; se deniega después de revocar y el objeto no es público. |
| 18 | Aislamiento de líneas · SECO L1; L2 y W2 para expansión | En local cruzar fixtures de líneas y tenants; en una expansión autorizada comprobar dos líneas y luego dos WABA con contacto de prueba común. | No se mezclan mensajes, estados, activos ni notificaciones; ningún agente tiene acceso cruzado implícito. |
| 19 | Rechazo de no autorizados · SECO L1 | Intentar encolar un destinatario fuera de lista y simular revocación antes del inicio, sin llamar a Meta. | Denegación en cola y al iniciar tras revocación; contador de llamadas externas permanece en cero. |
| 20 | Desactivación de línea · SECO → L1 | Con envío cerrado, desactivar línea y verificar capacidad; reproducir carrera con trabajo pendiente solo en harness. | No se inicia otro despacho tras la desactivación; pendiente queda retenido/cancelado según estado, sin reactivación implícita. |
| 21 | Rotación de credenciales · SECO → L1 | Ensayar completamente en seco; si se autoriza gestionar el secreto de prueba, aplicar siguiente versión con salida cerrada y verificar rechazo de la anterior. | Solo referencia autorizada activa; revocación no cruza ámbitos, sin valores en evidencia. |
| 22 | Recuperación tras interrupciones · SECO L1 | Interrumpir proceso o aviso Pub/Sub únicamente en el entorno local; conservar PostgreSQL y reanudar. | Sondeo drena lo aceptado, no repite efectos y registra recuperación/latencia. |
| 23 | Resultado ambiguo · SECO L1 | Hacer que el adaptador ficticio alcance el límite o pierda confirmación tras posible aceptación. | `unknown` sin reenvío ni cambio tardío; alerta, suspensión y conciliación conservan evidencia. |
| 24 | Kill-switch · SECO → L1 | Ensayar con trabajo antes/después del inicio; en la etapa autorizada accionar con envío cerrado y comprobar permisos. | Cero inicios nuevos tras la barrera; lo que pudo arribar al proveedor se concilia sin reencolar; rearmado solo por decisión explícita. |

## Actualización de Fase 04.3

Los 24 casos de esta tabla permanecen **sin ejecutar**; pruebas de Fase 04.3 usan PostgreSQL, Pub/Sub emulado y un proveedor sintético. Véase [validación de endurecimiento](PILOT_HARDENING_REPORT.md).

## Actualización de Fase 04.3.1

04.3.1 añadió pruebas locales de instantáneas y operador; no ejecutó ninguno de los 24 procedimientos de esta matriz. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).

## Clasificación operativa · Fase 04.4-A

La tabla siguiente clasifica los mismos 24 IDs, no registra otra ejecución. **04.4-B está bloqueada para tráfico real** mientras falte demostrar la [composición dedicada de solo recepción](PILOT_EXECUTION_RUNBOOK.md). La fase B no hereda permiso de salida ni descarga. Hay casos transversales; un mismo ID puede figurar en más de una categoría.

| Categoría | IDs | Momento y condición |
| --- | --- | --- |
| Preparación y preflight | 01, 02, 03, 05, 19, 20, 21, 22, 23, 24 | Validación en seco y negativa antes de pedir autorización real. El atributo L1 no autoriza invocar Meta desde fixtures ni cuenta como capacidad verificada por este proveedor. |
| Recepción real de texto | 01–07, 14, 15 | Solo en 04.4-B, después del gate y permiso explícito; una línea, sin salida ni multimedia. Los aspectos de L2/W2 del 03 quedan fuera. El 07 y el 15 necesitan dos sesiones o integrantes autorizados, no dos líneas. |
| Despacho real | 08, 09 | Etapa de salida posterior e independiente. El 19 es un caso negativo previo en seco y no un envío real. |
| Recibos | 10, 11, 12, 13 | 10/11 dependen de una respuesta previamente autorizada en la etapa de salida. 12/13 se ensayan con datos sintéticos; no pedir reentregas ni inducir desorden en Meta. |
| Multimedia | 16, 17 | Requiere permiso de procesamiento y descarga aparte. No ejecutar en la primera recepción de texto. |
| Controles operativos | 19, 20, 21, 24 | Evidencia negativa previa en seco. Desactivación, rotación y uso del kill-switch en un entorno real solo en la ventana expresamente autorizada; no rearmar para probar el corte durante recepción. |
| Fallo y recuperación | 05, 12, 13, 22, 23 | Inyecciones de fallos solo en el harness local. El 05 puede observar la persistencia normal de una recepción autorizada, sin provocar fallos en el proveedor. |
| Varias líneas, WABA o tenants | 03 (variantes), 18 | La variante de aislamiento de línea necesita L2; la de WABA, W2; el contraste de dos tenants requiere dos ámbitos SaaS aislados con activos y credenciales autorizados independientemente. Ninguno cabe en un piloto real de una línea; L1 solo cubre la resolución positiva de 03. |

## Actualización de Fase 04.4-B

Los **24 casos reales permanecen sin ejecutar** y no heredan autorización de esta fase. Los casos adicionales ejecutados en simulación para el gateway de solo recepción (GET de desafío, POST autenticado, inicialización sin send, cero despachos, aislamiento y regresiones) se documentan **por separado** en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md), sin mezclarlos con la matriz real. La clasificación operativa de 04.4-A se mantiene; la fase B no reordena ni promueve ningún caso a ejecutado.

## Evidencia de Fase 04.4-B.1

Los 24 casos de este documento conservan estado **NOT RUN (0/24)**. Los 50 casos de la [matriz de aceptación 04.4-B.1](INBOUND_ACCEPTANCE_MATRIX.md) son de simulación y no cambian el estado de ninguna fila real.
