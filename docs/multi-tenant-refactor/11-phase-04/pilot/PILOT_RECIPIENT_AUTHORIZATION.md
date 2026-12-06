# Autorización de destinatarios · piloto seco

**Límite funcional:** hasta dos destinos normalizados, consentidos y ligados al tenant, integración, WABA y línea exclusivos. En Fase 04.3 solo se usan identidades y teléfonos sintéticos. No se publica la lista en métricas ni en la interfaz de observación.

La autorización del navegador no basta. La decisión durable debe aplicar tanto al encolado como a la transición que autoriza al worker a contactar al proveedor. La retirada cancela la elegibilidad de los pendientes sin alterar su destinatario ni redirigirlos. El perfil corriente de simulación es distinto del perfil de piloto y no debe omitir este control para el tenant reservado.

La prueba negativa debe cubrir otra pertenencia, otra línea/WABA/integración, valores no canónicos, cambios concurrentes de la lista, trabajo reclamado anteriormente y permisos directos sobre la tabla. Los resultados concretos se registran en el [informe de endurecimiento](PILOT_HARDENING_REPORT.md).

## Evidencia en PostgreSQL

La [migración 17](../../../../backend/prisma/saas/migrations/00000000000017_whatsapp_pilot_safety/migration.sql) incorpora control persistente cerrado por defecto y una validación en la escritura del Outbox para el ámbito del piloto, incluida la transición de despacho. La lista usa hasta dos números canónicos y no redirige trabajos: cambiarla revoca la vigencia e invalida pendientes de la generación anterior. El worker no tiene escritura directa ni acceso a la lista. El rol de plataforma requiere una sesión vigente de administrador y una generación esperada para modificar el control.

La [suite](../../../../backend/src/__tests__/saas/whatsapp-pilot-safety.postgres.test.ts) verifica guardia de destinatarios, aislamiento de otra línea y tenant, rechazo directo, configuración y suspensión dentro del ámbito; no configura contactos reales.

**Pendiente P43-R02:** negar una línea distinta con el piloto ya configurado no acredita la transición desde simulación ordinaria mientras otro proceso establece el nuevo control.

## Actualización de Fase 04.3.1

La designación se coordina con la fila del tenant y la relectura de la autoridad. La configuración queda inmutable; no se reasignan trabajos ni se reinician cuotas por designar de nuevo. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).
