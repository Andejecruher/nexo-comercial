# Remediación de seguridad · Fases 01.3 y 01.4

**Fase 01.3 (histórico): NO-GO para la Fase 02.** La revocación concurrente se corrigió en el servidor, pero el cliente todavía perdía el contexto de revocación tras un fallo. La Fase 01.4 se registra más abajo. Ninguna ronda autoriza el despliegue ni cambios en WhatsApp.

## Evidencia de partida

En la copia auditada, H1–H3 quedaron corroborados mediante comprobaciones aisladas sobre PostgreSQL real. La revisión previa de H4 se completó con un ensayo determinista del cliente real con un transporte simulado. Los cuatro problemas se trataron como riesgos distintos: verificación de identidad, orden de escritura en la base, revocación de sesión y conservación del contexto del cliente.

Daybreak denegó el acceso para el espacio activo. No se inició ningún análisis en la nube ni se transfirió el repositorio. La validación se mantiene local sobre destinos de prueba desechables.

## Controles incorporados

| ID | Severidad | Control y garantía |
|---|---|---|
| H1 | HIGH · contenido | El alta global devuelve 403 de forma uniforme y se eliminó su función SQL. La aceptación de una identidad existente requiere sesión vigente y prueba confiable vinculada exactamente al correo de la invitación. La prueba no se carga automáticamente ni existe una ruta runtime para escribirla. Es contención, no implementación de un verificador de correo. |
| H2 | HIGH · corregido | La aceptación adquiere primero, en orden fijo, bloqueos de relación que impiden escrituras concurrentes sobre las dependencias de autorización; el último bloqueo de ese conjunto delimita la relectura decisiva en `READ COMMITTED`. Revalida emisor, identidad, tenant, invitación, cuota y capacidad de delegar. Los bloqueos `NOWAIT` devuelven 409 ante contención; un nuevo intento vuelve a autorizar, no restaura una autorización revocada. |
| H3 | HIGH · corregido en servidor; recuperación cliente pendiente | La API revoca por usuario y sesión estables de un JWT firmado, no por el hash rotativo de la cookie. Se admite un JWT expirado únicamente como prueba de enlace para renovar con cookie vigente o revocar esa sesión; no autoriza otras solicitudes. La base ordena revocación y renovación sobre una fila lógica; el endpoint no enmascara los errores de persistencia. |
| H4 | HIGH · corroborado y corregido | El cliente autenticado fija usuario y sesión, vincula la renovación en el servidor y comprueba identidad y generación antes de actualizar el estado o reintentar. Se descartan respuestas de una generación ya cerrada; el selector de tenant conserva un ámbito independiente en cada pestaña. |

La [migración incremental](../../../backend/prisma/saas/migrations/00000000000004_invitation_and_session_security/migration.sql) agrega `verified_email`, mantiene las claves existentes y aplica los controles de aceptación/sesión. Los cambios HTTP y de interfaz están en [identidad](../../../backend/src/saas/identity.ts), [rutas](../../../backend/src/saas/app.ts), [cliente](../../../frontend/features/saas/client.ts) y [recuadro de acceso](../../../frontend/features/saas/workbench.tsx).

### Límites operativos

- Los bloqueos de aceptación son breves pero comparten tablas entre tenants. Si hay escritura concurrente, la operación puede devolver 409 incluso para empresas distintas. No se reintenta automáticamente una aceptación.
- El logout no borra la cookie compartida, para no borrar la de otro inicio de sesión. La cookie de la sesión revocada queda inerte en el servidor hasta que el navegador la sustituya o expire. Las comprobaciones de API posteriores a la confirmación del logout rechazan los access tokens anteriores de esa sesión aunque su tiempo de expiración no haya llegado; no se abortan retroactivamente operaciones ya admitidas.
- La fijación de identidad no sincroniza la selección empresarial entre pestañas ni almacena credenciales en almacenamiento local. Donde no hay Web Locks, el servidor y la fijación de identidad siguen aplicando; la serialización del cliente se limita a esa pestaña.

## Verificación del correo pendiente

El alta pública de identidades globales queda pendiente de una verificación independiente del control del correo. Un token de invitación emitido por una empresa no puede sustituir esa prueba ni acreditar por sí solo ninguna identidad. El diseño posterior deberá vincular la evidencia al correo exacto y al propósito, impedir el consumo repetido, expirar y revocar la prueba con el cambio de correo, limitar su emisión y no revelar innecesariamente si existe una cuenta. No se integra un servicio de correo ni se habilita una ruta nueva de verificación en esta ronda.

## Alcance de las pruebas

Los resultados se registran en [Pruebas](TEST_RESULTS.md). Las comprobaciones ejecutadas con PostgreSQL real incluyen:

- **H1:** alta deshabilitada, rechazo de identidad no verificada sin persistencia parcial, aceptación para una identidad existente con evidencia sintética de fixture, expiración o revocación, consumo único y limitación de escritura para el rol runtime.
- **H2:** el fixture mantiene abierta una escritura de autorización. Durante el conflicto la aceptación responde 409; tras confirmar la suspensión o retirada de asignación o permiso se rechaza el nuevo intento sin crear membresía. Se conservan las pruebas de RLS, relaciones cruzadas y último propietario.
- **H3:** se observaron los dos órdenes posibles de logout y refresh mediante los bloqueos de PostgreSQL. Las pruebas verificaron revocación de una sesión lógica, rechazo tras logout y preservación de otra sesión independiente.
- **H4:** la renovación enlazada no cambia otra sesión, y las pruebas de cliente cubren cambios de identidad o sesión, respuestas tardías y selección empresarial independiente. Son pruebas de cliente con transporte simulado, no una pasada manual en navegador.

## Revisión independiente de la ronda

Dos revisiones ciegas de solo lectura coincidieron en que no quedaban hallazgos HIGH o CRITICAL en los controles H1–H4 del candidato congelado `3c1a00fae2731d53c57ad85481e7378258e5ccac2443909629a32f5f27080645`. Una señaló el siguiente defecto medio en [cliente de sesión](../../../frontend/features/saas/client.ts), verificado además de manera independiente con una respuesta HTTP 500 simulada:

El primer logout informa correctamente el fallo. Como la pestaña ya descartó la credencial de esa sesión, un segundo logout termina sin solicitar revocación. La sesión original podría seguir activa. Esto no reabre la carrera de PostgreSQL ya corregida, pero incumple la recuperación esperada ante fallo de revocación. Está **pendiente**; no se debe presentar la Fase 01 como cerrada.

## Fase 01.4 · Recuperación de la revocación

**Causa raíz:** el cliente borraba la sesión y el ámbito empresarial al salir. Eso era correcto para el acceso local, pero también perdía el selector y el medio de autorización necesarios para volver a invocar la revocación. Con un 500 simulado, dos clics generaban una sola solicitud.

- [Cliente](../../../frontend/features/saas/client.ts), [registro local](../../../frontend/features/saas/logout-state.ts) e [interfaz](../../../frontend/features/saas/workbench.tsx): invalidan la generación y el ámbito de tenant, desmontan el panel privado y conservan solo el UUID y el estado. Si falla el almacenamiento local, una cookie auxiliar del frontend conserva esos mismos datos no sensibles; no es una credencial y el servidor no la acepta como prueba. Ante fallo, incluida desconexión o expiración del tiempo de espera, se mantiene el bloqueo y se muestra un botón de reintento. Solo un 204 confirma la revocación.
- [Rutas](../../../backend/src/saas/app.ts) e [identidad](../../../backend/src/saas/identity.ts): `POST /api/saas/auth/logout/:sessionId` verifica una cookie HttpOnly distinta del refresh, de audiencia exclusiva, limitada a la ruta exacta y al mismo usuario y sesión. Fue necesario agregar esta prueba de revocación para reintentar sin conservar un bearer ni reutilizar la cookie de renovación compartida. La revocación llama a la función SQL existente por par estable usuario/sesión. Una respuesta de logout no escribe cookies: repetir un 204 perdido no borra ni modifica una sesión nueva.
- [Pruebas del cliente](../../../frontend/tests/shared/saas/logout-retry.test.ts), [interfaz](../../../frontend/tests/shared/saas/logout-retry-ui.test.tsx) y [HTTP/PostgreSQL](../../../backend/src/__tests__/saas/security-remediation.postgres.test.ts): verifican que un segundo POST llega al endpoint, idempotencia, dos pestañas, renovación tardía, aislamiento de la nueva sesión y ausencia de credenciales en el almacenamiento del navegador.

**Estado final:** H1 contenido (alta pública aún deshabilitada); H2 y H4 corregidos, sin regresión observada; H3 corregido en servidor y cliente. La revocación estable no requirió cambios de esquema. La [validación independiente](SECURITY_VALIDATION.md) y la [regresión final](TEST_RESULTS.md) respaldan el [GO técnico](PHASE_01_REPORT.md), con los [límites](REMAINING_RISKS.md) indicados.
