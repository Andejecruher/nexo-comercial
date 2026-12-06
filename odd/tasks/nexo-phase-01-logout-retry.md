# Nexo Comercial — Phase 01.4 residual logout
Branch feature/multi-tenant-saas, base 9ac8466. Previous remediation report: security ledger H3/H4.
Delivery local only, no commits/push, no Phase 02, roughly 400 authored lines; Node/Next, Vitest, Jest/PostgreSQL 16.

## Specs

### S1 — Retry the original revocation without access
> Mantener el acceso local bloqueado.
>
> El mecanismo de reintento debe estar vinculado a la sesión original.
>
> No conservar toda la identidad autenticada únicamente para permitir el reintento.

### S2 — Survive reload and preserve session separation
> Una recarga no debe restaurar automáticamente el acceso a una sesión marcada para cierre.
>
> No guardar refresh tokens ni credenciales sensibles en localStorage o sessionStorage.
>
> No introducir una regresión de H4 para corregir H3.

### S3 — Confirm only observed revocation
> No se pudo confirmar el cierre de sesión. El acceso local está bloqueado. Reintenta para completar la revocación.
>
> Verificar que la segunda solicitud efectivamente llegue al endpoint de revocación.

### S4 — Verify final status without starting Phase 02
> No repetir indefinidamente validaciones que ya sean reproducibles y no estén afectadas por los cambios, pero ejecutar una regresión completa antes de recomendar GO.
>
> No iniciar la Fase 02 sin aprobación explícita.

## Tasks

- [x] T1 · S1–S3 · inline coupled API/client change; RED observed one logout POST and, separately, tenant restoration after a failed storage write; GREEN 20 focused frontend checks and scoped independent recheck; risk items 2 and 4 · no commit.
- [x] T2 · S4 · full offline regression (14/14), independent read-only recheck, six docs and technical GO; no Phase 02 authorization · no commit.

## Log

### L1 — 2026-12-02 · Explicit authorization (verbatim)

# Nexo Comercial — Fase 01.4: Corrección residual de logout y validación final

## 1. Autorización

Se autoriza una intervención focalizada para corregir el hallazgo residual H3 relacionado con el reintento de revocación de sesión desde el frontend.

La Fase 01 permanece en NO-GO hasta verificar esta corrección.

No repetir la auditoría general, reconstruir la autenticación ni ampliar el alcance hacia otros módulos.

## 2. Contexto verificado

- H1 contenido: alta global por invitación deshabilitada.
- H2 corregido: autorización del emisor coordinada transaccionalmente.
- H3 corregido en servidor: logout y renovación concurrente verificados con PostgreSQL real.
- H3 residual: si el primer logout falla, el segundo intento no solicita nuevamente la revocación.
- H4 corroborado y corregido: una renovación tardía no puede sustituir la identidad de otra sesión.
- Cinco migraciones SaaS verificadas desde cero.
- 1711 pruebas backend superadas y 2 omisiones preexistentes.
- 649 pruebas frontend superadas.
- 75 pruebas PostgreSQL legacy superadas.
- 19 pruebas HTTP SaaS superadas.
- Ambos builds, tipado, lint y RLS satisfactorios.
- Dos revisiones independientes sin nuevos hallazgos HIGH o CRITICAL dentro del alcance revisado.
- Escaneo Daybreak no ejecutado por denegación de acceso.
- WhatsApp permanece fuera del perfil SaaS.
- Sin commits ni push.

Consultar prioritariamente:

- docs/multi-tenant-refactor/08-phase-01/SECURITY_REMEDIATION_REPORT.md
- docs/multi-tenant-refactor/08-phase-01/SECURITY_VALIDATION.md
- docs/multi-tenant-refactor/08-phase-01/PHASE_01_REPORT.md
- docs/multi-tenant-refactor/08-phase-01/IMPLEMENTATION_LOG.md
- docs/multi-tenant-refactor/08-phase-01/REMAINING_RISKS.md

## 3. Objetivo

Garantizar que, después de un fallo al cerrar sesión, el usuario pueda solicitar nuevamente la revocación efectiva de la sesión original sin restaurar el acceso local ni permitir que una renovación tardía reactive la identidad anterior.

## 4. Análisis de causa raíz

Inspeccionar específicamente:

- AuthenticationProvider o equivalente.
- Servicio de autenticación.
- Función logout.
- Endpoint de revocación.
- Interceptores HTTP.
- Gestión de cookies.
- Estado de autenticación.
- Identificador estable de sesión.
- Generación o versión del estado de autenticación.
- Almacenamiento local.
- Sincronización entre pestañas.
- Caché.
- Cancelación de solicitudes.
- Pruebas existentes de H3 y H4.

Identificar por qué el primer fallo elimina o invalida el contexto necesario para efectuar un segundo intento.

Reproducir el comportamiento antes de modificarlo mediante una prueba específica.

## 5. Diseño de la corrección

Separar conceptualmente:

1. Estado de acceso local.
2. Estado de revocación remota.

Evaluar estados equivalentes a:

- AUTHENTICATED.
- LOGOUT_PENDING.
- LOGOUT_FAILED.
- SIGNED_OUT.

Adaptar la nomenclatura a la arquitectura existente.

No introducir una nueva máquina de estados si el mecanismo actual puede representar estas garantías de forma más sencilla.

Al solicitar logout:

- Bloquear inmediatamente el acceso local.
- Impedir nuevas operaciones autenticadas de la sesión saliente.
- Invalidar o cancelar renovaciones pendientes.
- Limpiar información empresarial y caché privada.
- Solicitar la revocación de la sesión original.
- Confirmar el cierre definitivo únicamente cuando exista evidencia suficiente de revocación o de que la sesión ya no es válida.

Si la revocación falla:

- Mantener el acceso local bloqueado.
- Informar que la revocación no está confirmada.
- Conservar únicamente un mecanismo seguro de reintento.
- Permitir repetir la solicitud de revocación.
- No restaurar el usuario autenticado.
- No restaurar el contexto tenant.
- No activar una renovación automática.
- No reintentar operaciones comerciales anteriores.

El mecanismo de reintento debe estar vinculado a la sesión original.

Si la autenticación utiliza cookies HttpOnly, evaluar su aprovechamiento sin exponer refresh tokens a JavaScript.

No utilizar un identificador de sesión sin autenticación como autorización suficiente para revocar sesiones arbitrarias.

No guardar refresh tokens ni credenciales sensibles en localStorage o sessionStorage.

No conservar toda la identidad autenticada únicamente para permitir el reintento.

## 6. Protección ante cambios de identidad

Preservar íntegramente las garantías implementadas para H4.

Verificar que una revocación pendiente de una sesión anterior:

- No cierre una sesión nueva.
- No revoque la sesión de otro usuario.
- No sustituya la identidad activa.
- No limpie indiscriminadamente las cookies de una nueva sesión.
- No reactive una sesión anterior.
- No reintente operaciones HTTP con credenciales de otra identidad.
- No contamine el contexto empresarial.

Inspeccionar especialmente las respuestas tardías que contienen Set-Cookie y cualquier cookie compartida entre pestañas.

Si no es posible distinguir de forma segura la sesión pendiente de una sesión nueva, impedir el cambio de identidad hasta resolver la revocación o diseñar una alternativa verificable dentro del alcance aprobado.

No introducir una regresión de H4 para corregir H3.

## 7. Interfaz de usuario

Implementar un estado visible de cierre de sesión pendiente cuando la revocación falle.

Mostrar un mensaje equivalente a:

"No se pudo confirmar el cierre de sesión. El acceso local está bloqueado. Reintenta para completar la revocación."

Incluir una acción funcional de reintento.

Evitar que el usuario interprete un fallo de revocación como un cierre de sesión satisfactorio.

Reutilizar los componentes visuales existentes.

No realizar un rediseño general del frontend.

Evaluar también el comportamiento ante recarga de página, cierre de pestaña y reapertura de la aplicación.

Una recarga no debe restaurar automáticamente el acceso a una sesión marcada para cierre.

## 8. Pruebas obligatorias

Agregar pruebas de reproducción y remediación para:

1. Logout exitoso en el primer intento.
2. Primer logout fallido y segundo logout exitoso.
3. Múltiples fallos consecutivos.
4. Error de red durante logout.
5. Respuesta HTTP 500.
6. Timeout con resultado remoto desconocido.
7. Logout idempotente cuando la sesión ya fue revocada.
8. Reintentos concurrentes de logout.
9. Refresh pendiente durante un logout fallido.
10. Refresh tardío después de solicitar logout.
11. Recarga de página con revocación pendiente.
12. Cambio de identidad con una revocación anterior pendiente.
13. Dos pestañas con la misma identidad.
14. Dos pestañas con contextos tenant diferentes.
15. Respuesta tardía de logout después de un nuevo inicio de sesión.
16. Aislamiento entre sesiones independientes y dispositivos.
17. Ausencia de restauración de información empresarial.
18. Ausencia de almacenamiento inseguro de credenciales.

Verificar que la segunda solicitud efectivamente llegue al endpoint de revocación.

No considerar suficiente una prueba que solamente compruebe cambios visuales.

Reutilizar las pruebas existentes de concurrencia con PostgreSQL real.

Si es necesario modificar el servidor, justificar la necesidad y demostrar que se preservan las garantías anteriores.

## 9. Restricciones

- Mantener H1 contenido.
- Preservar H2 y H4 corregidos.
- Mantener RLS y claves foráneas compuestas.
- No modificar las 60 migraciones legacy.
- No crear nuevas migraciones salvo necesidad técnica demostrada.
- No implementar todavía el verificador de correo.
- No modificar WhatsApp, campañas, líneas, conversaciones o workers.
- No iniciar la Fase 02.
- No acceder a producción.
- No almacenar secretos en logs.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.
- No realizar commits ni push.
- Preservar los cambios locales existentes.

## 10. Validación final

Después de corregir H3 residual, ejecutar:

- Pruebas específicas de logout.
- Regresiones de H1, H2, H3 y H4.
- Prisma validate.
- Generación del cliente Prisma.
- Validación de migraciones SaaS desde cero.
- Tipado backend y frontend.
- Lint backend y frontend.
- Ambos builds.
- Pruebas completas de backend.
- Pruebas completas de frontend.
- Pruebas PostgreSQL legacy con Pub/Sub emulado cuando corresponda.
- Pruebas HTTP SaaS.
- RLS con rol runtime.
- Aislamiento del pool.
- Regresiones de WhatsApp en el perfil correspondiente.

Comparar los resultados con la última línea base verificada.

No repetir indefinidamente validaciones que ya sean reproducibles y no estén afectadas por los cambios, pero ejecutar una regresión completa antes de recomendar GO.

## 11. Revisión independiente

Solicitar una revisión focalizada de solo lectura sobre el diff de la corrección.

Verificar particularmente:

- H3 residual.
- Regresiones de H4.
- Reutilización de credenciales.
- Respuestas tardías.
- Cookies compartidas.
- Restauración indebida de sesión.
- Revocación de una sesión incorrecta.
- Acceso empresarial después de logout.
- Comportamiento ante recargas.

Daybreak denegó previamente el acceso.

No intentar eludir esa restricción ni declarar realizado un escaneo que no se ejecutó.

Documentar el escaneo como no realizado y distinguirlo de las revisiones manuales.

## 12. Documentación

Actualizar:

- SECURITY_REMEDIATION_REPORT.md
- SECURITY_VALIDATION.md
- TEST_RESULTS.md
- REMAINING_RISKS.md
- IMPLEMENTATION_LOG.md
- PHASE_01_REPORT.md

Registrar:

- Causa raíz del H3 residual.
- Solución aplicada.
- Archivos modificados.
- Garantías de reintento.
- Comportamiento ante errores y recargas.
- Interacción con H4.
- Pruebas de reproducción.
- Pruebas de remediación.
- Resultados de regresión.
- Limitaciones.
- Riesgos residuales.
- Estado del escaneo Daybreak.
- Estado final de cada hallazgo.

## 13. Criterios de cierre

Solamente recomendar GO para iniciar la Fase 02 cuando:

- H1 permanezca efectivamente contenido.
- H2 permanezca corregido.
- H3 esté corregido tanto en servidor como en frontend.
- H4 permanezca corregido.
- Un logout fallido pueda reintentarse de forma segura.
- El reintento revoque la sesión original.
- No se restaure el acceso local.
- No se afecten otras sesiones legítimas.
- Las regresiones sean satisfactorias.
- No existan hallazgos HIGH o CRITICAL pendientes en las funcionalidades habilitadas.
- WhatsApp permanezca fuera del perfil SaaS.

Distinguir GO técnico para comenzar la siguiente fase de autorización para un despliegue productivo.

La verificación independiente del correo continúa siendo un requisito para habilitar el registro público.

El escaneo Daybreak no realizado debe permanecer documentado como una limitación de cobertura.

## 14. Instrucción final

Ejecutar la corrección focalizada.

Implementar, probar, revisar y documentar.

No limitarse a elaborar otro plan.

Presentar al finalizar:

1. Causa raíz del H3 residual.
2. Solución implementada.
3. Archivos modificados.
4. Resultado de las pruebas específicas.
5. Resultado de las regresiones.
6. Estado final de H1, H2, H3 y H4.
7. Resultado de la revisión independiente.
8. Riesgos pendientes.
9. Estado de Git.
10. Recomendación GO o NO-GO.

Detenerse después de concluir esta intervención, incluso si el resultado es GO.

No iniciar la Fase 02 sin aprobación explícita.

### L2 · 2026-12-02 · implementation and bounded correction

- Confirmed the original RED: one logout POST across two calls after injecting a 500. Retry uses an exact-session HttpOnly proof with no authority to log in or refresh; the browser journal holds a UUID and status only.
- Independent review of manifest `24d60446a941bf00a677df694d985c9a0c33fb1ee6a697540a4cce0f67127db0` identified a missed case where the pending selector cannot be written and reopening restores tenant data. The added test failed as predicted. Host-only cookie fallback and another pre-refresh check after lock acquisition closed the case. Focused frontend GREEN: 20/20, 4 files.
- Independent recheck of manifest `9730e4a618c99016aebb517bd3b7829bc8be3c64d5ec7c21e97193f0e28b8dd3` verified the fix with no open HIGH or CRITICAL issue in the scoped candidate. If neither client journal can retain state, reload cannot recover the pending selector. No manual browser pass or Daybreak scan.

### L3 · 2026-12-02 · final proof

- Full isolated regression exit 0: all 14 gates, 1711 backend tests with 2 inherited skips, 661 frontend tests, 75 PostgreSQL legacy and 20 HTTP SaaS tests. Both builds/types/lints passed (14 existing backend lint warnings, 0 errors). 60 legacy and 5 SaaS migrations on clean disposable databases, clean SaaS Prisma diff, runtime RLS and pool isolation, and emulated Pub/Sub passed.
- Candidate implementation and test bytes match the independent review. Updated the six requested history and acceptance docs, recommending technical GO only. Native assessment did not isolate prior local changes, so no broader review transaction or receipt. Branch `feature/multi-tenant-saas`, base unchanged, no commits, push, production, Daybreak or Phase 02.
