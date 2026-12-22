# W2-B4 · Design Gate — External Effects & Uncertainty

**Alcance:** solo B4.0–B4.4 (diseño y evidencia). No se autoriza implementación funcional, migraciones ni cambios de código. B4.5, B4.6 y B5–B8 permanecen bloqueados.

## 1. Gate B2/B3 (B4.0)

Evidencia vigente:

| Garantía | Archivo / función | Prueba | Resultado |
|---|---|---|---|
| Claim único Outbox/Inbox | `outbox-processor.service.ts`, `inbox-processor.service.ts` | PG real (`outbox-processor`, `inbox-processor`) | OK |
| Escritura tardía éxito/fallo | servicios B2 | PG + unit | OK |
| Renovación/liberación obsoleta | `renew*Claim` | unit/PG | OK |
| Escrituras relacionadas | outbox/inbox/media/campaigns | tests enfocados | OK |
| Aislamiento multi-tenant | extensión Prisma + SQL raw | `tenant-isolation.postgres.test.ts` | OK |
| `attempts` monotónico campañas/media | `campaign-worker.service.ts`, `message-media.service.ts` | inspección + tests | OK |
| claimToken bulk/export | migración 65 + workers | tests unit/PG | OK |
| Instalación limpia / actualización | migraciones 66 | laboratorio aislado | OK |
| Compatibilidad/rollback | `W2_B2_OWNERSHIP_MATRIX.md` | documentado | pendiente de ensayo B4 |

No se detectaron vulnerabilidades de ownership ni condiciones ABA en el código efectivo.

## 2. Inventario de efectos externos (B4.1)

Principales efectos:

- WhatsApp saliente: `outbox-processor.service.ts` (`sendAndCheckpoint`, `processItem`), `campaign-worker.service.ts` (`send`), posibles envíos directos por `WhatsAppProvider`.
- Correo: `email.service.ts`, `mailtrap-email.provider.ts`.
- LLM: `ai/` (AIService, orchestrator, tool runner).
- Herramientas IA: `ai/tools/*`, incluidas escrituras externas potenciales.
- GCS/Drive: `gcs-media-storage.ts`, `google-drive-file-storage.provider.ts`, `export-processor.service.ts`.
- Multimedia: `message-media.service.ts`.
- Pub/Sub: `ai-stream-pubsub.service.ts`, realtime.
- Cloud Tasks: `cloud-tasks-dispatcher.service.ts`, dispatchers.
- Bulk: `bulk-action-worker.service.ts`.
- Exportaciones: `export-processor.service.ts`.

Cada efecto debe clasificarse por tenant, identificador durable, claim, token/generación, timeout, retry, idempotencia real del proveedor y riesgo de duplicidad. Las capacidades de idempotencia no documentadas por el proveedor se tratan como desconocidas.

## 3. Clasificación de resultados (B4.2)

Categorías propuestas:

- Éxito confirmado.
- Fallo recuperable confirmado.
- Fallo permanente confirmado.
- Resultado externo incierto.
- Operación no iniciada.
- Pérdida de ownership.

Un timeout o HTTP 5xx no implica fallo confirmado. Un `AbortController` no garantiza cancelación del efecto ya recibido por el proveedor. La clasificación debe distinguir fallos antes/durante/después de enviar, recepción de respuesta, persistencia y pérdida de ownership.

## 4. WhatsApp (B4.2)

- Outbox usa `wamid` como identificador externo cuando está disponible.
- Campañas usan `messageId` del recipient y webhooks de estado.
- La ausencia de webhook no demuestra que el mensaje no fue enviado.
- La pérdida de respuesta HTTP con aceptación previa del proveedor se clasifica como incierta.
- Reenvíos ciegos de mensajes inciertos deben evitarse; se requiere reconciliación por `wamid`/webhook/evidencia durable.
- Multi-tenant y aislamiento por línea de comunicación deben conservarse.

## 5. IA y herramientas (B4.2)

- LLM sin efectos: reintentable con presupuesto.
- Herramientas de lectura: reintentables.
- Herramientas de escritura sin idempotencia: no repetir automáticamente si el resultado es incierto.
- Herramientas con costo: presupuestos configurables, sin límites definitivos sin evidencia.
- Herramientas con idempotencia: repetibles con clave estable.

## 6. GCS, Drive y exportaciones (B4.2)

- Objetos deterministas por tenant/trabajo/intento.
- Riesgo de sobrescritura y artefactos huérfanos si se pierde ownership.
- No eliminar automáticamente un objeto sin demostrar tenant + intento.
- Reconciliación de artefactos existentes y cleanup seguro de huérfanos.

## 7. Pub/Sub y Cloud Tasks (B4.2)

Resultados HTTP objetivo:

| Resultado | Significado | Recuperación |
|---|---|---|
| `processed` | trabajo confirmado | no reintento |
| `noop` | trabajo no adquirido o ya cerrado | no reintento ciego |
| `not_found` | no existe trabajo durable | no reintento |
| 2xx | Cloud Tasks considera entregado | reconciliación durable si el estado es incierto |
| 4xx | error de request | no reintento automático salvo corrección |
| 5xx | error recuperable | reintento con riesgo de duplicidad a evaluar |

El error manejado de media que actualmente puede convertirse en `noop` requiere revisión de política en B4.5.

## 8. Persistencia durable (B4.3)

Priorizar reutilización de Inbox/Outbox, estados existentes, metadatos e identificadores durables. No usar memoria local como única fuente de verdad. Cualquier cambio de esquema debe justificarse con modelo, campos, tipos, nullability, defaults, índices, compatibilidad histórica, impacto multi-tenant, migración y rollback. No crear migración en esta fase.

## 9. Reconciliación (B4.3)

Debe ser durable, idempotente, tenant-aware, compatible con fencing, acotada, observable y recuperable tras reinicio. Considerar consulta al proveedor, webhooks, identificadores externos, precondiciones, deduplicación, revisión humana y escalamiento. Evitar polling agresivo.

## 10. Observabilidad (B4.3)

Eventos/métricas para efectos confirmados, fallos recuperables/permanentes, inciertos, ownership perdido, reconciliaciones, reintentos evitados, posibles duplicidades, artefactos huérfanos y antigüedad. Conservar correlationId/tenantId/identificadores operativos; no registrar contenido sensible.

## 11. Fault injection (B4.3)

Plan de 20 escenarios definido en la autorización B4. Para cada uno: estado inicial, punto de inyección, comportamiento esperado, estado durable, efectos permitidos/prohibidos y método de verificación. Proveedores simulados y PostgreSQL real; sin credenciales reales.

## 12. Implementation Gate (B4.4)

Bloques propuestos para B4.5/B4.6:

1. Gate y evidencia B2/B3 (completado).
2. Inventario y clasificación (documentado).
3. Política WhatsApp (diseño).
4. Política IA/herramientas (diseño).
5. Política GCS/Drive/exportaciones (diseño).
6. Política Pub/Sub/Cloud Tasks (diseño).
7. Persistencia durable (diseño, migración solo si se aprueba).
8. Reconciliación (diseño).
9. Observabilidad (diseño).
10. Fault injection (pruebas).
11. Implementación incremental (requiere autorización).

Decisiones pendientes de aprobación del usuario: semántica de incertidumbre, reenvío de mensajes, revisión humana, presupuestos de retry IA, políticas de cleanup de artefactos, contratos HTTP y cualquier migración.

## 13. Restricciones

No se autorizan cambios funcionales, migraciones, estados nuevos, contratos HTTP, dependencias, Redis/brokers, cron, infraestructura real, despliegues, commits ni push. Se permite solo documentación y pruebas de verificación focalizadas.

## 14. Reporte de cierre B4.0–B4.4

- Resumen ejecutivo: diseño gate completado sin cambios funcionales.
- Gate B2/B3: evidencia verificada.
- Inventario: actualizado a nivel diseño.
- Clasificación: definida.
- Políticas: propuestas por proveedor.
- Matriz HTTP: definida.
- Persistencia: diseño sin migración.
- Reconciliación: diseño.
- Decisiones pendientes: identificadas.
- Riesgos residuales: efectos externos inciertos y compatibilidad entre versiones.

Detener y solicitar autorización explícita para B4.5.
