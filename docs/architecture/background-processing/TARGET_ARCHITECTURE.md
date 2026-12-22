# Diseño propuesto · conservar los procesadores, separar su activación

**Estado: propuesta W0.** El registro en PostgreSQL debe bastar para encontrar trabajo pendiente aunque la notificación se pierda. La señal acelera el procesamiento; el claim decide quién puede producir efectos.

| Hoy | Propuesta incremental | Contrato que conservar |
|---|---|---|
| `worker.ts` construye servicios, inicia timers, reconcilia y sirve HTTP | Primero centralizar la decisión de qué arranca por rol; después extraer coordinación de ciclo de vida en el área existente | Mismas imágenes/entrypoints, comandos Make y endpoints públicos |
| Los procesadores exponen `processEventById`, `processJobById`, `processBatch`, `tick`, `reconcile` | Reusar esos métodos desde polling o HTTP. Para bulk/media añadir adaptadores por ID con claim condicional, sin ejecutar un escaneo global por cada mensaje | Misma persistencia, validación, autorización y semántica del dominio |
| Persistencia y `createTask` son operaciones separadas | Persistir primero, despachar luego del commit; reconciliar también fallos de despacho de exports, bulk y media en páginas acotadas | Ningún retry requiere recrear el registro original |
| Algunos timers arrancan tanto en API como en worker; el relay dedicado tiene otra política | Docker: worker de dominio y mantenimiento, un solo propietario del escaneo realtime. GCP: worker por solicitud; Scheduler para rescate/mantenimiento, no para despacho primario | Publicación inmediata por ID y push a API no son polling; conservar campañas WhatsApp |
| Exclusión por proceso y claims heterogéneos | W2: propiedad por ejecución y política de incertidumbre donde falta; W4: intervalos por latencia objetivo y cuota separada por operación | Conservar fencing válido de batch/media/realtime; no aumentar leases para esconder operaciones lentas |
| `runAsSystem` facilita descubrimiento multi-tenant | Descubrir IDs con motivo auditable y proyección mínima; resolver el dueño en persistencia y ejecutar en contexto tenant; validar relaciones antes del primer efecto | Sin fabricar scope desde JSON ni activar envíos/capacidades |

**Flujos propuestos**

1. Evento: productor → transacción de negocio + registro durable → señal por ID → claim → verificación tenant/línea → efecto → checkpoint → estado terminal o retry explícito.
2. Recuperación: scheduler → página de trabajos elegibles vencidos → mismo dispatcher/procesador. Una tarea duplicada observa un estado terminal o un claim vigente. Un resultado externo incierto va a revisión.
3. Mantenimiento: recorrido acotado por tenant o infraestructura → operación condicional → cursor/resultado y próxima ejecución. No usar bypass global para mutaciones de conversaciones.

**Elecciones que requieren aprobación.** Preferir composición explícita por entrypoint a introducir `PROCESS_ROLE` y `WORKER_PROFILE` desde ahora: menos combinaciones inválidas, pero aún no hay escalado independiente de campañas. Reconsiderar perfiles cuando las mediciones muestren interferencia. En Docker, conservar relay dedicado reduce el impacto sobre otros procesadores; integrarlo solo en el worker ahorra un proceso, pero comparte CPU y ciclo de vida. En GCP, relay permanente implica coste y operación distintos del perfil por solicitud. No se decidió ni aplicó un cambio de topología.

**Migraciones potenciales, no autorizadas:** tokens de ejecución/estado de incertidumbre para filas sin representación adecuada; identificador persistido de operación de herramienta o ventana para despachar por ID inequívoco. Evaluar primero si el esquema actual basta. Si fueran necesarias: cambios aditivos compatibles con filas previas, lectura dual durante transición y prueba de binario anterior; ninguna limpieza histórica ni índice sin plan en PostgreSQL de prueba.
