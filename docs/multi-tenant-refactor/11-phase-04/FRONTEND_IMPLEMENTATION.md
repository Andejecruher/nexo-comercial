# Bandeja de atención humana

La bandeja de Fase 03 sigue de sólo consulta si el perfil simulado no está montado. En simulación muestra disponibilidad por conversación y línea, asigna a miembros elegibles, marca lectura, encola texto, distingue despacho y recibos simulados, y descarga adjuntos sólo por la ruta autenticada.

Cambiar empresa, línea o conversación desmonta el contexto anterior, cancela peticiones y cierra esa suscripción. Antes de mostrar un resultado, se valida que sigan vigentes tanto el ámbito de empresa como la instancia de la conversación. El socket lleva sólo invalidaciones y el cliente vuelve a consultar HTTP; no recibe cuerpos ni metadatos confidenciales en eventos. No hay acciones de campañas o IA ni estados que se presenten como entrega real a Meta.

Referencias: [bandeja](../../../frontend/features/saas/conversation-history.tsx) y [regresión de cambio de línea](../../../frontend/tests/shared/saas/conversation-history.test.tsx).
