# Preasignación e integraciones de WhatsApp

**Registrar no es verificar.** El tenant registra recursos que una autoridad de aprovisionamiento de confianza ya preasignó a su empresa. Saber un identificador de Meta no otorga derecho a reservarlo. Una aplicación puede agrupar varias WABA de la misma empresa; cada WABA puede contener varias líneas.

1. La autoridad de aprovisionamiento comprueba la titularidad fuera de la aplicación antes de crear la jerarquía exacta en `saas.whatsapp_asset_claims`: app sin padre → WABA con esa app → teléfono con esa WABA.
2. Una persona con permiso empresarial registra app, WABA y línea por sus IDs. El API no enumera ni escribe preasignaciones.
3. La persona autorizada rota las credenciales de integración. Esto no valida la integración contra Meta ni activa una suscripción o el procesamiento SaaS.

La migración no aprovisiona activos reales. El rol HTTP no recibe acceso al inventario. Para la prueba se utilizan exclusivamente preasignaciones sintéticas en la suite [PostgreSQL](../../../backend/src/__tests__/saas/whatsapp-foundation.postgres.test.ts). No se ofrece cambio de propietario ni borrado por API; el eventual traslado exige un procedimiento explícito de reconciliación y corte, fuera de Fase 02.
