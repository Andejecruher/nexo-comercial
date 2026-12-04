# Adjuntos entrantes en la simulación de WhatsApp SaaS

La simulación crea una tarea multimedia durable al persistir el mensaje entrante de Fase 03. Solo se consultan archivos de prueba en memoria y sus bytes validados se guardan en PostgreSQL aislado. No se contacta a Meta, no se leen secretos y ningún campo del webhook se usa como URL.

## Camino del adjunto

1. El Inbox y el historial determinan tenant, integración, línea, conversación y mensaje. La tarea utiliza el identificador del archivo como dato opaco, sin permitir alternativas de línea, cuenta o integración.
2. El worker obtiene una concesión de 30 segundos. La habilitación `media` se comprueba antes de buscar el fixture y al confirmar su resultado. Los fixtures se buscan por el ámbito exacto; no se resuelven credenciales reales en esta fase.
3. PostgreSQL comprueba el límite de 1 MiB, la coherencia entre tipo de mensaje, MIME declarado, MIME del fixture y firma de formato, y el SHA-256 cuando aparece en el webhook. Se admiten PNG/JPEG, WebP para stickers, Ogg para audio, MP4 y PDF en la simulación. La comprobación de firma no sustituye la inspección completa de formatos ni el análisis antimalware.
4. Una transacción confirma el adjunto de Fase 03, sus bytes y el evento `attachment_changed`. La clave interna de almacenamiento se genera con el namespace existente de tenant, línea y conversación; nunca se devuelve al cliente. No se crean archivos públicos.

| Estado | Significado |
| --- | --- |
| `pending`, `leased` | El adjunto aún no está disponible. Una ausencia recuperable del fixture tiene hasta cinco intentos. |
| `available` | Los bytes y el adjunto se confirmaron juntos bajo la misma concesión. |
| `failed`, `blocked` | Límite de intentos, validación rechazada o ámbito no autorizado. No se guardan bytes ni se publica un adjunto. |

Una concesión vencida no confirma cambios; otra ejecución puede recuperar la tarea. No se crea un adjunto duplicado si el Inbox repite el mensaje o se repite un worker.

## Acceso

La descarga autenticada exige el permiso explícito `communications.simulation.media.read`, el permiso de historial, una concesión explícita de descarga para esa membresía y línea, una sesión activa y el identificador exacto del mensaje y adjunto. Una lectura vuelve a verificar esas condiciones y la habilitación, aunque la persona tuviera acceso al ver un listado anterior. La descarga tiene una ruta SaaS autenticada, no una URL permanente de proveedor o almacenamiento. No hay habilitación automática ni se convierte un adjunto legacy en un adjunto accesible.

La ruta de simulación, cuando el servidor de pruebas la monta, es
`GET /api/saas/communications/lines/:lineId/conversations/:conversationId/simulation/messages/:messageId/attachments/:attachmentId`.
No usarla para adjuntos cuyo estado visible indique que todavía no están disponibles.
