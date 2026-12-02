# Implementación incremental · Fase 02

## 2.1 · Integración focalizada

La etiqueta validada y HEAD apuntan a `2fc52dd3e364b2f7d26591bcb6423a6f7b9afaab`. La revisión de CodeGraph y el análisis independiente identificaron dos perfiles y un único motor de mensajería, legacy. Se preservarán el resolver de configuración legacy, webhook y firma, trabajos de mensajes, campañas, plantillas, medios, agentes, y el contrato de ConversationMeta y concurrencia. El perfil SaaS sólo incorpora configuración y un resolver sin ingreso HTTP.

Ver [diseño](WHATSAPP_FOUNDATION_DESIGN.md). Las decisiones se documentaron antes del cambio de modelos. Los diez archivos excluidos quedaron inventariados con SHA-256; la actualización del roadmap se separa por estar protegido el archivo existente.

## 2.2–2.4 · Propiedad, credenciales y autorización

RED inicial en la base Fase 01: GET administrativo devolvió 404. La primera migración candidata se aplicó sobre el checkpoint poblado y la prueba HTTP pasó, incluyendo cuota concurrente, FK lógica, predeterminada, RLS y rotación. El control de contrato encontró que la entrada administrativa podía seguir habilitada tras retirar WhatsApp base (RED: 200 en lugar de 403). Se añadió la comprobación del contrato base en SQL y la interfaz, con revalidación antes de registrar efectos por escritura. La regresión final valida los bytes resultantes.

## 2.5 · Contexto sin ingreso

RED por ausencia del módulo. Primera comprobación GREEN: 16 casos de firma/asociación. Se agregó prueba de alias y se alinearon los IDs externos con la regla del catálogo, tras reproducir el rechazo de un valor que el modelo aceptaba. No se montó ninguna ruta nueva de ingreso.

## 2.6 · Sección empresarial

RED: el workspace no solicitaba la administración WhatsApp. Dos pruebas focalizadas pasaron tras incorporarla: cambio frente a respuesta tardía, rotación de escritura y ausencia de acceso sin permiso. Mantiene el diseño y el alcance de empresa que ya usa el espacio SaaS.

## 2.7 · Regresión funcional

La regresión aislada aprobó PostgreSQL, ambos esquemas y clientes Prisma, suites backend/SaaS y guardas de perfil. La primera ejecución detectó errores de lint en la fábrica de handlers del panel. La corrección dejó el acceso a la ref en el flujo del evento y aprobó lint, tipado, 663 pruebas frontend, 4 controles estructurales y build. Se conservaron los timeouts y los diez hashes preexistentes. Véanse [migraciones](MIGRATION_VALIDATION.md) y [pruebas](TEST_RESULTS.md).

La revisión independiente verificó S1–S6, ejecutó probes propios de firmas y cifrado y no reportó HIGH ni CRITICAL. El único entregable que faltaba en su snapshot era el informe. Se cerró con [el informe y el inventario final](PHASE_02_REPORT.md), sin iniciar la siguiente fase.
