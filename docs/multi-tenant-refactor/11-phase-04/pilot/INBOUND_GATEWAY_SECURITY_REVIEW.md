# Revisión de seguridad · gateway aislado de ingreso

**Antecedente 04.4-B:** la revisión adversarial independiente de solo lectura encontró dos HIGH y tres MEDIUM. La revisión acotada posterior cerró en el código los dos HIGH y la brecha de realtime, sin identificar CRITICAL en ese alcance. El cierre en código no sustituye la evidencia dinámica ni un recibo nativo; no se generó uno.

## Alcance revisado por diseño

- Separación entre verificación GET, autenticación POST y autorización empresarial.
- Verify Token fuera de respuestas/logs; redacción de query string pendiente en infraestructura.
- HMAC-SHA256 sobre bytes originales, una sola autoridad y sin bucle de secretos.
- Directorio de una integración/WABA/línea, sin confiar en tenant del cuerpo.
- Remitentes entrantes separados de destinatarios salientes.
- Persistencia antes de ACK, deduplicación, cancelación PostgreSQL, pool y polling.
- Bloqueo de despacho en composición, rutas, workers, SQL y adaptador.
- Sin respuestas automáticas, FSM/handoff, IA, campañas, multimedia ni egreso externo.
- RLS, aislamiento tenant/línea, cuotas y kill-switch.

## Controles estáticos ya observados

- La composición ordinaria no monta el receptor externo ni la escritura de simulación.
- La composición receive-only mantiene la ruta de envío en 404 y no importa stages de envío, recibos, media, IA, campañas ni proveedor legacy.
- El GET no persiste ni emite wake; el POST inválido no produce efectos.
- Un lote con remitente no autorizado se rechaza antes de persistir.

Estas comprobaciones no sustituyen la revisión independiente ni las pruebas PostgreSQL finales.

## Hallazgos

| ID | Severidad | Estado | Resultado |
| --- | --- | --- | --- |
| P44-B-REVIEW-01 | HIGH | Corregido y verificado en código | `nexo_receive` solo puede ejecutar los puertos dedicados; claim, recuperación de leases, proceso y retry se limitan al tenant/línea designados. La creación de contacto exige un lease vigente y el evento durable correspondiente; rota remitentes sin perder los ya admitidos. |
| P44-B-REVIEW-02 | HIGH | Corregido y verificado en código | Designación y admisión serializan con el fence del tenant antes de leer modo/control; la designación rechaza trabajo entrante no resuelto o historial visible previo, sin confiar en el teléfono actual de CRM. |
| P44-B-REVIEW-03 | MEDIUM | Corregido | La restricción adicional se aplica solo al tenant designado. Otra simulación continúa durante la suspensión, cubierto en PostgreSQL. |
| P44-B-REVIEW-04 | MEDIUM | Corregido en código | La bandeja descubre realtime con el permiso existente y ofrece marcar como leída sin exponer send; pruebas de UI y HTTP. La entrega WebSocket se probó en la regresión SaaS, no como parte del recorrido compuesto de solo recepción. |
| P44-B-REVIEW-05 | MEDIUM | Corregido en seco | El perfil ya no acepta trabajo sin un procesador: deniega recibos solos y mixtos por HTTP y no los admite en SQL. El despacho controlado mantiene su flujo separado. Verificado en pruebas unitarias y PostgreSQL desechable. |

## Revisión de aceptación 04.4-B.1

| ID | Severidad | Estado | Resultado |
| --- | --- | --- | --- |
| P44-B.1-REVIEW-01 | MEDIUM | Corregido y verificado | Un subtest TAP fallido no rechazaba su padre y permitía iniciar el fixture. El preflight de namespace y los sondeos ahora se ejecutan y lanzan en el padre antes de crear TLS o listeners; RED en job 29 y GREEN en job 31. |
| P44-B.1-REVIEW-02 | MEDIUM | Corregido y verificado | El recorrido con FSM/IA/campaña configurados cierra la primera composición, crea un perfil nuevo y drena mediante su poller real con instrumentación activa. La campaña y el destinatario permanecen inalterados. No se confunde con el smoke de proceso sin designación. |
| P44-B.1-REVIEW-03 | LOW | Corregido y verificado | stdout/stderr de aplicación y proxy se conservan en memoria, se inspeccionan antes de cualquier persistencia y no se escriben como logs crudos. |

La revisión independiente final del candidato (`mxawnc0s-f-nst1`) entregó una **auditoría parcial**: no encontró HIGH/CRITICAL causal y pidió precisar #20/#47 (incertidumbre de commit probada en admisión de simulación, no en el puerto receive-only), #30 (ACL/composición, no invocación directa del worker), #42 (GET negativo en suite común) y #49 (servicios legacy más pruebas unitarias del controlador). Esas atribuciones se corrigieron en la matriz: #20 y #30 figuran como `NOT RUN` para el escenario exacto, con la evidencia unitaria, de ACL y de composición preservada. El proceso terminó por cuota antes de un veredicto final; no se reintentó ni se declara una revisión completa o recibo nativo.

La revisión nativa independiente se intentó después sobre el árbol de workspace `f96c75c062b52199686c414c9146f05e2a675b69`. El preflight devolvió `lens_context_budget_exceeded`, `mutation_outcome=none` y `next_action=stop`: no creó autoridad ni recibo. Su única reducción ofrecida requería candidatos commitados más pequeños; como esta ronda prohíbe commits, no hubo una continuación permitida. Las conciliaciones documentales posteriores quedan fuera de esa evidencia y no se presentan como aprobadas.

## Dictamen independiente final · Fase 04.4-B.1-R

**GO técnico solo en simulación; NO-GO para solicitar recepción real.** La revisión de solo lectura `mxb1p9zl-3-p98g` verificó las 63 rutas antes y después (manifiesto SHA-256 `1e692db7308affb9903bbbfc04f36b6e062ec896b8bd53716f3485a5d4ea742b`) respecto de `23747b93cedb18585495b20d84c5bacd2fe17c3d`. No encontró HIGH o CRITICAL pendientes. Cubrió GET y POST con bytes originales, autorización WABA/línea/remitente, RLS y `SECURITY DEFINER`, cola y concurrencia, ACK durable/dedupe, #20 y #30, ausencia de automatización, y los límites de egreso/TLS/proxy/redacción y regresiones JD/AV/P43. Reutilizó los resultados ligados al hash del fixture: no ejecutó suites adicionales y no emitió recibo nativo.

| ID | Severidad | Estado y medida |
| --- | --- | --- |
| P44-B.1-R-REVIEW-01 | MEDIUM · despliegue | Abierto para el entorno futuro. El chequeo de arranque de `worker-db.ts` comprueba permisos concretos, no el catálogo exhaustivo de membresías, ownership y grants. Verificar el inventario efectivo en el clúster destino. |
| P44-B.1-R-REVIEW-02 | MEDIUM · despliegue | Abierto para una topología mixta. El claim genérico de la migración 08 no excluye el ámbito receive-only si coexiste `nexo_worker` de simulación en la misma base. El dictamen acredita el principal receptor, no aislamiento recíproco; no aprobar esa topología sin probarla o excluirla. |
| P44-B.1-R-REVIEW-03 | LOW · documentación | Cerrado: la [matriz](INBOUND_ACCEPTANCE_MATRIX.md) registra #20 y #30 como PASS con evidencia directa y límites. |

El guard impidió leer `.env.example`. Se preservaron ambos ejemplos de entorno sin intentar leerlos por otra vía; sus hashes prueban identidad, no sus valores ni ausencia de secretos. No fueron entradas del laboratorio. La exclusión no invalida el dictamen funcional de simulación y no acredita configuración ni despliegue. Véase el [informe focalizado](INBOUND_FINAL_ACCEPTANCE_REPORT.md).

## Riesgos residuales de entorno

- Corte de egreso del host futuro no desplegado.
- Redacción de `hub.verify_token` en access logs del proxy pendiente.
- HTTPS, callback real y secretos reales no configurados ni autorizados.
- Los 24 casos reales permanecen no ejecutados.
