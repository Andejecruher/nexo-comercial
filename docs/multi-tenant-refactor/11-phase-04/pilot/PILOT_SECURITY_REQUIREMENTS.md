# Controles de seguridad y activación del piloto

**Estado: requisito de diseño, no capacidad desplegada.** El perfil SaaS actual solo inyecta las rutas y dependencias de simulación de forma explícita. La [composición local](../../../../backend/src/saas/whatsapp-events/simulation.ts#L51) rechaza producción y exige un origen de loopback; su proveedor no hace I/O con Meta. No sustituirlo mediante una bandera, variable de entorno, ruta legacy o cambio de destino.

## Tres modos sin transición implícita

| Modo | Entrada / salida |
| --- | --- |
| Simulación, observado | Fixtures, firma de prueba, adaptador sin efectos externos y Pub/Sub emulado. El perfil SaaS ordinario no monta esa composición automáticamente. |
| Piloto, requerido | Composición separada, inventario cerrado de activos de prueba, grant con fecha de expiración validado antes de encolar y antes de despachar, y red inicialmente cerrada. Configuración ausente o incoherente, dependencia de autorización no disponible, expiración o revocación: denegar. |
| Producción | No autorizado ni validado. Desactivar piloto no transiciona a producción, y el rollback no usa rutas, credenciales ni recursos legacy. |

El control de activación exige: modo piloto no productivo, autorización explícita vigente, ambiente y tenant/integración/línea activos, activos Meta verificados, actor humano con permiso y sesión vigente, allowlist actual y cuota disponible. Todas las condiciones son necesarias. Prohibir rutas alternativas, actores de campaña, agentes IA, plantillas y automatismos, incluso si se cambia un gate comercial.

## Límites conservadores propuestos

- Un tenant, integración, WABA y línea exclusivos de pruebas; hasta dos destinatarios de prueba que hayan prestado consentimiento. Mantener los valores reales fuera de Git, métricas, ejemplos y logs. Comparar el destinatario normalizado y ligado al trabajo, no un identificador recibido del navegador. Revalidar al reservar el intento con la misma frontera transaccional que cuotas y permisos; la revocación de la lista impide futuros intentos y no redirige trabajos existentes.
- Solo respuesta humana de texto en una conversación iniciada por un contacto permitido y con ventana vigente; ningún envío masivo, template o fallback. Revalidar en servidor justo antes de reservar el intento.
- Un intento concurrente máximo; un intento del proveedor por ventana móvil de 60 s, y diez intentos por día UTC para todo el piloto, incluidos fallos, rechazos y resultados ambiguos. Aplicar ambas cuotas de forma durable y atómica entre instancias, junto con un límite diario persistente que no se reinicia al reiniciar el proceso. No hay reintentos automáticos, ni siquiera de confirmados como transitorios. Duplicados de solicitudes legítimas deben devolver el registro existente sin consumir un nuevo intento.
- Permiso temporal de hasta 60 minutos por sesión de piloto, revocable y con cierre automático. No renovar automáticamente. Cualquier `unknown` suspende nuevos despachos hasta conciliación autorizada; ausencia de evidencia no habilita repetir el envío.

## Contraste de controles y evidencia antes de abrir la red

| Frontera | Condición y prueba negativa requerida |
| --- | --- |
| Activación y destino | Arranque sin configuración, bandera sola, modo ordinario/producción, permiso vencido y credencial ajena: no montar callback ni habilitar egress. Con adaptador falso, comprobar cero invocaciones tras apagar ambiente, tenant, integración o línea de forma independiente. |
| Consistencia y carrera | Serializar cambios de autorización/cuota antes de la autorización durable del intento. Ensayar desactivación antes y después de esa frontera sin reclamar reversión de un efecto externo. Chequear cuotas de minuto/día y una solicitud repetida en dos procesos; no promover trabajos cancelados. |
| Inbox y límites | HTTPS con material dedicado y firma del cuerpo original; resolver App, WABA y línea contra el registro de activos; rechazar ámbitos no autorizados. Acuse solo tras persistencia durable. Cerrar AV-03 con pruebas de lock, saturación, recuperación y fallo de red local, no con una mera interrupción de la espera HTTP. |
| Roles, pool y RLS | Separar migrador, runtime, recepción, despacho, multimedia y operador. Credenciales sin acceso genérico a tablas o bypass; fijar contexto en transacción y probar reciclaje del pool con identidades separadas, H1–H4 y RLS con datos sintéticos. |
| Idempotencia y fencing | Mantener claves por ámbito, token de lease y fecha de validez, incluyendo fallo antes del contacto, pérdida de acuse y lease abandonado. Un efecto que pudo alcanzar el proveedor queda inmovilizado como `unknown`; no inferir aceptación ni repetir a partir de una conexión fallida. |
| Secretos y adjuntos | Los secretos quedan cifrados con claves y ACL exclusivas del entorno; aplicar mínima autorización y rotación. Validar que las descargas se limitan al ámbito, que remover acceso bloquea nuevas lecturas y que no salen URLs con token ni se usan buckets públicos. |
| WebSocket | Mantener revalidación en cada emisión, mínimos datos de invalidación, origen acotado y bloqueo al revocar; una falla de lectura debe ocultar vistas anteriores. Confirmar cliente de otra línea y segundo servidor local sin entrega cruzada. |
| Revisión y alta operativa | Responsable de seguridad y operador confirman pruebas negativas, métricas, alertas, límites y procedimiento de parada. No atribuir al cambio revisión nativa, escaneo o recibo que no exista. |

Véanse [riesgos](AVAILABILITY_RISK_ASSESSMENT.md), [suspensión](OBSERVABILITY_AND_KILL_SWITCH.md) y [rollback](PILOT_ROLLBACK_PLAN.md).

## Actualización de Fase 04.3

Las migraciones de Fase 04.3 ejercitan controles en simulación; no incorporan un adaptador real, credenciales ni una ruta HTTP externa. Véase [validación de endurecimiento](PILOT_HARDENING_REPORT.md).

## Actualización de Fase 04.3.1

Se conservaron las restricciones RLS. La lectura mínima de estado exige rol de plataforma, operador y sesión vigentes. No devuelve la lista de destinatarios y no habilita un endpoint externo. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).

## Actualización de Fase 04.4-B

La modalidad de solo recepción añade los siguientes controles. La evidencia en seco y las brechas abiertas se distinguen en [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md):

- **Desafío**: comparación en tiempo constante del verify token; nunca se devuelve ni registra; el GET no autoriza POST ni habilita despacho. `hub.verify_token` en query string exige redacción en el borde de red y ausencia en logs de aplicación (véase [WEBHOOK_CHALLENGE_VALIDATION.md](WEBHOOK_CHALLENGE_VALIDATION.md)).
- **Firma**: reutiliza el resolver existente sobre bytes originales con un único App Secret por integración; sin bucle de múltiples secretos y sin confianza en `tenant_id` del cuerpo.
- **Cero despachos**: múltiples capas (sin ruta/worker/adaptador, trigger SQL de denegación, control desarmado persistente) y rechazo de remitentes no autorizados antes de persistir, sin ACK (véase [ZERO_DISPATCH_GUARANTEES.md](ZERO_DISPATCH_GUARANTEES.md)).
- **Rechazo sin ACK**: un payload firmado que resuelve pero no decodifica a ningún evento persistible se rechaza sin éxito.
- La revisión adversarial de solo lectura y la evidencia de cero llamadas externas quedan pendientes en [INBOUND_GATEWAY_SECURITY_REVIEW.md](INBOUND_GATEWAY_SECURITY_REVIEW.md) y [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md).

## Evidencia de Fase 04.4-B.1

Además de `nexo_receive` acotado, la futura solicitud requiere evidencias del host elegido: egreso denegado salvo destinos explícitos de base/broker, proxy con ruta exacta y preservación de bytes, certificado confiable y trazas que excluyan queries sensibles. Véanse [rol](RECEIVE_ONLY_ROLE_SECURITY.md), [red](INBOUND_NETWORK_ISOLATION.md) y [redacción](VERIFY_TOKEN_REDACTION.md) para los límites de los resultados locales.
