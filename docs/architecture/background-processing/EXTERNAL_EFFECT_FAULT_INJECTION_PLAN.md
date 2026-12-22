# Plan de fault injection — efectos externos

Incluye 20 escenarios definidos en la autorización B4, con estado inicial, punto de inyección, comportamiento esperado, estado durable, efectos permitidos/prohibidos y método de verificación.

Proveedores simulados y PostgreSQL real; sin credenciales reales. No ejecutar cambios funcionales hasta autorización B4.5.

Ver `W2_B4_DESIGN_GATE.md` sección 11. Escenarios 5, 13, 18 y 21 detallados en `EXTERNAL_EFFECT_PERSISTENCE_MATRIX.md` §14 y `W2_B4_PERSISTENCE_GATE.md` §13.
## B4-R2

Outbox y campañas WhatsApp distinguen resultados inciertos y no reenvían automáticamente. Ver `W2_B4_R2_WHATSAPP_VALIDATION.md`.

## B4-R4

Escenarios AI1–AI22 documentados con evidencia en `W2_B4_R4_AI_EXECUTION_VALIDATION.md`. Proveedores simulados, PostgreSQL real para atomicidad. Sin credenciales reales.

## B4-R5

Escenarios S1–S20 (identidad de artefacto, sobrescritura, lease, propietario obsoleto, cross-tenant, compatibilidad, cleanup candidatos) documentados con evidencia en `W2_B4_R5_ARTIFACT_SAFETY_VALIDATION.md` §6. Proveedores simulados (GCS/Drive/Meta), PostgreSQL real. Sin credenciales reales ni objetos reales.
