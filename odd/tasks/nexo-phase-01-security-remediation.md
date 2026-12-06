# Nexo Comercial — Phase 01 security remediation
One authorized remediation round on feature/multi-tenant-saas, base 9ac8466. Inherited ledger: H1–H4, previous frozen manifest 72680c2200e7bb74fd9a13fad9528106046ecc61c06eefd675120b1e34620361.
Scope: local only, no commits or publishing; no external email or WhatsApp. PostgreSQL 16, Prisma 5.22, Jest and Vitest. Delivery: no PR, approximately 400+ authored lines.

## Specs

### S1 — Contain unverified invitation enrollment (H1)
> Deshabilitar temporalmente el alta global mediante invitación hasta disponer de un mecanismo independiente de verificación de correo.
>
> Permitir la incorporación de una identidad existente únicamente cuando su autenticación, control del correo y autorización puedan comprobarse mediante mecanismos confiables.

### S2 — Coordinate authorization changes (H2)
> Diseñar una estrategia de coordinación transaccional que garantice la serialización efectiva entre la aceptación y las operaciones de revocación.
>
> Las pruebas de concurrencia deben utilizar mecanismos deterministas de sincronización cuando sea posible.

### S3 — Revoke a stable session (H3)
> La operación de logout deberá coordinarse transaccionalmente con la renovación.
>
> Mantener logout idempotente sin ocultar fallos reales de persistencia.

### S4 — Prove or fix cross-tab identity replay (H4)
> No asumir que existe una vulnerabilidad sin reproducirla o demostrarla mediante el flujo real de ejecución.
>
> Si se confirma el hallazgo y puede corregirse dentro de los límites de autenticación existentes, implementar la corrección y sus pruebas.

### S5 — Validate and review the scope, then stop
> Ejecutar las pruebas específicas de los hallazgos antes y después de las correcciones.
>
> Después de implementar las correcciones, realizar una segunda revisión adversarial.
>
> No iniciar la Fase 02 aunque el resultado sea GO. La aprobación definitiva corresponde a una revisión posterior.

## Tasks

- [ ] T1 · S1–S3 · bounded protective fix actor · H1 contained, H2 and server H3 verified; client retry open · risk items 1, 2, 4 · no commit.
- [x] T2 · S4 · frozen SaasClient evidence; identity/session guard and regression checks verified · risk items 2, 4 · no commit.
- [x] T3 · S5 · full isolated regressions, independent probes, scoped blind re-judgment and NO-GO report observed · no commit.

## Log

### L1 — 2026-12-01 · Scoped remediation authorization (verbatim)

# Nexo Comercial — Fase 01.3: Corrección de hallazgos de seguridad

## 1. Autorización

Se autoriza explícitamente una ronda acotada de correcciones de seguridad para resolver los tres hallazgos de severidad HIGH confirmados y corroborar el cuarto hallazgo potencial.

La Fase 01 permanece incompleta y el estado continúa siendo NO-GO para iniciar la Fase 02.

No ampliar el alcance hacia WhatsApp, campañas, agentes IA ni nuevos módulos comerciales.

## 2. Contexto verificado

- Rama: feature/multi-tenant-saas.
- Ambos builds superados.
- Tipado y lint corregidos.
- Cuatro migraciones SaaS aplicadas desde cero.
- 24 tablas y modelos nuevos.
- 60 migraciones legacy preservadas.
- 1711 pruebas backend superadas y 2 omitidas.
- 644 pruebas frontend superadas.
- 75 pruebas PostgreSQL legacy superadas.
- 11 pruebas HTTP SaaS superadas.
- RLS verificado utilizando el rol runtime.
- Aislamiento del pool tras rollback verificado.
- WhatsApp fuera del perfil SaaS.
- Sin commits ni push.

Consultar prioritariamente:

- docs/multi-tenant-refactor/08-phase-01/PHASE_01_REPORT.md
- docs/multi-tenant-refactor/08-phase-01/SECURITY_VALIDATION.md
- docs/multi-tenant-refactor/08-phase-01/IMPLEMENTATION_LOG.md
- docs/multi-tenant-refactor/08-phase-01/REMAINING_RISKS.md

Utilizar las referencias y los identificadores reales de los hallazgos documentados.

## 3. Hallazgo 1 — Creación de identidad global sin verificación de correo

### Objetivo

Impedir que una invitación empresarial permita crear o controlar una identidad global sin demostrar de forma independiente el control de su correo electrónico.

### Decisión aprobada

Deshabilitar temporalmente el alta global mediante invitación hasta disponer de un mecanismo independiente de verificación de correo.

### Implementación

- Revisar el flujo completo de creación y aceptación de invitaciones.
- Bloquear en backend la creación de identidades globales mediante invitaciones.
- No confiar en indicadores de verificación proporcionados por el cliente.
- No marcar automáticamente un correo como verificado por aceptar una invitación.
- Permitir la incorporación de una identidad existente únicamente cuando su autenticación, control del correo y autorización puedan comprobarse mediante mecanismos confiables.
- Si actualmente no existe evidencia confiable de verificación del correo, bloquear también los flujos afectados hasta resolver dicha precondición.
- Evitar que una invitación permita establecer o modificar contraseñas de cuentas existentes.
- Evitar la enumeración innecesaria de identidades.
- Adaptar el frontend para informar correctamente sobre las restricciones temporales.

No implementar un sistema completo de correo transaccional durante esta ronda.

Documentar el diseño pendiente para verificación independiente del correo.

### Pruebas obligatorias

- Invitación para correo sin cuenta existente.
- Invitación para identidad no verificada.
- Invitación para identidad verificada.
- Aceptación con una identidad diferente.
- Manipulación del correo mediante payload.
- Token expirado.
- Token revocado.
- Reutilización de token.
- Consumo concurrente de una invitación.
- Ausencia de creación parcial de usuarios o membresías tras un rechazo.

## 4. Hallazgo 2 — Revocación concurrente de autorización

### Objetivo

Garantizar que una invitación privilegiada no pueda aceptarse cuando su emisor haya perdido la autorización necesaria.

### Implementación

Inspeccionar todas las operaciones capaces de modificar la autorización del emisor:

- Suspensión de usuario.
- Suspensión o revocación de membresía.
- Eliminación de roles.
- Modificación de permisos.
- Revocación de roles asignados.
- Suspensión del tenant.
- Revocación de invitaciones.
- Modificaciones de disponibilidad que afecten a la autorización.

Revalidar dentro de una transacción:

- Estado de la invitación.
- Vigencia.
- Identidad receptora.
- Tenant.
- Membresía del emisor.
- Permisos efectivos del emisor.
- Rol que se pretende conceder.
- Capacidad actual del emisor para conceder dicho rol.

Diseñar una estrategia de coordinación transaccional que garantice la serialización efectiva entre la aceptación y las operaciones de revocación.

Evaluar, según el código existente:

- Bloqueos de filas.
- Versionado de autorización.
- Bloqueos transaccionales compartidos por las operaciones afectadas.
- Nivel de aislamiento SERIALIZABLE con manejo de conflictos.
- Combinaciones de los mecanismos anteriores.

Seleccionar el mecanismo más sencillo que proporcione garantías demostrables.

No asumir que una segunda consulta dentro de una transacción elimina automáticamente la condición de carrera.

No bloquear solamente una fila si otras operaciones pueden modificar la autorización mediante filas distintas sin participar en el mismo mecanismo de coordinación.

Definir explícitamente el punto de serialización y el comportamiento esperado cuando la aceptación y la revocación ocurren simultáneamente.

### Pruebas obligatorias

Utilizar PostgreSQL real y concurrencia controlada.

Verificar:

- Revocación confirmada antes de aceptar.
- Revocación concurrente con aceptación.
- Suspensión concurrente de membresía.
- Retirada concurrente de un rol.
- Modificación concurrente de permisos.
- Consumo simultáneo de la misma invitación.
- Intento de conceder un rol superior al autorizado.
- Intento de conceder roles de otro tenant.
- Protección del último propietario.

Las pruebas de concurrencia deben utilizar mecanismos deterministas de sincronización cuando sea posible.

Evitar depender exclusivamente de delays arbitrarios para reproducir las condiciones de carrera.

## 5. Hallazgo 3 — Logout concurrente con rotación del token

### Objetivo

Garantizar que el cierre de sesión revoque efectivamente la sesión lógica aunque exista una renovación concurrente del refresh token.

### Implementación

Auditar:

- RefreshSession.
- Identificadores de sesión.
- Rotación de refresh tokens.
- Generación de JTI.
- Logout.
- Revocación de sesiones.
- Detección de reutilización.
- Cookies y almacenamiento de tokens.
- Transacciones relacionadas.

Evaluar el uso de un identificador estable de sesión o familia de tokens.

Reutilizar las estructuras existentes cuando proporcionen garantías suficientes.

La operación de logout deberá coordinarse transaccionalmente con la renovación.

Impedir que una renovación iniciada antes de la revocación genere una sesión utilizable después de que el logout haya concluido.

Preservar el aislamiento entre sesiones independientes y dispositivos.

No implementar logout global de todos los dispositivos como sustituto de la revocación correcta de una sesión individual.

Definir y documentar el tratamiento de los access tokens emitidos previamente, incluyendo su vigencia residual y los mecanismos existentes de revocación.

No declarar revocación inmediata de access tokens si el sistema no proporciona esa garantía.

Mantener logout idempotente sin ocultar fallos reales de persistencia.

### Pruebas obligatorias

- Logout sin rotación concurrente.
- Renovación seguida de logout.
- Logout seguido de intento de renovación.
- Logout y renovación simultáneos.
- Múltiples renovaciones concurrentes.
- Reutilización de refresh token revocado.
- Logout repetido.
- Revocación de una sesión sin afectar otras sesiones legítimas.
- Rollback durante renovación o revocación.
- Fallo de persistencia durante logout.

## 6. Hallazgo 4 — Posible cambio de identidad entre pestañas

Se autoriza investigar y corroborar el hallazgo potencial.

No asumir que existe una vulnerabilidad sin reproducirla o demostrarla mediante el flujo real de ejecución.

Inspeccionar:

- AuthenticationProvider.
- Interceptores HTTP.
- Renovación automática de tokens.
- Estado global de autenticación.
- Cookies.
- localStorage y sessionStorage.
- BroadcastChannel, si existe.
- Eventos entre pestañas.
- Caché de consultas.
- Selección de tenant.
- Solicitudes pendientes.

Reproducir escenarios en los que:

- Una pestaña inicia una renovación y otra cierra sesión.
- Una pestaña cambia de identidad mientras otra tiene solicitudes pendientes.
- Una respuesta de renovación llega después de iniciar sesión con otro usuario.
- Dos pestañas trabajan con distintos tenants del mismo usuario.
- Una sesión es revocada mientras existen solicitudes pendientes.

Garantizar que una respuesta tardía de autenticación no sustituya una identidad más reciente ni restaure una sesión cerrada.

Considerar una generación o versión del estado de autenticación, validación de identidad y sesión esperadas, cancelación de solicitudes e invalidación de caché.

Distinguir claramente entre cambio de identidad y cambio de tenant.

Si se confirma el hallazgo y puede corregirse dentro de los límites de autenticación existentes, implementar la corrección y sus pruebas.

Si requiere rediseñar la arquitectura de sesiones o ampliar sustancialmente el alcance, documentar el bloqueo antes de continuar.

## 7. Restricciones de implementación

- Mantener la arquitectura multi-tenant aprobada.
- Preservar RLS y las restricciones compuestas.
- No reducir garantías de seguridad para resolver problemas de concurrencia.
- No utilizar any, @ts-ignore o supresiones injustificadas.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.
- No modificar las 60 migraciones legacy.
- Si se requiere una modificación estructural, crear una migración incremental y justificarla.
- No exponer tokens, secretos ni credenciales en logs.
- No acceder a producción.
- No habilitar WhatsApp para tenants SaaS.
- No ejecutar campañas ni envíos reales.
- No realizar commits ni push.
- Preservar los cambios locales existentes.

## 8. Validación obligatoria

Ejecutar las pruebas específicas de los hallazgos antes y después de las correcciones.

Demostrar que las pruebas reproducen el comportamiento inseguro original cuando sea viable.

Después de implementar las correcciones ejecutar:

- Prisma validate.
- Generación del cliente Prisma.
- Validación de migraciones desde cero.
- Tipado backend y frontend.
- Lint backend y frontend.
- Build backend y frontend.
- Pruebas unitarias.
- Pruebas frontend.
- Pruebas PostgreSQL legacy.
- Pruebas HTTP SaaS.
- Pruebas de autenticación.
- Pruebas de invitaciones.
- Pruebas de concurrencia.
- Pruebas de revocación de sesiones.
- Pruebas de aislamiento multi-tenant.
- Pruebas RLS.
- Pruebas de regresión de WhatsApp en su perfil correspondiente.

Utilizar PostgreSQL real para las garantías transaccionales.

No ocultar regresiones mediante modificación arbitraria de las expectativas de las pruebas.

## 9. Revisión independiente

Después de implementar las correcciones, realizar una segunda revisión adversarial.

Si existe disponibilidad de un agente explorador o revisor independiente, utilizarlo en modalidad de solo lectura para inspeccionar las modificaciones.

No bloquear el trabajo por la ausencia de un modelo secundario específico.

Buscar rutas alternativas que reproduzcan los hallazgos o permitan eludir las nuevas restricciones.

Revisar especialmente:

- Escalada de privilegios.
- TOCTOU.
- Deadlocks.
- Reutilización de tokens.
- Revocación parcial.
- Restauración de sesiones.
- Aceptación de invitaciones.
- Separación de identidades.
- Fugas de contexto empresarial.

## 10. Documentación

Actualizar los 14 entregables existentes cuando corresponda, especialmente:

- SECURITY_VALIDATION.md
- REMAINING_RISKS.md
- TEST_RESULTS.md
- IMPLEMENTATION_LOG.md
- PHASE_01_REPORT.md
- API_CONTRACTS.md
- DATABASE_CHANGES.md
- MIGRATION_VALIDATION.md

Crear adicionalmente:

SECURITY_REMEDIATION_REPORT.md

Por cada hallazgo documentar:

- Identificador.
- Severidad.
- Causa raíz.
- Evidencia original.
- Archivos afectados.
- Solución implementada.
- Garantía proporcionada.
- Pruebas de reproducción.
- Pruebas posteriores.
- Limitaciones.
- Riesgos residuales.
- Estado final.

## 11. Criterios de cierre

La Fase 01 únicamente podrá recibir una recomendación GO cuando:

- Los tres hallazgos HIGH confirmados estén corregidos o efectivamente contenidos mediante restricciones verificables.
- El cuarto hallazgo haya sido descartado mediante evidencia o corregido.
- Las condiciones de carrera estén cubiertas mediante pruebas reales.
- No existan nuevas vulnerabilidades críticas o altas dentro del alcance habilitado.
- Las funcionalidades temporalmente deshabilitadas no sean accesibles por rutas alternativas.
- Las regresiones sean satisfactorias.
- Ambos builds, tipado y lint sean satisfactorios.
- RLS y el aislamiento empresarial continúen funcionando.
- WhatsApp permanezca fuera del perfil SaaS.

Distinguir hallazgos corregidos de funcionalidades temporalmente deshabilitadas.

No declarar implementada la verificación independiente del correo si solamente se ha bloqueado el alta por invitación.

## 12. Instrucción final

Ejecutar la ronda de correcciones autorizada.

No limitarse a elaborar un plan.

Corregir, probar, revisar y documentar.

Presentar al finalizar:

1. Estado de cada uno de los cuatro hallazgos.
2. Causas raíz.
3. Soluciones implementadas.
4. Archivos modificados.
5. Migraciones adicionales, si existen.
6. Nuevas pruebas.
7. Evidencia de concurrencia.
8. Resultados completos de regresión.
9. Riesgos residuales.
10. Funcionalidades temporalmente deshabilitadas.
11. Estado de Git.
12. Recomendación final GO o NO-GO.

Detenerse después de completar esta ronda.

No iniciar la Fase 02 aunque el resultado sea GO. La aprobación definitiva corresponde a una revisión posterior.


### L2 — 2026-12-01 · Baseline and H4 reproduction

The previous audited target was recovered from the unchanged source and Engram's previous tracker version. Its recomputed manifest equals the published SHA-256. The actual original SaasClient replayed a POST under a different bearer after another tab replaced the shared cookie while both principals belonged to the same tenant. The deterministic fetch-controlled probe on the immutable source emitted `H4 RED: actual original SaasClient replayed the same scoped write under account B.` H4 is therefore authorized in the same bounded remediation round.

### L3 — 2026-12-02 · Confirmed continuation (verbatim)

# Nexo Comercial — Fase 01.3: Remediación de seguridad

## Autorización explícita

Se autoriza la ronda acotada de correcciones de seguridad solicitada para resolver los tres hallazgos HIGH confirmados y corroborar el cuarto hallazgo potencial.

La Fase 01 continúa incompleta y permanece en estado NO-GO para iniciar la Fase 02.

Trabajar sobre la rama feature/multi-tenant-saas, preservando todos los cambios existentes.

No repetir la auditoría general ni reconstruir el núcleo SaaS.

## 1. Fuentes de referencia

Consultar prioritariamente:

- docs/multi-tenant-refactor/08-phase-01/PHASE_01_REPORT.md
- docs/multi-tenant-refactor/08-phase-01/SECURITY_VALIDATION.md
- docs/multi-tenant-refactor/08-phase-01/REMAINING_RISKS.md
- docs/multi-tenant-refactor/08-phase-01/IMPLEMENTATION_LOG.md
- docs/multi-tenant-refactor/08-phase-01/TEST_RESULTS.md

Utilizar los identificadores reales de los hallazgos y las evidencias documentadas.

## 2. Hallazgo 1 — Alta global mediante invitación

Se aprueba deshabilitar temporalmente la creación de identidades globales mediante invitaciones empresariales hasta disponer de un mecanismo independiente de verificación de correo electrónico.

Implementar las siguientes garantías:

- Bloquear el alta global desde el backend.
- No confiar en indicadores de verificación enviados por el cliente.
- No considerar la aceptación de una invitación como evidencia independiente de control del correo.
- No permitir que una invitación establezca o modifique contraseñas de identidades existentes.
- Permitir incorporar identidades existentes únicamente cuando se pueda demostrar su autenticación y la verificación confiable del correo correspondiente.
- Si esa garantía todavía no existe, bloquear también los flujos afectados.
- Adaptar el frontend para comunicar correctamente la restricción.
- Evitar rutas alternativas que permitan eludir el bloqueo.
- Garantizar que los rechazos no produzcan usuarios, membresías o estados parcialmente persistidos.

No implementar todavía un sistema completo de verificación de correo.

Registrar este hallazgo como contenido mediante una restricción verificable, no como resuelto definitivamente.

## 3. Hallazgo 2 — Revocación concurrente de autorización

Corregir la condición de carrera entre la aceptación de invitaciones privilegiadas y la revocación de permisos de su emisor.

La aceptación debe validar transaccionalmente:

- Estado y vigencia de la invitación.
- Identidad receptora.
- Tenant.
- Membresía activa del emisor.
- Permisos efectivos del emisor.
- Rol que se pretende conceder.
- Capacidad actual del emisor para conceder ese rol.

Identificar todas las operaciones capaces de modificar dichas autorizaciones.

Implementar un mecanismo de coordinación transaccional compartido entre la aceptación y las operaciones de revocación.

Evaluar bloqueos de filas, versionado de autorización, bloqueos transaccionales o aislamiento SERIALIZABLE según la arquitectura existente.

No asumir que repetir una consulta dentro de una transacción elimina la condición de carrera.

Definir el punto de serialización y garantizar que una revocación confirmada antes de dicho punto impida aceptar la invitación privilegiada.

Agregar pruebas deterministas con PostgreSQL real para:

- Revocación previa a la aceptación.
- Revocación concurrente.
- Suspensión de membresía.
- Retirada de roles.
- Modificación de permisos.
- Consumo simultáneo de invitaciones.
- Escalada de privilegios.
- Relaciones cruzadas entre tenants.
- Protección del último propietario.

Revisar posibles deadlocks y establecer un orden consistente de adquisición de bloqueos.

## 4. Hallazgo 3 — Logout concurrente con rotación de tokens

Corregir el cierre de sesión para que revoque efectivamente la sesión lógica aunque exista una renovación concurrente del refresh token.

Evaluar y reutilizar, cuando sea posible:

- Identificador estable de sesión.
- Familia de refresh tokens.
- Identificadores JTI.
- Estados de revocación.
- Mecanismos actuales de rotación.

Garantizar que:

- Una sesión revocada no pueda renovarse.
- Una renovación concurrente no restaure una sesión cerrada.
- El logout no informe éxito cuando la revocación haya fallado.
- El logout sea idempotente.
- No se afecten otras sesiones legítimas del mismo usuario.
- Los fallos transaccionales no produzcan estados inconsistentes.

Documentar explícitamente el comportamiento de los access tokens emitidos antes del logout y su vigencia residual.

No afirmar que existe revocación inmediata de access tokens si el mecanismo implementado no proporciona dicha garantía.

Agregar pruebas unitarias y de integración con concurrencia controlada para ambos órdenes de ejecución: refresh antes del logout y logout antes del refresh.

## 5. Hallazgo 4 — Cambio de identidad entre pestañas

Se autoriza corroborar el posible hallazgo HIGH relacionado con la renovación de sesiones entre pestañas.

Inspeccionar:

- Proveedor de autenticación.
- Interceptores HTTP.
- Renovación automática.
- Cookies.
- Almacenamiento local.
- Sincronización entre pestañas.
- Caché.
- Solicitudes pendientes.
- Selección de empresa.

Reproducir escenarios de:

- Logout mientras otra pestaña renueva.
- Cambio de usuario durante una renovación.
- Respuestas tardías de una sesión anterior.
- Inicio de sesión con otra identidad.
- Distintos tenants del mismo usuario en pestañas independientes.

Garantizar que las respuestas tardías no puedan sustituir la identidad actual, restaurar sesiones revocadas ni contaminar el contexto empresarial.

Si el hallazgo se confirma, se autoriza corregirlo dentro de esta misma ronda, siempre que no requiera una modificación arquitectónica sustancial.

Si se descarta, proporcionar evidencia reproducible.

## 6. Restricciones

- No iniciar la Fase 02.
- No habilitar WhatsApp para el perfil SaaS.
- No modificar campañas, conversaciones, batching, workers ni agentes IA fuera de necesidades justificadas de compatibilidad.
- No modificar las 60 migraciones legacy.
- Si se requieren cambios estructurales, crear migraciones incrementales.
- Preservar RLS y claves foráneas compuestas.
- No reducir restricciones de seguridad para solucionar condiciones de carrera.
- No utilizar supresiones injustificadas de TypeScript o ESLint.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.
- No acceder a producción.
- No enviar mensajes reales de WhatsApp.
- No realizar commits ni push.
- No sobrescribir cambios locales.

## 7. Validaciones

Ejecutar pruebas específicas de reproducción y remediación de cada hallazgo.

Después de aplicar las correcciones, ejecutar:

- Prisma validate.
- Generación del cliente Prisma.
- Migraciones desde una base vacía.
- Tipado backend y frontend.
- Lint backend y frontend.
- Ambos builds.
- Pruebas completas de backend.
- Pruebas completas de frontend.
- Pruebas PostgreSQL legacy.
- Pruebas HTTP SaaS.
- Pruebas de autenticación.
- Pruebas de invitaciones.
- Pruebas de concurrencia.
- Pruebas de revocación de sesiones.
- Pruebas RLS con rol runtime.
- Aislamiento del pool.
- Regresiones de WhatsApp en el perfil correspondiente.

Utilizar PostgreSQL real para demostrar las garantías de concurrencia.

Comparar los resultados contra la línea base más reciente:

- 1711 pruebas backend superadas y 2 omitidas.
- 644 pruebas frontend superadas.
- 75 pruebas PostgreSQL legacy superadas.
- 11 pruebas HTTP SaaS superadas.

Justificar cualquier prueba omitida o modificada.

## 8. Revisión independiente

Realizar una segunda revisión de seguridad después de implementar las correcciones.

Utilizar un agente independiente de solo lectura si está disponible.

Si un modelo secundario no está disponible, utilizar otro modelo compatible o realizar la revisión mediante el agente principal.

Buscar especialmente:

- Rutas alternativas de escalada de privilegios.
- Condiciones TOCTOU.
- Revocaciones parciales.
- Deadlocks.
- Restauración de sesiones.
- Reutilización de tokens.
- Cambio indebido de identidad.
- Acceso cruzado entre tenants.

No detenerse por decisiones operativas menores que estén dentro del alcance autorizado.

## 9. Entregables

Actualizar la documentación de la Fase 01 y generar:

docs/multi-tenant-refactor/08-phase-01/SECURITY_REMEDIATION_REPORT.md

Por cada hallazgo documentar:

- Identificador.
- Severidad.
- Causa raíz.
- Solución implementada.
- Archivos modificados.
- Garantías proporcionadas.
- Pruebas ejecutadas.
- Resultados.
- Limitaciones.
- Riesgos residuales.
- Estado final: corregido, contenido, descartado o pendiente.

Registrar la verificación independiente del correo como requisito pendiente para habilitar el alta pública de identidades globales.

## 10. Criterios de cierre

Solamente recomendar GO para iniciar la Fase 02 cuando:

- Los tres hallazgos confirmados estén corregidos o efectivamente contenidos.
- El cuarto hallazgo esté corregido o descartado mediante evidencia.
- No existan nuevas vulnerabilidades HIGH o CRITICAL en las funcionalidades habilitadas.
- Las pruebas de concurrencia sean satisfactorias.
- RLS y el aislamiento empresarial continúen funcionando.
- Las regresiones sean satisfactorias.
- Ambos builds sean satisfactorios.
- WhatsApp permanezca fuera del perfil SaaS.

## Instrucción final

Queda autorizada la implementación de esta ronda acotada de remediación.

Implementar, probar, revisar y documentar.

No limitarse a elaborar otro plan.

Al finalizar, presentar una recomendación GO o NO-GO respaldada por evidencia verificable.

Incluso si el resultado es GO, detenerse antes de iniciar la Fase 02 y esperar su aprobación explícita.

Daybreak access check returned denied for the current workspace; no scan was launched or source sent. The interrupted actor left tests but no source fix. Resumed only the defensive implementation and post-change verification, using the authorized scope.


### L4 — 2026-12-02 · Bounded round complete; NO-GO

Applied migration 00000000000004 and scoped Node/Next controls; no legacy changes. Corrected candidate manifest 3c1a00fae2731d53c57ad85481e7378258e5ccac2443909629a32f5f27080645. Full runner exit 0 on 14 checks: 1711 backend (2 pre-existing skips); 649 frontend; 75 PostgreSQL legacy; 19 PostgreSQL HTTP SaaS; both builds, lint and typechecking, 60 legacy and five SaaS migrations, runtime SQL and isolation. Dual independent read-only re-judgment found no HIGH/CRITICAL remaining in those controls. One medium client retry issue was independently demonstrated using a synthetic HTTP 500: first logout reports failure and repeat performs no revocation request. Server H3 race is corrected but the client recovery guarantee is not complete. See SECURITY_REMEDIATION_REPORT.md. No second correction round; the phase remains NO-GO; no commit, push, external scan or Phase 02.
