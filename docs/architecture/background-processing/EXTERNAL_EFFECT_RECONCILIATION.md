# Reconciliación de efectos externos

La reconciliación debe ser durable, idempotente, tenant-aware, compatible con fencing, acotada, observable y recuperable tras reinicio.

Considera consulta al proveedor, webhooks, identificadores externos, precondiciones, deduplicación, revisión humana y escalamiento. Evitar polling agresivo.

Ver `W2_B4_DESIGN_GATE.md` secciones 8 y 9. Persistencia durable y máquina de estados: `W2_B4_PERSISTENCE_GATE.md` y `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md`.
## B4-R2

Outbox y campañas WhatsApp distinguen resultados inciertos y no reenvían automáticamente. Ver `W2_B4_R2_WHATSAPP_VALIDATION.md`.

## B4-R5

Reconciliación de media, exportaciones, GCS y Google Drive documentada: separación creación física / confirmación proveedor / publicación de referencia oficial / identificación de huérfanos; no cleanup destructivo; fencing por tenant+claim; path determinista como referencia durable. Ver `W2_B4_R5_ARTIFACT_SAFETY_VALIDATION.md` §5.
