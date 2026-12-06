# Riesgos de disponibilidad del piloto

**Decisión:** AV-03 impide exponer el webhook hasta demostrar admisión acotada y durable. AV-01 y AV-02 pueden aceptarse únicamente en un piloto pequeño, atendido y con pausas obligatorias. Ninguna de las tres condiciones habilita Fase 05 ni producción.

Son los tres avisos de [Fase 04.1](../SECURITY_VALIDATION.md#revisión-adversarial--fase-041). Las probabilidades son estimaciones cualitativas condicionadas al escenario, no frecuencia observada en uso real. Las pruebas propuestas se ejecutan en una red local y con fixtures propios antes de cualquier exposición.

## AV-01 · Bandeja vacía tras fallar la revalidación

| Campo | Evaluación |
| --- | --- |
| Descripción y efecto | Si la primera lectura de autorización falla tras una interrupción de WebSocket, se ocultan las líneas y puede quedar la bandeja vacía hasta recargar. La consecuencia es retraso de atención, no pérdida del evento. |
| Causa raíz y componente | En [historial SaaS](../../../../frontend/features/saas/conversation-history.tsx#L611), el cambio de revisión limpia la respuesta anterior; sin línea activa el efecto no reanuda la suscripción. |
| Probabilidad y reproducción | Media si coinciden una interrupción de WebSocket y un fallo transitorio de red o del GET al cargar líneas. En local, simular ambos y comprobar que no reaparecen resultados anteriores. |
| Recuperación y mitigación | Cierre seguro ya presente. Pausar respuestas, recargar y reautenticar con el mismo ámbito; verificar acceso, cargar de nuevo la lista y corroborar el mensaje durable. Si no se recupera, suspender. Antes de operación desatendida, implementar revalidación automática acotada, sin reusar datos previos. |
| Datos, duplicación y acceso cruzado | No altera datos persistidos ni inicia envíos; no se observó restauración de resúmenes privados. Una respuesta repetida por decisión humana es un riesgo operativo: no enviar de nuevo sin comprobar el historial y estado durable. |
| Campañas | No hay ruta de campañas en esta fase. No es bloqueo intrínseco para Fase 05 por sí solo si la operación no depende de esta vista; sí bloquea usarla como único mecanismo de seguimiento desatendido. |
| Piloto y clasificación | Residual aceptable con operador presente y recuperación autenticada comprobada; bloqueante para producción si esta es la bandeja principal y no existe recuperación operativa equivalente. |

## AV-02 · Seguimiento de despacho detenido tras fallo HTTP

| Campo | Evaluación |
| --- | --- |
| Descripción y efecto | La página puede quedar sin seguimiento visible de un envío pendiente aunque el recuperador cambie su estado durable. No equivale a un rechazo. |
| Causa raíz y componente | En [historial SaaS](../../../../frontend/features/saas/conversation-history.tsx#L185), el siguiente sondeo se agenda si la respuesta actual incluye un trabajo activo; un GET fallido no trae ese valor. |
| Probabilidad y reproducción | Media en una sesión con falla breve de API mientras existe un despacho activo. En local, hacer fallar una lectura de prueba y cambiar el estado en el recuperador; comprobar qué se ve sin otro evento y qué se recupera al recargar. |
| Recuperación y mitigación | Una invalidación o recarga autenticada recupera la vista. Pausar el envío y usar consulta operativa con permisos de solo lectura en el ámbito del piloto; solo el estado durable y la evidencia autorizada del proveedor permiten conciliar. Un `unknown` nunca se reencola. |
| Datos, duplicación y acceso cruzado | No pierde registros ni duplica desde el código de la vista. Sí aumenta el riesgo humano de duplicación si se confunde ausencia de información con rechazo. No amplía permisos; no autorizar una consulta global como alternativa. |
| Campañas | Bloqueante para Fase 05 si no existe una fuente automatizada y autorizada de estados, alertas y conciliación que no dependa del navegador. |
| Piloto y clasificación | Residual aceptable solo con monitor durable independiente, una persona controlando el envío y parada inmediata ante `unknown`. Bloqueante para producción sin telemetría y conciliación independientes. |

## AV-03 · Admisión HTTP sin el presupuesto probado de los workers

| Campo | Evaluación |
| --- | --- |
| Descripción y efecto | Ante bloqueo, saturación o desconexión de PostgreSQL, la ruta puede esperar recursos durante más tiempo que el probado para workers. Si no se confirma la persistencia, no se puede declarar recibido el evento. |
| Causa raíz y componente | El [Inbox](../../../../backend/src/saas/whatsapp-events/inbox.ts#L22) consulta directamente a Prisma; no usa los límites de [worker-db](../../../../backend/src/saas/whatsapp-events/worker-db.ts#L4). [Ingreso](../../../../backend/src/saas/whatsapp-events/ingress.ts#L163) espera el commit antes de responder a una entrega válida; el aviso al broker no es requisito para el acuse. |
| Probabilidad y reproducción | Baja en un entorno sano y pequeño; alta si se da el escenario de saturación o bloqueo. En PostgreSQL privado, ocupar el pool, mantener una espera de lock, interrumpir la conexión y simular pérdida de la respuesta tras un commit durable. No usar Meta, red pública ni datos reales para estas pruebas. |
| Recuperación y mitigación | No se cambió el código en el checkpoint. No usar solo un temporizador HTTP: exigir límite de conexiones y cola, presupuesto de admisión más tiempo de transacción, cancelación efectiva de la consulta/sesión y evidencia contra PostgreSQL local. No confirmar sin commit; la repetición de la entrega debe ser estable e idempotente. |
| Datos, duplicación y acceso cruzado | Los eventos ya confirmados deben mantenerse; existe riesgo de pérdida de eventos todavía no confirmados si termina la ventana de entrega o no hay recuperación. Reentregas o acuse perdido podrían duplicar procesamiento solo si falla la clave de idempotencia o la recuperación; probar commit/no commit y una única fila durable. La saturación no concede acceso; recursos compartidos podrían degradar la disponibilidad de otros tenants. |
| Campañas | Bloqueante para Fase 05 y producción real: el atraso o pérdida de recibos sesga el seguimiento y hace peligrosa una decisión de reenvío. |
| Piloto y clasificación | Bloqueante para el piloto real. No abrir HTTP externo hasta demostrar el presupuesto, liberación del pool, ausencia de éxito prematuro, recuperación deduplicada y aislamiento. |

AV-03 se aborda en la futura composición de piloto, sin alterar retrospectivamente el candidato de simulación ni atribuirle una prueba de partición de red. Si falla alguna aceptación, el piloto permanece suspendido. Véanse los [controles](PILOT_SECURITY_REQUIREMENTS.md) y la [recuperación](PILOT_ROLLBACK_PLAN.md).

## Fase 04.3 · AV-01 y AV-02 en simulación

Ambas recuperaciones ya se verificaron de forma aislada con cliente y proveedor simulados. La [vista SaaS](../../../../frontend/features/saas/conversation-history.tsx#L83) gestiona un presupuesto acotado de relecturas transitorias; una denegación de acceso no se reintenta automáticamente. Agotado el presupuesto, la operación explícita de recuperación solo repite un GET autorizado. Descarta la respuesta y el temporizador si cambia el ámbito.

En la [prueba de frontend](../../../../frontend/tests/shared/saas/conversation-history.test.tsx#L358) se observaron: bandeja oculta durante un 503 posterior a la pérdida del socket, recuperación con autorización, 403 sin reintentos, agotamiento acotado, y 503 durante un envío pendiente seguido de `unknown`. Sin lectura autorizada y vigente no se habilita otro POST, aun al forzar un submit local. No equivale a una consulta global de estados ni sustituye los controles durables.

## Actualización de Fase 04.3.1

04.3.1 endurece el control del piloto, no la conexión a Meta. AV-01–03 siguen cubiertas por las regresiones de sus componentes simulados. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).
