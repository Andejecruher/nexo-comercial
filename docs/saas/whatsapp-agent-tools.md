# Tools del agente WhatsApp: identidad de sesión y aislamiento

Las tools internas reciben `tenantId`, `conversationId`, `citizenId` y `phone`
exclusivamente del servidor. El modelo solo envía datos de negocio.
El modelo Prisma sigue siendo `Citizen`: no hay cambios de esquema ni migraciones.

## Recorrido del contexto

1. El job entra en `runWithTenant`. El orquestador obtiene el tenant con
   `requireTenantId()` y los datos de la sesión activa de `AIExecutionContext`.
2. `ToolRunner` conserva el contexto al ejecutar una tool interna, incluso en
   el camino con reserva de ejecución y timeout.
3. `InternalToolRunner` valida que el tenant de sesión coincida con el contexto
   activo. Sin sesión, sin tenant o ante discrepancias, rechaza antes de ejecutar.
4. Las tools reciben el contexto por un argumento separado. No mezclan el input
   del modelo con la identidad. Sus schemas descartan claves inesperadas.
5. Los repositorios restringen explícitamente las consultas por tenant.
   El etiquetado vuelve a verificar el contacto dentro de la transacción y
   registra el tenant en la auditoría.

## Inventario activo

- `upsertContactProfile`: `name?`, `lastName?`, `neighborhood?`, `codigoPostal?`,
  `email?`, `interests?: string[]`, `consentGiven?: boolean`.
  Al menos un campo. Nombre de 2–80 caracteres; apellido de 1–80; colonia de
  2–120; CP de cinco dígitos; correo válido hasta 255 caracteres; hasta diez
  intereses de 1–80 caracteres. Un array vacío permite borrar intereses.
- `confirmContactRegistration`: `{}`. Confirma únicamente el contacto de sesión,
  después de comprobar pertenencia al tenant y perfil completo.
- `tagContact`: `tags: string[]`, no vacío; normaliza espacios, minúsculas y
  duplicados. `source` siempre es `ai`, asignado por el servidor.
- `assignDepartment`: `departmentSlug: string`, no vacío.
- `escalateToHuman`: `reason?: string`, hasta 500 caracteres. Devuelve
  `aiActive: false`; persiste `botEnabled: false` y `attendanceMode: human`
  en `Conversation`, sin inventar una columna `aiActive`.
- `closeTicket`: `reason?` (`resolved`, `spam`, `duplicate`, `timeout`,
  `user_request`, `other`), `summary?: string` hasta 500 caracteres.
  Solo cierra el ticket activo de la conversación de sesión; no cierra la
  conversación ni admite `ticketId`.
- `validateNeighborhood`: `query: string` de 2–120 caracteres,
  `codigoPostal?: string` de cinco dígitos. Su implementación no cambia.

El catálogo `backend/src/ai/registry/internal-tool.catalog.ts` deriva los schemas
JSON de las validaciones Zod de las tools de sesión y comparte contratos entre
runtime y seed. El registry descarta claves internas sin implementación; una
configuración antigua no puede reintroducir schemas con identificadores.
Las tools externas mantienen su configuración y contrato independientes.

## Seed y despliegue

- Ventas y reclutamiento incluyen perfil, confirmación, etiquetas, asignación,
  escalamiento y cierre de ticket.
- La validación de dirección solo se vincula a reclutamiento, como opcional.
- `soporte_humano` incluye escalamiento, cierre de ticket y etiquetas.
- Se retiran las tools municipales, el envío directo desde IA y el cierre
  duplicado de conversación. El outbox de servicios sigue independiente.
- Los registros históricos del seed que ya no tienen implementación se
  desactivan por ID; no se borran auditorías ni historial de llamadas.
- La confirmación comercial usa una clave nueva, sin alias de tool anterior.
  Se conserva su transición FSM existente `REGISTERING → CLOSED`.

Los cambios del seed no se aplican a una base por compilar el backend. Este
trabajo no ejecuta el seed ni modifica configuraciones persistidas de tenants
fuera del entorno de desarrollo. Antes de habilitar las tools nuevas en un
entorno existente, sincronizar su catálogo y vínculos mediante la operación
administrativa autorizada de ese entorno.

## Verificación

Las pruebas cubren intentos de suplantar identidad, contexto ausente o cruzado,
datos parciales, creación por teléfono del tenant, dirección, confirmación,
etiquetado, horarios y handoff. La suite unitaria no sustituye pruebas contra
PostgreSQL real; si no se ejecutan, deben informarse por separado.

### Resultados observados

- Build, typecheck de producción, typecheck de tests y typecheck del seed:
  aprobados. ESLint completo aprobado; quedó una advertencia previa en
  `backend/src/database/prisma.ts`.
- Suite completa inicial: 201 suites aprobadas, 4 fallidas y 1 omitida;
  1980 pruebas aprobadas, 13 fallidas y 2 omitidas.
- Los fallos se corrigieron en un lote. Las cuatro suites afectadas se
  reejecutaron: 72/72 pruebas aprobadas.
- Los probes independientes se incorporaron como tres suites de regresión:
  28/28 pruebas aprobadas; typecheck de tests y lint focalizado aprobados.
- El verificador independiente detectó una regresión en el nombre público
  configurado de una tool. Se eliminó esa sobreescritura y su recheck de
  compatibilidad interna/externa pasó: 2/2.
- Se conservan las pruebas ya realizadas: no se repitió la suite completa
  después del reinicio. Los resultados anteriores y los rechecks son
  ejecuciones distintas, no una única ejecución completa en verde.
- PostgreSQL real no ejecutado. Las dos pruebas omitidas pertenecen a la
  suite condicionada al emulador Pub/Sub.

## Archivos afectados

Se excluyen los cambios previos del usuario en `AGENTS.md` y `.atl/`.
Los renombres figuran como archivo anterior eliminado y archivo nuevo creado.

### Creados (14)

- `backend/src/__tests__/ai-tools/contact-profile.test.ts`
- `backend/src/__tests__/helpers/tool-session.ts`
- `backend/src/__tests__/unit/ai/tool-seed-contract.test.ts`
- `backend/src/__tests__/unit/ai/tool-session-isolation.test.ts`
- `backend/src/__tests__/unit/tool-address-regression.test.ts`
- `backend/src/__tests__/unit/tool-contract-compatibility.test.ts`
- `backend/src/__tests__/unit/tool-session-regression.test.ts`
- `backend/src/ai/core/tool-execution-context.ts`
- `backend/src/ai/registry/internal-tool.catalog.ts`
- `backend/src/ai/tools/confirm-contact-registration.tool.ts`
- `backend/src/ai/tools/tag-contact.tool.ts`
- `backend/src/ai/tools/upsert-contact-profile.tool.ts`
- `docs/saas/whatsapp-agent-tools.md`
- `odd/tasks/whatsapp-tools-tenant-context.md`

### Modificados (39)

- `.github/instructions/ai-orchestration-layer.md`
- `backend/docs/runbooks/fsm-v2-operations.md`
- `backend/prisma/seed/dev/ai-module.seed.ts`
- `backend/src/__tests__/postgres/event-visibility.postgres.test.ts`
- `backend/src/__tests__/tickets/internal-tool-runner-ticket.test.ts`
- `backend/src/__tests__/tickets/ticket-tools.integration.test.ts`
- `backend/src/__tests__/unit/ai-tool-effect-classification.test.ts`
- `backend/src/__tests__/unit/ai-tool-runner-safety.test.ts`
- `backend/src/__tests__/unit/ai-tool-runner-suspension.test.ts`
- `backend/src/__tests__/unit/ai/multimodal-pipeline.test.ts`
- `backend/src/__tests__/unit/ai/nvidia.service.test.ts`
- `backend/src/__tests__/unit/citizens.service.test.ts`
- `backend/src/__tests__/unit/fsm/assign-department-hours.test.ts`
- `backend/src/__tests__/unit/fsm/assign-department-v2.tool.test.ts`
- `backend/src/__tests__/unit/fsm/escalate-to-human.tool.test.ts`
- `backend/src/__tests__/unit/fsm/fsm-router-v2.test.ts`
- `backend/src/__tests__/unit/fsm/fsm-transitions.test.ts`
- `backend/src/__tests__/unit/fsm/orchestrator-guardrails.test.ts`
- `backend/src/__tests__/unit/fsm/tool-runner-fsm.test.ts`
- `backend/src/__tests__/unit/tools/assign-department-ticket.test.ts`
- `backend/src/__tests__/unit/tools/escalate-to-human-ticket.test.ts`
- `backend/src/ai/README.md`
- `backend/src/ai/fsm/fsm-transitions.ts`
- `backend/src/ai/orchestrator/orchestrator.ts`
- `backend/src/ai/registry/tool.registry.ts`
- `backend/src/ai/runners/internal-tool.runner.ts`
- `backend/src/ai/runners/tool.runner.ts`
- `backend/src/ai/security/tool-effect-classification.ts`
- `backend/src/ai/tools/assign-department-v2.tool.ts`
- `backend/src/ai/tools/close-ticket.tool.ts`
- `backend/src/ai/tools/escalate-to-human.tool.ts`
- `backend/src/ai/validators/tool.schemas.ts`
- `backend/src/repositories/audit.repository.ts`
- `backend/src/repositories/citizen.repository.ts`
- `backend/src/repositories/department.repository.ts`
- `backend/src/repositories/event.repository.ts`
- `backend/src/repositories/tagging.repository.ts`
- `backend/src/services/audit.service.ts`
- `docs/ia-module-infrastructure.md`

### Eliminados (14)

- `backend/src/__tests__/ai-tools/createCitizen.test.ts`
- `backend/src/__tests__/ai-tools/sendMessage.test.ts`
- `backend/src/__tests__/ai-tools/tagCitizen.test.ts`
- `backend/src/__tests__/unit/ai/get-weekly-events.tool.test.ts`
- `backend/src/__tests__/unit/fsm/close-conversation-tool.test.ts`
- `backend/src/__tests__/unit/tools/close-conversation-ticket.test.ts`
- `backend/src/ai/tools/close-conversation.tool.ts`
- `backend/src/ai/tools/confirm-citizen-registration.tool.ts`
- `backend/src/ai/tools/create-citizen.tool.ts`
- `backend/src/ai/tools/get-municipal-info.tool.ts`
- `backend/src/ai/tools/get-weekly-events.tool.ts`
- `backend/src/ai/tools/send-message.tool.ts`
- `backend/src/ai/tools/tag-citizen.tool.ts`
- `backend/src/ai/tools/update-citizen-profile.tool.ts`

### Sin cambios de estructura de datos

`backend/prisma/schema.prisma` y las migraciones permanecen intactos.
