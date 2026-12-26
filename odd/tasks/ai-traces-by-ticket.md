Visor de trazas de IA por ticket — rama `feat/ai-conversation-trace-cut-1`.
Entrega local (`ask-on-risk`); Jest, PostgreSQL y Vitest. Registro: `odd/tasks/ai-traces-by-ticket.md`.

## Specs
S1. «Agregar `AiRun.ticketId` nullable y un índice por tenant, ticket y fecha»; resolver desde los mensajes entrantes del turno, sin bloquear WhatsApp ni reasignar ejecuciones históricas.
S2. «Agregar `GET /tickets/:ticketId/ai-traces`»; paginar y limitar la respuesta al ticket y tenant autorizados, sin exponer payloads de herramientas ni prompts. Sembrar `ai_traces.view` para el owner demo.
S3. «Agregar la pestaña» al detalle `/admin/tickets/[id]`; solo visible con permiso, con carga bajo demanda y sin cambiar el historial de mensajes.
S4. «Probar dos tickets de la misma conversación, runs sin respuesta, históricos inequívocos y ambiguos, intentos entre tenants, acceso sin el permiso adicional y acceso del owner demo». Ejecutar las verificaciones del plan.

## Tasks
T1 — S1; inline; terminado en `adacc45`; riesgo 1 y 5: persistencia y migración; RED/GREEN en `ai-service.resilience`.
T2 — S2; inline; terminado en `adacc45`; riesgo 2: autorización y exposición de datos; RED/GREEN en `ai-trace.postgres` y pruebas HTTP.
T3 — S3; inline; terminado en `b11bfa4`; RED/GREEN en `TicketActivityTabs`.
T4 — S4; inline; verificación ejecutada; resultados y fallos preexistentes en el log.

## Log
L1 — «Visor de trazas de IA por ticket

Implement the plan as specified, it is attached for your reference. Do NOT edit the plan file itself.

To-do's from the plan have already been created. Do not create them again. Mark them as in_progress as you work, starting with the first one. Don't stop until you have completed all the to-dos.»

L2 — La asociación de runs nuevos se conserva como referencia histórica, sin agregar dependencias del ciclo de vida del ticket. Para los runs sin vínculo se verifica cada ID entrante en PostgreSQL antes de paginar; el endpoint no lee payloads de herramientas.
L3 — Migración `20261226010000_00000000000074_add_ai_run_ticket` y seed `core` aplicados en PostgreSQL dev. Verificado el permiso efectivo de `demo/super-admin` en el catálogo, sin asignación al resto de roles por defecto.
L4 — La sesión del owner demo consultó el visor con HTTP 200. Se regeneró Prisma en el volumen compartido de los contenedores y volvieron a estado saludable API y worker.
L5 — La prueba de permisos por tenant reprodujo HTTP 200 incorrecto al simular una concesión solo en otro workspace. El endpoint ahora consulta los roles del tenant activo; la pestaña usa esa misma decisión, asociada al tenant del detalle.
L6 — Pruebas independientes del permiso: 8 Jest y 3 Vitest. La prueba del cambio de empresa confirma que se cancela una solicitud en vuelo y no se muestra su respuesta tardía.
L7 — Backend: `typecheck`, `typecheck:test`, `build` y `lint` pasaron (1 advertencia preexistente); Jest 2100 pasaron, 2 omitidas; integración PostgreSQL 2/2; `migrate status` al día. Frontend: `build`, `lint` (2 advertencias preexistentes) y Vitest 721/721 pasaron; typecheck reporta dos incompatibilidades previas de `CitizenCrmStage` en `CitizenForm.tsx`; el gate estructural falla también en `66d14a9` porque `components/ciudadanos` no tiene sección de ruta homónima. Smoke con sesión nueva de demo: detalle con permiso y endpoint HTTP 200; sesión de prueba cerrada.
L8 — Los cortes de backend y frontend exceden la referencia de 400 líneas al incluir sus pruebas completas. Para deshabilitar el visor se puede revertir el corte de frontend sin tocar las trazas; cualquier corrección de esquema debe seguir la política de migración forward-only.
L9 — La verificación independiente reprodujo el remontaje del historial al retirar `ai_traces.view`. El ajuste conserva el panel de mensajes, cancela la consulta al cerrar el panel de trazas y vuelve a Mensajes si se restablece el acceso. Vitest reprodujo el fallo y después pasó 4/4; Jest de la ruta pasó 12/12, con pruebas nuevas de paginación inválida y errores sin detalles internos. No se modificaron el SQL, el seed ni los permisos. El índice de la migración existente no es concurrente; su impacto en escrituras no se midió.
L10 — Seguimiento: Vitest completo 722/722; build y lint del frontend pasaron; typecheck del frontend reportó únicamente los dos errores previos de `CitizenCrmStage`. Pasaron `typecheck:test` y el lint de la prueba HTTP del backend.
