# Nexo Comercial — Fase 04.4-B.1-R: Final Acceptance
Base: `23747b93cedb18585495b20d84c5bacd2fe17c3d`; branch `feature/whatsapp-controlled-pilot`.
Starting candidate: 62-path manifest `c0e289378a641286296fd55c31145953162256fd73115ee5109fd427ea8433d2`; no staged paths.

## Specs

- S1. “Comprobar la integridad del manifiesto y los 62 hashes registrados.” “No afirmar que el candidato es idéntico sin evidencia.” “Preservar los archivos ambiguos y los cambios preexistentes.”
- S2. “Ejecutar específicamente el escenario de commit incierto a través del puerto y gateway receive-only.” “Utilizar PostgreSQL real y tráfico local autenticado.” “No considerar suficiente un mock que lance una excepción antes del commit.”
- S3. “Ejecutar específicamente una invocación directa del worker de despacho bajo el perfil receive-only.” “No limitarse a demostrar que el worker no se inicializa automáticamente.” “No habilitar send.” “No ampliar los privilegios de nexo_receive.” “No reclasificar automáticamente el caso como NOT APPLICABLE.”
- S4. “Preferir agregar exclusivamente pruebas, fixtures y evidencia documental.” “No repetir las suites completas si se demuestra que el candidato validado permanece intacto y no existen modificaciones funcionales posteriores.” “Distinguir pruebas ejecutadas en esta ronda de resultados reutilizados del candidato anterior.”
- S5. “Utilizar una sesión de revisión de solo lectura con presupuesto suficiente.” “Revisar el candidato completo respecto al checkpoint 23747b93.” “Solicitar un dictamen independiente explícito sobre el candidato final.” “No considerar equivalente una revisión parcial sin hallazgos.” “Si la revisión no puede finalizar por contexto o cuota, registrar esa limitación y mantener NO-GO.”
- S6. “No generar ni simular recibos nativos inexistentes.” “No eludir restricciones de Daybreak.” “Generar un nuevo manifiesto SHA-256 cuando corresponda y conservar la evidencia necesaria para el futuro checkpoint.”
- S7. “Recomendar GO técnico de Fase 04.4-B exclusivamente en simulación si:” “Mantener una decisión separada para solicitar autorización de recepción real.” “Los 24 casos con Meta real permanecen sin ejecutar.”
- S8. “No realizar commits ni push.” “No crear nuevas etiquetas.” “No modificar migraciones 00–20.” “No modificar archivos de despliegue preexistentes.” “No sobrescribir cambios locales ambiguos.” “Preservar frontend/tsconfig.tsbuildinfo.” “Utilizar undefined para valores no definidos en JavaScript y TypeScript.”

## Tasks

- [x] T1 · S1/S8 · inline: verify 62 hashes and Git reference · commit prohibited.
- [x] T2 · S2/S4/S8 · targeted case #20 in isolated PostgreSQL · job 4 PASS, three fault variants · commit prohibited.
- [x] T3 · S3/S4/S8 · targeted case #30 under receive-only dependencies · job 4 PASS, real `42501` · commit prohibited.
- [x] T4 · S5/S6 · independent read-only final review · functional simulation GO, future reception NO-GO · commit prohibited.
- [x] T5 · S1/S6/S7/S8 · reconcile documents and both decisions, verify manifest and links · commit prohibited.

## Log

### L1 — Authorization

# Nexo Comercial — Fase 04.4-B.1-R: Final Acceptance

## 1. Autorización explícita

Se autoriza una última ronda focalizada de validación de Fase 04.4-B.1.

El alcance queda limitado a:

1. Ejecutar el caso obligatorio #20.
2. Ejecutar el caso obligatorio #30.
3. Completar la revisión adversarial independiente.
4. Actualizar la matriz y el informe de aceptación.
5. Verificar la integridad del candidato y del árbol de trabajo.

No iniciar otra fase de implementación.

Mantener NO-GO para Meta real, recepción externa, despacho, Fase 05 y producción.

## 2. Estado de referencia

- Rama: feature/whatsapp-controlled-pilot.
- HEAD: 23747b93cedb18585495b20d84c5bacd2fe17c3d.
- Etiqueta: saas-phase-04-pilot-ready.
- Índice Git sin archivos staged.
- Migraciones 00–20 preservadas.
- Matriz obligatoria: 48 PASS, 2 NOT RUN, 0 FAIL, 0 BLOCKED, 0 NOT APPLICABLE.
- Casos pendientes: #20 y #30.
- Revisión independiente final incompleta por cuota.
- Revisión nativa detenida por presupuesto de contexto.
- Sin recibo nativo.
- Sin dictamen independiente final.

Validaciones ya ejecutadas:

- 1792/1792 backend.
- 675/675 frontend.
- 122/122 SaaS.
- 75/75 PostgreSQL legacy.
- 4/4 controles estructurales.
- 61/61 upgrade poblado.
- 10/10 TAP de infraestructura.
- Prisma, tipado, lint y ambos builds satisfactorios.
- 14 advertencias heredadas.

No repetir las suites completas si se demuestra que el candidato validado permanece intacto y no existen modificaciones funcionales posteriores.

## 3. Documentación obligatoria

Consultar:

docs/multi-tenant-refactor/11-phase-04/pilot/

- INBOUND_ACCEPTANCE_REPORT.md
- INBOUND_ACCEPTANCE_MATRIX.md
- LOCAL_WORKTREE_INVENTORY.md
- INBOUND_GATEWAY_SECURITY_REVIEW.md
- RECEIVE_ONLY_READINESS_REPORT.md
- INBOUND_SIDE_EFFECTS_VALIDATION.md
- RECEIVE_ONLY_ROLE_SECURITY.md
- INBOUND_NETWORK_ISOLATION.md
- TLS_AND_PROXY_VALIDATION.md
- VERIFY_TOKEN_REDACTION.md

Utilizar los requisitos e identificadores originales.

No modificar los criterios de aceptación para cerrar artificialmente los casos pendientes.

## 4. Integridad inicial

Verificar el manifiesto:

/tmp/nexo-044b1-final-sha256-local.txt

SHA-256 reportado:

c0e289378a641286296fd55c31145953162256fd73115ee5109fd427ea8433d2

Comprobar la integridad del manifiesto y los 62 hashes registrados.

Si el manifiesto temporal ya no existe, intentar recuperar una copia verificable desde los registros disponibles.

No afirmar que el candidato es idéntico sin evidencia.

Si no puede demostrarse la identidad del candidato, determinar qué validaciones deben repetirse.

Preservar los archivos ambiguos y los cambios preexistentes.

No intentar reconstruir ficticiamente el manifiesto histórico ausente.

## 5. Caso #20 — Commit incierto

Ejecutar específicamente el escenario de commit incierto a través del puerto y gateway receive-only.

No sustituirlo por pruebas del simulador ordinario, del worker de despacho o del webhook legacy.

Utilizar PostgreSQL real y tráfico local autenticado.

Construir una inyección de fallo controlada que permita diferenciar:

- Transacción rechazada.
- Rollback confirmado.
- Commit realizado con confirmación perdida.
- Resultado del commit desconocido desde la perspectiva del receptor.

Ejecutar el escenario exacto requerido por la matriz.

Verificar:

1. No existe ACK exitoso prematuro.
2. El resultado HTTP representa correctamente la incertidumbre.
3. No se duplica el evento.
4. El reintento autenticado del mismo evento es seguro.
5. Existe un único efecto lógico final.
6. El pool recupera capacidad.
7. No se generan trabajos salientes.
8. No se invoca ningún proveedor externo.

Cuando sea posible, comprobar el estado persistido mediante una conexión PostgreSQL independiente.

No considerar suficiente un mock que lance una excepción antes del commit.

Documentar el mecanismo de inyección del fallo y sus limitaciones.

## 6. Caso #30 — Invocación directa del worker de envío

Ejecutar específicamente una invocación directa del worker de despacho bajo el perfil receive-only.

No limitarse a demostrar que el worker no se inicializa automáticamente.

No habilitar send.

No proporcionar un Access Token real.

No ampliar los privilegios de nexo_receive.

Preparar un trabajo de prueba que normalmente sería elegible para despacho, utilizando los mecanismos autorizados del arnés de pruebas.

Invocar el punto de entrada efectivo del worker mediante el perfil y las dependencias de recepción.

Verificar:

1. Rechazo seguro de la ejecución.
2. Cero llamadas al adaptador del proveedor.
3. Cero intentos de despacho.
4. Cero nuevos claims de despacho.
5. Cero consumo adicional de cuotas.
6. Cero cambios indebidos en trabajos pendientes.
7. Cero habilitación indirecta de send.
8. Cero escalada de privilegios.
9. Cero conexiones externas.
10. Continuidad del procesamiento entrante autorizado.

No construir un escenario artificial con permisos superiores que invalide el modelo operativo que se pretende comprobar.

Documentar qué frontera impide la ejecución.

Si el punto de entrada no puede construirse con las dependencias de receive-only, demostrar esa imposibilidad y completar la prueba directa exigida por la matriz mediante el mecanismo técnicamente adecuado.

No reclasificar automáticamente el caso como NOT APPLICABLE.

## 7. Política de correcciones

Preferir agregar exclusivamente pruebas, fixtures y evidencia documental.

No modificar código funcional si los escenarios pendientes pueden validarse con el candidato existente.

Si una prueba descubre un defecto:

- Registrar el resultado FAIL.
- Identificar la causa raíz.
- Corregirlo únicamente si permanece dentro del alcance autorizado.
- Ejecutar las regresiones afectadas.
- Repetir la validación completa cuando el impacto lo requiera.
- Someter el candidato corregido a revisión independiente.

No reutilizar resultados de suites anteriores como si correspondieran automáticamente a código modificado.

## 8. Revisión adversarial independiente final

Utilizar una sesión de revisión de solo lectura con presupuesto suficiente.

Revisar el candidato completo respecto al checkpoint 23747b93.

Concentrarse en:

- Autenticación GET y POST.
- Validación de firma y cuerpo original.
- Autorización de ingreso.
- RLS.
- Privilegios y funciones SECURITY DEFINER de nexo_receive.
- Aislamiento de cola.
- Concurrencia entre designación y admisión.
- Commit incierto.
- Persistencia antes de ACK.
- Deduplicación.
- Ejecución directa del worker de envío.
- Ausencia de efectos de FSM, IA y campañas.
- Restricciones locales de egreso.
- TLS y reverse proxy.
- Redacción del Verify Token.
- Regresiones JD-01, AV-01–AV-03 y P43-R01–P43-R03.

Solicitar un dictamen independiente explícito sobre el candidato final.

No considerar equivalente una revisión parcial sin hallazgos.

Si la revisión no puede finalizar por contexto o cuota, registrar esa limitación y mantener NO-GO.

No generar ni simular recibos nativos inexistentes.

No eludir restricciones de Daybreak.

## 9. Estrategia de validación

Si el candidato funcional permanece idéntico al previamente validado:

- Ejecutar los dos casos pendientes.
- Ejecutar las pruebas nuevas o modificadas.
- Ejecutar controles estructurales relevantes.
- Verificar los hashes.
- Completar la revisión independiente.

No repetir innecesariamente las suites verdes.

Si existen modificaciones funcionales, de dependencias, privilegios, migraciones o infraestructura:

- Determinar el impacto.
- Ejecutar las regresiones necesarias.
- Justificar cualquier reutilización de evidencia anterior.

Distinguir pruebas ejecutadas en esta ronda de resultados reutilizados del candidato anterior.

## 10. Documentación y trazabilidad

Actualizar:

- INBOUND_ACCEPTANCE_MATRIX.md
- INBOUND_ACCEPTANCE_REPORT.md
- INBOUND_GATEWAY_SECURITY_REVIEW.md
- LOCAL_WORKTREE_INVENTORY.md
- RECEIVE_ONLY_READINESS_REPORT.md

Crear un informe focalizado:

INBOUND_FINAL_ACCEPTANCE_REPORT.md

Registrar:

- Evidencia del caso #20.
- Evidencia del caso #30.
- Archivos de prueba.
- Resultados.
- Identidad verificable del candidato.
- Cambios posteriores.
- Validaciones ejecutadas.
- Validaciones reutilizadas.
- Dictamen independiente.
- Riesgos residuales.
- Estado de Git.

Generar un nuevo manifiesto SHA-256 cuando corresponda y conservar la evidencia necesaria para el futuro checkpoint.

No incluir secretos ni contenido sensible en los manifiestos.

## 11. Criterios de cierre

Recomendar GO técnico de Fase 04.4-B exclusivamente en simulación si:

- Los 50 casos obligatorios tienen evidencia PASS.
- El caso #20 se ejecutó directamente.
- El caso #30 se ejecutó directamente.
- No existen hallazgos HIGH o CRITICAL pendientes.
- Existe un dictamen independiente final.
- La identidad del candidato está verificada.
- Las regresiones aplicables son satisfactorias.
- Se mantienen cero despachos y cero llamadas externas no autorizadas.

Mantener una decisión separada para solicitar autorización de recepción real.

El cierre técnico en simulación no acredita el entorno futuro.

Mientras no estén comprobados DNS, TLS público, proxy, egreso, redacción, roles y suspensión en el entorno concreto, conservar NO-GO para recepción real.

Los 24 casos con Meta real permanecen sin ejecutar.

## 12. Restricciones

- No utilizar Meta real.
- No registrar callbacks.
- No configurar secretos reales.
- No habilitar send.
- No habilitar media.
- No activar FSM operativa, IA ni campañas.
- No acceder a producción.
- No iniciar Fase 05.
- No crear recursos externos.
- No realizar commits ni push.
- No crear nuevas etiquetas.
- No modificar migraciones 00–20.
- No modificar archivos de despliegue preexistentes.
- No sobrescribir cambios locales ambiguos.
- Preservar frontend/tsconfig.tsbuildinfo.
- Utilizar undefined para valores no definidos en JavaScript y TypeScript.

## 13. Informe final

Presentar exclusivamente:

1. Resultado del caso #20.
2. Resultado del caso #30.
3. Matriz final de los 50 casos.
4. Dictamen independiente.
5. Hallazgos pendientes.
6. Identidad del candidato.
7. Validaciones ejecutadas y reutilizadas.
8. Archivos modificados.
9. Estado de Git.
10. GO o NO-GO de cierre técnico.
11. GO o NO-GO para solicitar recepción real.

Ejecutar las validaciones autorizadas.

No limitarse a elaborar otro plan.

Detenerse después de completar esta ronda.

No iniciar otra fase ni crear un checkpoint sin autorización posterior.

### L2 — Pre-edit integrity

All 62 entries and the manifest digest match, with the exact path set, HEAD and tag unchanged, and an empty index. The historical manifest remains separate and unavailable.

### L3 — Verified acceptance evidence (2026-12-05)

- Isolated runner check job 2: PostgreSQL 16, 21 existing migrations, existing catalog test PASS. Job 1 failed to read the temporary mount; only that scratch-copy permission was corrected. Job 3's PG and composition tests and typecheck passed, but its scratch snapshot omitted the ESLint config and the wrapper returned 1. Job 4 included the config and final assertions: exit 0, 6/6 PostgreSQL (three direct #20 variants, direct #30 and two regressions), 6/6 composition, typecheck and focused ESLint. Fixture SHA-256 `2fccf285bf1763f78ccbf4e4b1df16bf8509d97411fa3166b74335a0204d841f`. No full suites rerun; runtime inputs unchanged.
- Reviewer `mxb1p9zl-3-p98g` issued final technical simulation GO / real NO-GO against the exact 63-path digest `1e692db7308affb9903bbbfc04f36b6e062ec896b8bd53716f3485a5d4ea742b`. No HIGH/CRITICAL; two MEDIUM deployment advisories (target ACL catalog and mixed simulation worker) remain; the LOW matrix issue was reconciled. Environment examples were fingerprinted, not read. No native receipt.
- The 50 original IDs, named tests, 50 PASS and 24 separate real NOT RUN statuses were verified, along with links and the embedded reviewed manifest. Post-review changes are documentary only. No deploy, Meta, send, media, commit, push, tag or new checkpoint.
