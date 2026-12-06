# Readiness de solo recepción · Fase 04.4-B

**NO-GO vigente para solicitar autorización de recepción real.** El estado histórico de 04.4-B era parcial: faltaban los escenarios explícitos de automatización configurada y los controles del futuro entorno. Consultá el dictamen actualizado de 04.4-B.1-R al final. No se generó recibo nativo; este informe no autoriza Meta, callbacks, secretos reales, Fase 05, producción o despachos.

## Estado de criterios

| Criterio | Estado |
| --- | --- |
| GET local de desafío | PASS con fixtures y servidor local; la verificación del GET no habilita el POST ni el despacho. |
| POST SaaS autenticado | PASS con cuerpo original, firma y autoridad acotada; también en recorrido PostgreSQL compuesto. |
| Independencia del webhook legacy | PASS estructural. |
| Inicialización con send deshabilitado | PASS en PostgreSQL desechable; designación cerrada. |
| Recepción sin credenciales de despacho | PASS con App Secret y Verify Token ficticios; sin Access Token. |
| Persistencia antes de ACK y AV-03 | Admisión SaaS y recorrido de commit/polling aprobados en seco; verificar la matriz por alcance. |
| Bandeja tenant/línea correcta | PASS para consulta autorizada; descubrimiento realtime y mark-read verificados por HTTP y UI. |
| Cero despachos efectivos | Cero filas de Outbox en el recorrido compuesto; falta evidencia integral de todos los escenarios. |
| Cero llamadas externas | Cero intentos fuera del Pub/Sub emulado en `fetch` instrumentado y sandbox sin red externa. El futuro corte de egreso no está desplegado. |
| Cuotas y kill-switch | Regresiones P43 aprobadas en seco; una confirmación de suspensión bloqueada en PostgreSQL conservó `send=false`, el estado desarmado y cero trabajos. |
| Regresiones frontend | 675/675, 4/4 estructurales, tipado, lint y build PASS. |
| Regresiones PostgreSQL legacy | 75/75 y 60 migraciones PASS en la ejecución anterior. |
| Regresiones backend/SaaS | Backend 1792/1792; SaaS 119/119 en PostgreSQL; upgrade poblado 53/53. |
| Sin HIGH/CRITICAL abiertos | Los dos HIGH se cerraron en la revisión independiente acotada; no se identificaron CRITICAL en ese alcance. |
| Receptor externo deshabilitado por defecto | PASS estructural. |

## Evidencia de control

- [INBOUND_GATEWAY_TEST_RESULTS.md](INBOUND_GATEWAY_TEST_RESULTS.md): matriz separada de 50 casos simulados.
- [INBOUND_GATEWAY_SECURITY_REVIEW.md](INBOUND_GATEWAY_SECURITY_REVIEW.md): revisión y hallazgos.
- [ISOLATED_INBOUND_GATEWAY_DESIGN.md](ISOLATED_INBOUND_GATEWAY_DESIGN.md): arquitectura y matriz de capacidades.
- [ZERO_DISPATCH_GUARANTEES.md](ZERO_DISPATCH_GUARANTEES.md): capas de denegación.

## Alcance del cambio

- Aplicación: `backend/src/saas/{app,server,whatsapp-credentials}.ts` y `backend/src/saas/whatsapp-events/{ingress,inbox,pilot-operator,worker-db,receive-only,receive-only-ingress,receive-only-directory,receive-only-batches}.ts`.
- Datos: `backend/prisma/saas/schema.prisma`, `roles.sql`, `prepare-receive-role.sql` y la migración aditiva `00000000000020_whatsapp_receive_only`. No se cambiaron las migraciones previamente validadas ni las políticas RLS existentes.
- UI: `frontend/features/saas/conversation-history.tsx`; pruebas nuevas de UI, composición, admisión y PostgreSQL; documentación y registro `odd/tasks/nexo-whatsapp-phase-04-4-b.md`.
- Git: `feature/whatsapp-controlled-pilot`, HEAD y etiqueta de referencia en `23747b93`, sin cambios preparados para commit. No se recuperó el manifiesto histórico que permitiría revalidar los 13 hashes del punto de partida.

## Condiciones para una futura recomendación

Todos los criterios obligatorios deben tener evidencia observada; no puede existir HIGH/CRITICAL pendiente, las advertencias deben mantenerse dentro de la línea base y el receptor debe seguir deshabilitado por defecto. Incluso con GO técnico se requeriría una autorización humana posterior y separada para cualquier conexión real.

Los 24 casos reales continúan **NO EJECUTADOS**. No se realizaron commits ni push.

## Evidencia de Fase 04.4-B.1

El estado de 04.4-B arriba es histórico. La [aceptación 04.4-B.1](INBOUND_ACCEPTANCE_REPORT.md) separa el veredicto en simulación del **NO-GO para solicitar recepción real**. La [evidencia de automatización configurada](INBOUND_SIDE_EFFECTS_VALIDATION.md) se limita a fixtures inertes y un reinicio del perfil compuesto, no a un despliegue.

## Dictamen vigente · Fase 04.4-B.1-R

**GO técnico solo en simulación:** [50/50 casos dry](INBOUND_ACCEPTANCE_MATRIX.md), incluidos commit incierto en el gateway y llamada directa denegada al worker. El [informe final](INBOUND_FINAL_ACCEPTANCE_REPORT.md) identifica el candidato, el dictamen independiente y las regresiones reutilizadas. **NO-GO para solicitar recepción real:** 0/24 casos reales; validar el catálogo completo de privilegios en destino y no aprobar coexistencia con `nexo_worker` de simulación sin verificar el aislamiento de cola, además de comprobar DNS, TLS, proxy, egreso, redacción y suspensión. No hubo activación ni recibo nativo.
