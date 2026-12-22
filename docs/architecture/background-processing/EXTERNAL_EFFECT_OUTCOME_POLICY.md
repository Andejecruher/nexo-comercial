# Política de resultados de efectos externos

Define las categorías: éxito confirmado, fallo recuperable confirmado, fallo permanente confirmado, resultado externo incierto, operación no iniciada y pérdida de ownership.

Un timeout, HTTP 5xx o pérdida de respuesta no implican automáticamente fallo confirmado. La clasificación debe basarse en evidencia durable y del proveedor, no en supuestos.

Ver `W2_B4_DESIGN_GATE.md` secciones 3 y 4. Persistencia y recuperación durable: `W2_B4_PERSISTENCE_GATE.md` y `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md`.
## B4-R2

Outbox y campañas WhatsApp distinguen resultados inciertos y no reenvían automáticamente. Ver `W2_B4_R2_WHATSAPP_VALIDATION.md`.

## B4-R4

Herramientas IA clasificadas por efecto (`ToolEffectClass`) con política conservadora por defecto. Escrituras no idempotentes/desconocidas con fallo de transporte se marcan `UNCERTAIN_EXTERNAL_EFFECT` en `AiToolCall` y no se reejecutan automáticamente. Presupuestos de retry coordinados por clase (LLM 2, lecturas 2, escrituras idempotentes 1, no idempotentes/desconocidas 0). Ver `W2_B4_R4_AI_EXECUTION_VALIDATION.md`.
