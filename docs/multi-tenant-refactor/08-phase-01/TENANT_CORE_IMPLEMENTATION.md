# Núcleo SaaS

El [perfil SaaS](../../../backend/src/saas/server.ts) se ejecuta como proceso separado. La [identidad](../../../backend/src/saas/identity.ts) es global; el JWT de acceso se vincula a una sesión persistida, cuya vigencia y estado se comprueban al autenticar. El refresh rota mediante cookie `HttpOnly` y guarda un hash. `password_resets` existe en el modelo; Fase 01 no expone recuperación de contraseña ni envío de correo.

El aprovisionamiento crea y activa la empresa, configuración, marca inicial, roles, propietario y suscripción en una transacción. Deja dos eventos de auditoría correlacionados. Solo el servidor con conexión opcional `nexo_platform` monta el endpoint y la función exige un administrador global activo. No se deriva la administración global del rol empresarial `owner`.

El alta pública por invitación se mantiene deshabilitada. Para una identidad existente, la aceptación exige evidencia confiable del mismo correo y comprueba la autorización del emisor después de adquirir los bloqueos. La [remediación](SECURITY_REMEDIATION_REPORT.md) documenta el flujo y los límites del logout y la renovación.

Los planes de desarrollo `starter`, `business` y `pro` se cargan con [seed de catálogo](../../../backend/prisma/saas/seed-catalog.sql). Los [fixtures de desarrollo](../../../backend/prisma/saas/seed-dev.sql) son independientes y limitados a bases desechables. La autorización combina identidad, membresía, permiso, suscripción y disponibilidad técnica; los límites de contactos y usuarios se comprueban en escrituras de base. No hay facturación ni integraciones reales activadas.
