# Resultados de pruebas · gateway aislado de ingreso

**Estado: validación en seco y revisión independiente ejecutadas; cobertura de aceptación parcial.** Este informe separa evidencia observada de casos aún no ejecutados. No declara GO, recepción real ni recibo nativo. Los 24 casos reales de [LIVE_TEST_MATRIX.md](LIVE_TEST_MATRIX.md) permanecen **NO EJECUTADOS**.

## 1. Base y restricciones

- Base: `23747b93cedb18585495b20d84c5bacd2fe17c3d`, rama `feature/whatsapp-controlled-pilot`.
- Sin Meta real, callbacks externos, secretos reales, descargas, envíos, commits ni push.
- Fixtures sintéticos, contenedores locales sin puertos publicados, PostgreSQL 16 y Pub/Sub emulado.
- El primer intento registró 13 entradas locales (12 modificadas y una no registrada), verificadas entonces. El manifiesto histórico no está disponible en esta sesión; no se revalida el cotejo byte por byte original.
- No se modificaron las migraciones validadas 00–19. La migración 20 es aditiva y su validación PostgreSQL se registra al finalizar la unidad correspondiente.

## 2. Evidencia observada

| Control | Resultado | Evidencia |
| --- | --- | --- |
| RED inicial del receptor | Observado | La suite nueva falló porque `receive-only-ingress` no existía; no se escribió implementación antes de ese RED. |
| Ingreso y credenciales focalizados | 24/24 | GET/POST receive-only, regresión del ingreso firmado y apertura autenticada de credenciales ficticias. |
| Composición receive-only | 3/3 | Receptor desmontado por defecto; rutas de escritura de simulación 404; ausencia estructural de stages de envío/media/IA/campañas/proveedor legacy. |
| Tipado backend y de pruebas | PASS | `tsc --noEmit` y `tsc --noEmit -p tsconfig.test.json` sobre el candidato actual. |
| Lint backend | PASS; 0 errores, 14 advertencias | Coincide exactamente con las 14 advertencias heredadas del checkpoint. |
| Backend unitario con Pub/Sub emulado | 1792/1792, cero omisiones | Tipado backend y tests, build y lint: 14 advertencias coinciden por archivo, posición y regla con `23747b9`. |
| Frontend estructural | 4/4 | Controles existentes ejecutados antes de Vitest. |
| Frontend | 675/675, 110 archivos | Cero fallos y cero omisiones; incluye dos casos del perfil receive-only. |
| Frontend tipado/lint/build | PASS | Tipado, lint y build del candidato frontend en el workspace de la imagen, sin red ni cambios al árbol de trabajo. |
| PostgreSQL SaaS, base limpia | 117/117 en 14 suites; luego 119/119 al añadir dos carreras de designación | 21 migraciones, Prisma validate/generate, sin diferencia de esquema, SQL de RLS y suite completa. |
| Actualización poblada | 53/53 en 5 suites | Checkpoint con 20 migraciones, ejecución idempotente del paso de rol, migración 20 aplicada; dos contactos de fixture preservados y sin diferencia de esquema. No prueba por sí solo preservación de Inbox/Outbox poblados. |
| Arranque y reinicio | PASS en sandbox | El Server SaaS arrancó con el flag ausente y luego en dos procesos distintos con el flag habilitado, sin designación. Loopback, sin puertos publicados y sin habilitar simulación. |
| Prisma legacy validate/generate | PASS | Cliente Prisma 5.22 generado. |
| Migraciones legacy desde cero | 60 aplicadas, 0 fallidas | Base desechable `nexocomercial`; 58 tablas de aplicación más `_prisma_migrations`. |
| PostgreSQL legacy | 75/75, 12 suites | Cero omisiones/todo; verificación independiente de solo lectura. |
| Integridad local inicial | 13/13 hashes | Ninguna entrada protegida cambió durante la comprobación intermedia. |

Los registros de la regresión legacy se conservaron en `/tmp/nexo-odd-legacy-WuZ5bMYQ`; sus contenedores desechables fueron eliminados. Las advertencias de proceso esperadas en esa suite no constituyen nuevas advertencias de lint del candidato.

## 3. Matriz de los 50 casos simulados

Leyenda: **PASS** = evidencia observada; **PENDIENTE** = todavía sin evidencia suficiente; **NO EJECUTADO REAL** = ninguno de estos casos autoriza ni sustituye un caso real.

### GET — verificación

| # | Caso | Estado | Evidencia actual |
| ---: | --- | --- | --- |
| 1 | Desafío válido | PASS | 200 `text/plain`, cuerpo exactamente igual al challenge. |
| 2 | Verify Token incorrecto | PASS | 401, sin persistencia ni wake. |
| 3 | Modo incorrecto | PASS | 400. |
| 4 | Challenge ausente | PASS | 400; también se rechaza no numérico y parámetros repetidos. |
| 5 | Configuración incompleta | PASS | 503 sin exponer material credencial. |
| 6 | Receptor deshabilitado | PASS | Composición ordinaria sin GET/POST externo: 404. |
| 7 | Ausencia de secretos en logs | PASS | Espía de `console.error`; no aparece token correcto ni incorrecto. Redacción del proxy sigue siendo requisito de entorno. |
| 8 | Ausencia de activación de send | PASS | GET sin persistencia/wake; composición sin ruta/worker/adaptador de envío. |

### POST — recepción

| # | Caso | Estado | Evidencia actual |
| ---: | --- | --- | --- |
| 9 | Firma válida | PASS | HMAC del cuerpo original y 204 sobre el perfil compuesto con PostgreSQL. |
| 10 | Firma inválida | PASS | 401 antes de efectos. |
| 11 | Cuerpo alterado | PASS | 401 antes de efectos. |
| 12 | Integración desconocida | PASS (unitario) | Callback desconocido rechazado; una sola carga de directorio, sin probar otros secretos. |
| 13 | WABA incorrecta | PASS | Resolución con directorio sobre PostgreSQL. |
| 14 | Línea incorrecta | PASS | Se rechaza una línea que no corresponde al callback. |
| 15 | Tenant fuera del ámbito | PASS | El contexto firmado se resuelve de forma autoritativa; el puerto SQL rechaza el ámbito ajeno. |
| 16 | Remitente no autorizado | PASS | 403; un lote mixto se rechaza completo antes de persistir. |
| 17 | Payload duplicado | PASS | Reintento deduplicado en el Inbox de PostgreSQL. |
| 18 | Payload con múltiples eventos | PASS | Persistencia de múltiples eventos; un lote mixto no autorizado no persiste. |
| — | Payload firmado sin eventos persistibles | PASS (unitario) | Se rechaza 400, sin ACK, persistencia ni wake; la simulación conserva su comportamiento. |
| 19 | Persistencia antes de ACK | PASS | Orden unitario `committed` → `wake` → 204; Inbox real inspeccionado tras recibir el ACK. |
| 20 | Commit no confirmado | PASS de contrato/regresión | 503 sin wake ni ACK con fallo inyectado; suite compartida prueba interrupción PostgreSQL y reintento. No se inyectó pérdida de confirmación del COMMIT en la red del perfil compuesto. |
| 21 | Bloqueo PostgreSQL | PASS | Lock real mantenido: 503, cero filas del evento; mismo envío válido tras liberarlo. |
| 22 | Saturación del pool | PASS | Una conexión ocupada: 503 en resolución, cero filas incluso tras liberar; reintento válido. |
| 23 | Fallo Pub/Sub | PASS | El broker emulado en loopback rechaza `publish` tras eliminar el tópico del fixture; el Inbox ya confirmado se conserva y el ACK no depende de la señal. |
| 24 | Recuperación mediante polling | PASS | El poller del perfil recompuesto proyecta el mensaje previamente confirmado, sin señal del broker. |

### Separación operativa y cero despachos

| # | Caso | Estado | Evidencia actual |
| ---: | --- | --- | --- |
| 25 | Inicialización con send deshabilitado | PASS | PostgreSQL real; la designación arranca con recepción suspendida. |
| 26 | Recepción con send deshabilitado | PASS | PostgreSQL real con `nexo_receive`, sin Access Token. |
| 27 | Consulta de mensajes recibidos | PASS | Historial y conversación canónica; HTTP con no leídos 1 → 0 sin habilitar send. |
| 28 | Intento directo de envío desde API | PASS | Ruta de simulación ausente/404 en receive-only. |
| 29 | Intento de despacho desde servicio interno | PASS | Barrera SQL, rol sin ejecución de puertos de despacho y cero filas de Outbox. |
| 30 | Intento de ejecutar worker de envío | PASS de permisos/composición | El rol de recepción no puede reclamar ni iniciar despacho; la composición carece del runner de envío. |
| 31 | Trabajo Outbox pendiente previo | PASS | Designación rechazada con un trabajo sintético pendiente; no se drena. |
| 32 | Reinicio del proceso | PASS, dos evidencias acotadas | Reinicio real del proceso sin designación; prueba compuesta que recrea el perfil y drena el evento persistido. No se mezclaron ambos escenarios en una sola prueba. |
| 33 | Cambio de modalidad concurrente | PASS | Dos órdenes en PostgreSQL: designación primero rechaza la simulación; admisión antes de designación impide activar la modalidad con trabajo previo. Se observó el bloqueo real en ambos. |
| 34 | Suspensión manual | PASS | POST 503; GET y procesamiento de eventos persistidos continúan. |
| 35 | Suspensión no confirmada | PASS | Lock real del control impide confirmar suspensión; estado no armado, send false y cero trabajos. |
| 36 | Respuesta automática normal | Evidencia parcial | El mensaje compuesto se proyecta con cero Outbox; no se ejecutó un FSM legacy habilitado dentro de este escenario. |
| 37 | Agente IA configurado pero no autorizado | Evidencia estructural | La composición no importa IA; no se activó un agente configurado en datos de prueba. |
| 38 | Campaña configurada pero no autorizada | Evidencia estructural | La composición no importa campañas; no se activó una campaña configurada en datos de prueba. |
| 39 | Intento de llamada externa desde receptor | PASS acotado | Espía en `fetch`: cero intentos en el recorrido completo; los contenedores no tenían red externa. No cubre toda biblioteca posible ni el futuro host. |

### Aislamiento y regresiones

| # | Caso | Estado | Evidencia actual |
| ---: | --- | --- | --- |
| 40 | Aislamiento entre tenants | PASS | Directorio y wrapper acotados; la simulación de otro tenant sigue disponible. |
| 41 | Aislamiento entre líneas | PASS | Directorio de una línea y rechazo cruzado por SQL. |
| 42 | Acceso restringido a conversaciones | PASS | Historial y mark-read autorizados; tenant ajeno no accede. |
| 43 | RLS con rol runtime | PASS | Controles SQL del rol y suite SaaS en PostgreSQL. |
| 44 | Aislamiento del pool | PASS | Chequeos de pool en suite SaaS y recuperación real del nuevo perfil. |
| 45 | Preservación H1–H4 | PASS de regresión | Suite SaaS y controles heredados, sin cambios en migraciones validadas. |
| 46 | Preservación JD-01 | PASS de regresión | Suite SaaS y controles heredados; no se repite auditoría general. |
| 47 | Preservación AV-01–AV-03 | PASS de regresión | Admisión compartida, frontend, bloqueo, pool, error de commit y polling. |
| 48 | Preservación P43-R01–P43-R03 | PASS de regresión | Suite de seguridad del piloto y upgrade poblado focalizado. |
| 49 | Regresiones webhook legacy | PASS de regresión | 75/75 PostgreSQL legacy en la sesión anterior y sus suites unitarias backend. |
| 50 | Regresiones endpoint simulación | PASS de regresión | Ingreso firmado y suites SaaS, incluidas la recepción/recibos de simulación y la convivencia con receive-only suspendido. |

## 4. Cero llamadas externas

El recorrido compuesto midió cero llamadas al `fetch` instrumentado y cero filas de Outbox, incluido el procesamiento por polling. Se usaron namespaces sin red externa ni puertos publicados. La prueba no convierte ese resultado en garantía de todas las vías de red en otro host. El corte de egreso del futuro host y la redacción de query strings en el proxy siguen siendo requisitos de infraestructura, no desplegados.

## 5. Pendientes antes del veredicto

- Completar los escenarios con FSM/IA/campañas configurados sin habilitarlos. El perfil y catálogo de prueba distinguen contratación de disponibilidad; la ausencia estructural de etapas y cero Outbox observados no son una prueba de cada configuración legacy concreta.
- No confundir las pruebas de aislamiento local con un corte efectivo de egreso en un entorno futuro. Validar también proxy/TLS y redacción de tokens en ese entorno cuando exista autorización.
- Recuperar el manifiesto histórico de integridad local para repetir el cotejo de las 13 entradas.
- La revisión independiente cerró los HIGH en código. **No existe recibo nativo**; no se presenta la revisión independiente como sustituto del recibo.

**Decisión provisional: NO-GO mientras esta matriz tenga casos obligatorios pendientes.**

## Evidencia de Fase 04.4-B.1

La [matriz 04.4-B.1](INBOUND_ACCEPTANCE_MATRIX.md) reemplaza para la ronda actual la clasificación de §3, con IDs y requisitos originales, pruebas nominales, resultado, entorno y límite por fila. Las regresiones y recuentos se consolidan en el [informe de aceptación](INBOUND_ACCEPTANCE_REPORT.md). La tabla anterior se conserva como historial.
