# Piloto controlado de WhatsApp Cloud API

**Preparación de Fase 04.2. NO-GO para tráfico real.** El checkpoint `saas-phase-04-simulation-validated` acredita simulación. El piloto propuesto necesita controles implementados y probados sin red externa y, después, autorización explícita para cada etapa con Meta. Producción, Fase 05, campañas y agentes IA quedan excluidos.

## Alcance de la primera sesión

| Control propuesto | Límite |
| --- | --- |
| Activos | Un entorno aislado, un tenant, una aplicación Meta de prueba, una WABA y una línea dedicada; ningún activo o contacto de producción. |
| Participantes | Hasta dos destinatarios voluntarios y preautorizados. Lista de identificadores normalizados por tenant, integración y línea, con vigencia y responsable; gestionar fuera del repositorio. |
| Operación | Respuesta humana de texto, después de un mensaje entrante dentro de la ventana aplicable. Sin plantillas ni iniciación saliente. Multimedia solo entrante con archivos sintéticos y descarga autorizada. |
| Presupuesto | Un despacho en vuelo; máximo un inicio de intento por minuto y diez por día UTC para todo el piloto. Contar intentos antes de I/O, incluso si luego fallan o quedan ambiguos; sin reintentos automáticos. |
| Vigencia | Una sesión armada por hasta 60 min; apagada por defecto y al vencer. Un supervisor distinto del operador puede suspenderla. |
| Resultado ambiguo | Suspender los despachos, retener el intento sin reencolar y conciliar mediante evidencia autorizada; ausencia de recibo no significa rechazo. |

## Secuencia y condiciones de paso

1. **Preparar sin conexión a Meta.** Inventariar componentes, responsables y secretos esperados; montar pruebas con fixtures y proveedor ficticio. Completar las condiciones del [informe de preparación](PILOT_READINESS_REPORT.md), incluidas denegaciones, caída controlada de PostgreSQL, alertas y ensayo de suspensión.
2. **Autorizar recepción, manteniendo envío cerrado.** Solo después de autorización separada y explícita: habilitar el callback de la aplicación de prueba, validar GET/POST y verificar identificación de ámbitos, Inbox y bandeja. Detenerse si hay un fallo de admisión, autenticidad, aislamiento o continuidad observable.
3. **Autorizar una ventana de respuestas humanas.** Con evidencia de recepción y aprobación específica de alcance, límites y ventana, armar un permiso temporal y ejecutar solo los casos seleccionados de la [matriz](LIVE_TEST_MATRIX.md). No usar el botón de envío del panel de Meta ni llamar directamente a la API para evitar los controles de Nexo.
4. **Suspender al primer umbral o al vencer la ventana.** Cerrar admisión de nuevos despachos, retener pendientes, verificar estado durable y reconciliar los que pudieran haber alcanzado al proveedor. Seguir el [procedimiento de suspensión y recuperación](PILOT_ROLLBACK_PLAN.md). Nunca ampliar el piloto automáticamente.

## Responsabilidades y evidencia

- Responsable de seguridad: valida activos aislados, permisos, prueba de salida cerrada y tratamiento de credenciales. Responsable de guardia: valida alertas, suspensión y reconciliación. Operador: ejecuta exclusivamente los casos y destinatarios aprobados.
- Autorizar por ambiente, aplicación/WABA/línea, operación (recepción o envío), identidad de servicio, ventana, límites y responsables. Guardar extractos técnicos sin teléfonos, cuerpos, tokens, URLs firmadas ni datos de producción.
- Una segunda línea o una segunda WABA requieren extensión explícita y no forman parte de la primera sesión.

## Actualización de Fase 04.3

Ejecutar primero en seco los controles implementados y aprobar la evidencia antes de pedir recursos o tráfico externo. Véase [validación de endurecimiento](PILOT_HARDENING_REPORT.md).

## Actualización de Fase 04.3.1

El ensayo de concurrencia no activa la primera sesión real: ni la designación seca ni una orden de armado sirven como autorización para usar el proveedor. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).

## Actualización de Fase 04.4-A

La primera etapa real propuesta es **solo recepción de texto**: sin despacho, recuperación de multimedia ni descarga. En el checkpoint las variantes de ingreso y despacho son de simulación; el inicializador simulado requiere `send` habilitado y no es un mecanismo apto para configurar la primera etapa real. No se activa ese gate como paso de preparación. **NO-GO para solicitar la activación real** hasta autorizar por separado el diseño en seco de un receptor dedicado y demostrar su bloqueo de salida por composición, autorización y red. Véanse el [runbook](PILOT_EXECUTION_RUNBOOK.md) y el [preflight](PILOT_PREFLIGHT_CHECKLIST.md).
