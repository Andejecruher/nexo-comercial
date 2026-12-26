Visor de inspección de trazas de IA — `feat/ai-conversation-trace-cut-1`.
Entrega local (`ask-on-risk`); Jest y Vitest. Estimación: 1000 líneas entre implementación y pruebas.

## Specs
S1. «En `openai.provider.ts` y `anthropic.provider.ts`, extrae si el proveedor devuelve razonamiento (`reasoning_content` / `reasoning` / bloques `thinking`) y pásalo en `AIResponse` como `reasoning?: string`.»
S2. En `llm_call`, guardar `messagesSent`, `toolsOffered`, `reasoning`, `assistantText` y `toolCallsRequested` en `AiTraceStep.metadata` («sanitizado y truncado a un límite seguro, ej. 16 KB por paso, nunca bloqueando el turno»).
S3. «NO modifiques `AiToolCall.inputPayload` ni `outputPayload` en BD (la guarda de reejecución depende de ellos).» Exponer el detalle de herramientas y la entrada, instrucciones y salida del run mediante el endpoint protegido por `ai_traces.view`, con auditoría y redacción; devolver `null` para datos de captura no disponibles.
S4. En `/admin/tickets/[id]`, mostrar encabezado por ejecución, estado real de WhatsApp, «Todo», «LLM», «Tools», «Estado», «Errores» y «Expandir / Colapsar todo». Distinguir mensaje recibido, enrutamiento, LLM con «Enviado al agente», «Razonamiento» y «Salida del LLM», tool con JSON copiable, FSM y respuesta final.
S5. «Conserva el comportamiento ya verificado al revocar `ai_traces.view` (la pestaña desaparece, se cancela la consulta en curso y no se rompe el historial del ticket).» Verificar con Jest, Vitest, typecheck, lint y builds.

## Tasks
- T1 · S1–S2 · captura por proveedor y por iteración · delegado, superficie independiente de la lectura · RED/GREEN y recheck observados
- T2 · S3, S5 · redacción compartida, DTO, auditoría y entrega · inline, riesgo seguridad · RED/GREEN, PostgreSQL y recheck observados
- T3 · S4–S5 · visor y regresiones · delegado, sobre contrato fijado · 15 pruebas enfocadas y suite Vitest completas

## Log
L1. Actúa como arquitecto full-stack senior en Nexo Comercial. Vamos a mejorar el visor de "Trazas de IA" en `/admin/tickets/[id]` (backend + frontend) para que sea fácil inspeccionar qué se envió al agente LLM, ver su razonamiento cuando el proveedor lo devuelva, y distinguir visualmente de inmediato entre entrada del usuario, llamadas al LLM, invocaciones a tools (con argumentos y respuestas), cambios de estado FSM y respuesta final.

IMPORTANTE ANTES DE EDITAR:
- Inspecciona la implementación actual del visor (commits recientes de `Tickets → Detalle → Trazas de IA`, el endpoint de trazas, `ai-trace.recorder.ts`, los adaptadores LLM `openai.provider.ts` / `anthropic.provider.ts`, y los componentes del frontend en `/admin/tickets/[id]`).
- NO modifiques `AiToolCall.inputPayload` ni `outputPayload` en BD (la guarda de reejecución depende de ellos).
- **Seguridad obligatoria:** Al exponer payloads de inspección en la API, aplica siempre redacción estricta de secretos: nunca devolver `Authorization`, `Cookie`, `x-api-key`, `apiKey`, `token`, `secret`, `password`, `externalHeaders`, `externalAuthEnvKey`, credenciales de `CommunicationLine` ni query params sensibles de URLs externas.

Ejecuta los cambios en 2 bloques:

### BLOQUE 1 — Backend: Captura y exposición segura de entrada, razonamiento y detalle de tools
1. **Captura en adaptadores LLM y `AiTraceRecorder`:**
   - En `openai.provider.ts` y `anthropic.provider.ts`, extrae si el proveedor devuelve razonamiento (`reasoning_content` / `reasoning` / bloques `thinking`) y pásalo en `AIResponse` como `reasoning?: string`.
   - En `orchestrator.ts` / `AiTraceRecorder`, al registrar cada paso `llm_call`, guarda en `AiTraceStep.metadata` (sanitizado y truncado a un límite seguro, ej. 16 KB por paso, nunca bloqueando el turno):
     - `messagesSent`: arreglo compacto de `{ role, contentPreview, toolCallId?, toolName? }` enviado en esa iteración (para el `system` prompt, guarda referencia/preview o usa `AiRun.promptSnapshot` para no duplicarlo en cada iteración).
     - `toolsOffered`: lista de nombres de tools ofrecidas en esa llamada (`string[]`).
     - `reasoning`: texto de razonamiento si el modelo lo devolvió (o `null` si el modelo no emite reasoning).
     - `assistantText`: texto intermedio o final producido en esa iteración.
     - `toolCallsRequested`: lista `{ id, name }` que pidió el modelo en esa iteración.

2. **Exposición en el endpoint de trazas de ticket:**
   - Extiende el DTO de respuesta del endpoint de trazas del ticket (protegido por `ai_traces.view` + acceso al ticket del tenant activo, auditado con `AuditService.log`) para incluir de forma clara y redactada:
     - En cada run: `inputMessage` (qué escribió el usuario), `promptSnapshot` (qué instrucciones de sistema se enviaron, redactado de secretos), `modelResponse` (qué respondió finalmente el agente).
     - En cada paso `llm_call`: `messagesSent`, `toolsOffered`, `reasoning`, `assistantText`, `toolCallsRequested`, además de modelo, tokens, latencia y `finishReason`.
     - En cada paso `tool_call`: `toolName`, `toolKind` (`internal` | `external`), `status`, `durationMs`, `httpStatus` (si externa), **`input` (argumentos redactados de secretos)** y **`output` (respuesta redactada y truncada)** — en tools externas seguir ocultando headers/credenciales y URL con query strings sensibles.
   - Mantén compatibilidad limpia con runs antiguos que no tengan `messagesSent` o `reasoning` (devolver `null` sin romper el frontend).

### BLOQUE 2 — Frontend: Rediseño visual del visor en `/admin/tickets/[id]`
Rediseña el componente de la pestaña **Trazas de IA** usando los componentes existentes de shadcn/ui, Tailwind 4 e íconos Lucide, priorizando escaneabilidad inmediata:

1. **Barra superior por ejecución (Run Card Header):**
   - Muestra de un vistazo: hora, tópico, modelo, duración total, tokens totales, cantidad de tools llamadas, badge de estado (`Completado`, `Error`, `Escalado`) y estado de entrega WhatsApp (`Enviado / Entregado / Leído / Fallido`).
   - Agrega filtros rápidos para el timeline del run: `Todo`, `LLM`, `Tools`, `Estado`, `Errores` + botón `Expandir / Colapsar todo`.

2. **Bloques visuales diferenciados por tipo (Timeline vertical con línea conectora e íconos):**
   - **Mensaje recibido (Usuario):** tarjeta azul suave con ícono `User` mostrando exactamente qué escribió el cliente.
   - **Enrutamiento:** pill compacto gris/pizarra con ícono `GitBranch` (`Tópico X · por keyword/default · Prompt vN`).
   - **Llamada al LLM (`LLM #1`, `LLM #2`...):** tarjeta con borde izquierdo índigo/morado e ícono `Sparkles`/`Cpu`, mostrando modelo, latencia y tokens. Al expandir tiene sub-pestañas claras:
     - **Enviado al agente:** muestra el System Prompt (colapsable) + lista de mensajes enviados en esa iteración + chips de tools ofrecidas.
     - **Razonamiento:** bloque visual estilizado (tono violeta suave con ícono `Brain`) si `reasoning` existe; si el modelo no emitió razonamiento, mostrar nota discreta *"Este modelo no expone razonamiento interno"*.
     - **Salida del LLM:** texto generado y/o lista de tools que decidió invocar.
   - **Llamada a Tool:** tarjeta con borde izquierdo ámbar/naranja e ícono `Wrench` (o `Globe` si es externa) con badge de estado (`OK` verde, `Bloqueada` amarillo, `Error` rojo) y tiempo en ms. Al expandir muestra en 2 bloques claros (con botón de copiar JSON):
     - **Argumentos enviados por la IA**
     - **Resultado devuelto por la herramienta**
   - **Transición de Estado (FSM):** tarjeta teal/esmeralda con ícono `ArrowRightLeft` mostrando el cambio `antes → después` (estado FSM, atención humana/bot y departamento).
   - **Respuesta final del agente:** tarjeta verde suave con ícono `Bot` mostrando la respuesta final entregada al usuario y el estado real de WhatsApp.

3. **Accesibilidad y no regresión:**
   - Conserva el comportamiento ya verificado al revocar `ai_traces.view` (la pestaña desaparece, se cancela la consulta en curso y no se rompe el historial del ticket).
   - Asegura que el visor sea responsive y usable en pantallas medianas sin desbordar JSONs largos (`overflow-x-auto` + `max-h-72`).

### Verificación obligatoria
- Actualiza/agrega pruebas en backend para confirmar:
  1. Que `reasoning`, `messagesSent`, `inputMessage`, `promptSnapshot` y args/output redactados llegan en el DTO.
  2. Que secretos (`Authorization`, `apiKey`, `externalHeaders`, credenciales) siguen siendo **redactados** en cualquier campo del DTO.
  3. Que `AiToolCall.inputPayload` en BD no fue alterado y la guarda de reejecución sigue pasando.
- Actualiza/agrega pruebas en frontend (Vitest) validando la diferenciación visual de pasos (`LLM`, `Tool`, `Razonamiento`, `Usuario`, `Respuesta`), los filtros rápidos y la expansión de argumentos/resultados.
- Corre `tsc --noEmit` (backend), `lint` y `build` de backend y frontend, Jest y Vitest.

L2. Línea base `02e885b`: el panel de mensajes queda montado al revocar permisos; el endpoint filtra por tenant y ticket. Los cambios locales previos de proveedores y orquestador se preservan.

L3. El DTO usa proyección explícita, redacción y límites en bytes. Consulta los recibos de WhatsApp por mensaje y usa el evento de outbox vinculado cuando no hay recibos; un fallo reintentable no se muestra como fallo definitivo. La prueba HTTP falló antes de incorporar la proyección y luego pasó. Las pruebas PostgreSQL confirmaron ambos payloads originales y los tests de `ToolRunner` confirmaron la guarda de reejecución.

L4. `pnpm --dir frontend test` se detuvo antes de Vitest por `components/ciudadanos has no matching route section`. El grupo está versionado en `02e885b` y no se modificó ninguna ruta del frontend. Se ejecutó Vitest directamente.

L5. Revisión independiente (riesgo 2, seguridad): detectó credenciales en JSON serializado y en razonamiento que devuelve un valor opaco, espera de persistencia en `llm_call` y un estado de entrega incierto que se confundía con un fallo. El DTO ahora procesa recursivamente el JSON serializado dentro del mismo presupuesto, la captura conserva la secuencia y contadores de forma síncrona pero redacta y escribe de forma asíncrona con credenciales de línea acotadas al run y tenant, y el visor presenta `WhatsApp: Sin confirmar` cuando corresponde.

L6. Recheck independiente: 26 pruebas de backend y 11 de frontend pasaron para los cuatro hallazgos corregidos. Verificación final: TypeScript de backend (producción y pruebas), lint y builds de ambos paquetes, Jest (2137 aprobadas, 2 omitidas), PostgreSQL de trazas (2 aprobadas) y Vitest (735 aprobadas). TypeScript de frontend conserva dos errores de `CitizenCrmStage` en `CitizenForm.tsx`; el chequeo estructural conserva el fallo descrito en L4. No hubo migraciones ni cambios a los payloads persistidos. Los cambios quedaron locales sin commits para no incorporar las ediciones previas superpuestas en proveedores y orquestador.
