# Preflight del piloto · comprobación sin Meta

**Resultado de Fase 04.4-A:** el candidato permite comprobar controles en seco. Un preflight local no autoriza ni valida la recepción real. Si una condición no se puede demostrar, registrar **PENDIENTE** y mantener cerrado el tráfico. No cambiar indicadores para forzar una comprobación satisfactoria.

## Cómo registrar la evidencia

| Estado | Qué demuestra |
| --- | --- |
| **PENDIENTE** | El activo no se inventarió en esta fase, la prueba no se hizo o el resultado fue negativo o inconcluso. No permite abrir tráfico. |
| **PRESENTE** | El custodio confirmó existencia en el inventario privado o en el gestor de secretos, sin revelar su valor. No demuestra que funcione. |
| **VALIDADO LOCAL** | Hay evidencia reproducible del control en una composición aislada. Diferenciar siempre fixture seco de infraestructura prevista para el piloto real. |
| **VERIFICADO PROVEEDOR** | Una operación de Meta autorizada por separado confirmó el activo, permiso o comportamiento específico. No usar este estado en 04.4-A. |

Registrar fecha UTC, versión, alias del entorno, responsable, estado y referencia de evidencia operativa. Mantener fuera de Git, chat y logs los valores, la lista de contactos, los identificadores de sesión y las respuestas crudas. La configuración general de SaaS devuelve `operational: false` y `providerValidation: not_verified`; `credentialsConfigured: true` indica tres entradas cifradas registradas, no una comprobación de vigencia, permisos ni conexión con Meta.

## Orden de comprobación

1. **Aislar antes de consultar.** Usar el SHA del checkpoint, un entorno desechable con red privada o sin salida, PostgreSQL propio y recursos sintéticos. No cargar archivos `.env` privados, reutilizar identidad de producción, levantar el servidor legacy para simular recepción ni usar una conexión remota. Leer el [inventario de activos](META_TEST_ENVIRONMENT.md#inventario-verificable-de-fase-044-a).
2. **Comprobar la autoridad durable.** Aplicar el bloque de solo lectura de abajo sobre la base desechable ya migrada con los identificadores internos de su fixture. Una instalación sin designación debe dar estado cerrado; esto no acredita un ámbito real ni es una orden para armarlo.
3. **Comprobar la separación funcional.** Ejecutar o contrastar las suites de admisión, piloto, adjuntos y observación indicadas abajo en el archivo Git aislado. Documentar como pendiente cualquier capacidad válida solo en el sustituto de pruebas; no promover el resultado a `VERIFICADO PROVEEDOR`.
4. **Decidir.** Sin composición de recepción real, prueba negativa de egreso y autorización separada, el veredicto de apertura es **NO-GO**. No registrar un callback ni usar Graph API para completar esta lista.

## Lista de aceptación sin efectos externos

| Control | Evidencia reproducible y condición |
| --- | --- |
| Modo de ejecución | Revisar [arranque SaaS](../../../../backend/src/saas/server.ts) y [composición de simulación](../../../../backend/src/saas/whatsapp-events/simulation.ts): el servidor habitual no instala la composición; esta exige origen de loopback, rechaza `production` y admite un proveedor simulado. El receptor de prueba solo monta POST en su [ruta de simulación](../../../../backend/src/saas/whatsapp-events/ingress.ts). El GET de desafío real queda **PENDIENTE**; no usar el webhook legacy como sustituto ni apuntar a él. |
| Separación de producción | Verificar explícitamente que proyecto, red, base, identidades, secretos, almacenamiento y canal de alertas sean exclusivos del piloto. En el fixture solo se usan imágenes locales, PostgreSQL y emulador Pub/Sub en red privada; no es evidencia de que el entorno real esté aprovisionado. Sin inventario reconciliado o prueba de egreso que deniegue el host de Graph, **PENDIENTE**. |
| Tenant, integración, WABA y línea | Comparar los cuatro UUID internos con el inventario privado y corroborar en la misma cadena la coincidencia App ID → WABA ID → Phone Number ID. El bloque SQL verifica pertenencia, estado de tenant/integración y existencia de una sola designación persistida con esos IDs. Un número visible o un ID válido por sí solo no es evidencia de propiedad. |
| Operador autorizado | Confirmar sesión vigente, usuario activo y autorización de plataforma; probar por separado que `nexo_worker` y `nexo_runtime` no tienen el port de operador. La [lectura de estado del operador](../../../../backend/src/saas/whatsapp-events/pilot-operator.ts) comprueba identidad/sesión, no requiere imprimirlas. Designar operador y suplente reales sigue pendiente. |
| Lista de destinatarios | Verificar dos como máximo, identificadores canónicos sin duplicados y consentimiento privado. La lista útil para futuros despachos debe tener al menos uno; en recepción pura una lista vacía no autoriza envíos. Comprobar coincidencia con el fixture privado y probar denegación en [la suite de seguridad](../../../../backend/src/__tests__/saas/whatsapp-pilot-safety.postgres.test.ts). Registrar solo tamaño y coincidencia. |
| Cuotas | Confirmar en la misma suite el límite de un intento en curso, ventana móvil de 60 s, diez intentos por día UTC, persistencia bajo concurrencia y cargo de `unknown`. La comprobación SQL sólo muestra restricciones y estado actual, no sustituye las pruebas de fronteras. |
| Suspensión y despacho bloqueado | Consultar el estado autenticado con el port del operador. Cero designaciones equivale a deshabilitado; una designación debe aparecer suspendida para el inicio. Una consulta imposible, función ausente o resultado ambiguo se registra como «no confirmado». En una futura prueba de solo recepción exigir además que falten el adaptador/worker de envío y la credencial de mensajería en el receptor y que su egreso al proveedor esté bloqueado; verificar que no haya rutas alternas ni reactivación por credenciales o reinicio. |
| PostgreSQL | Comprobar conexión al destino aislado, migraciones aplicadas, RLS habilitada y forzada en las tablas de piloto; utilizar los resultados del conjunto SaaS de aislamiento de pool y ACK durable. No conectar a un host no confirmado. |
| Pub/Sub | Usar emulador exclusivo para ver persistencia y recuperación por sondeo pese a error de publicación. Para el entorno futuro corroborar identidad y tópico/suscripción de prueba; no validar acceso al broker real en este preflight. |
| Almacenamiento | Ensayar lecturas autorizadas con fixtures en [la suite de recibos y medios](../../../../backend/src/__tests__/saas/whatsapp-receipts-media.postgres.test.ts). En piloto verificar en el inventario que el bucket sea privado, separado, con identidad de mínimo privilegio, retención y cifrado. Sin esa evidencia dejar **PENDIENTE**. Primera etapa de recepción: descarga y worker multimedia apagados. |
| Observabilidad | Ejecutar [la prueba de la proyección de telemetría](../../../../backend/src/__tests__/saas/whatsapp-pilot-telemetry.postgres.test.ts): ámbito ajeno sin resultado y privilegios restringidos. Confirmar mediante fixture positivo que se ven suspensión, intentos y pendientes sin exponer identidades. Evidencia de alertas y señales por causa aún no comprobadas fuera de simulación. |
| Campañas e IA inactivas | Comprobar en catálogo SaaS `whatsapp.campaigns` e `ai_agents` no disponibles y, separadamente, ausencia de procesos, credenciales, endpoints y egreso de campañas/IA en el inventario del entorno. Una de esas pruebas no sustituye a la otra; un dato desconocido bloquea. |

## Comprobación SQL de solo lectura · entorno desechable

Ejecutar dentro del contenedor de pruebas, sobre el socket ya aislado y como rol de inspección `nexo_migrator` únicamente para este fixture sintético. Iniciar `psql -X -U nexo_migrator -d nexo_phase01_saas_test` y definir ahí las variables `pilot_tenant`, `pilot_integration`, `pilot_account`, `pilot_line`, `pilot_operator` y `pilot_session` con UUID de prueba; no utilizar credenciales ni valores del entorno real. Sin fixture designado, el resultado esperado es `initially_closed = true` y `scope_matches = false`; **no** se simula una autorización inexistente. Un error detiene el preflight.

```sql
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '3s';
SET LOCAL lock_timeout = '1s';

DO $fixture_only$
BEGIN
  IF current_database() <> 'nexo_phase01_saas_test'
     OR current_setting('cluster_name', true) IS NULL
     OR current_setting('cluster_name', true) NOT LIKE 'nexo-phase01-phase%'
     OR current_user <> 'nexo_migrator' THEN
    RAISE EXCEPTION 'Expected the isolated synthetic SaaS fixture';
  END IF;
END;
$fixture_only$;

WITH cfg AS (
  SELECT c.* FROM saas.whatsapp_pilot_controls c WHERE c.id = 1
), operator AS (
  SELECT EXISTS (
    SELECT FROM saas.platform_admins a
    JOIN saas.users u ON u.id = a.user_id
    JOIN saas.refresh_sessions s ON s.user_id = u.id
    WHERE (u.id, s.id) = (:'pilot_operator'::uuid, :'pilot_session'::uuid)
      AND a.active AND u.status = 'active' AND s.revoked_at IS NULL
      AND s.expires_at > statement_timestamp() AND s.authz_version = u.authz_version
  ) AS current_operator
)
SELECT EXISTS (
    SELECT FROM cfg c
    JOIN saas.tenants t ON t.id = c.tenant_id
    JOIN saas.whatsapp_integrations i ON (i.tenant_id, i.id) = (t.id, c.integration_id)
    JOIN saas.whatsapp_business_accounts a ON (a.tenant_id, a.integration_id, a.id) = (t.id, i.id, c.account_id)
    JOIN saas.whatsapp_lines l ON (l.tenant_id, l.account_id, l.waba_id, l.id) = (t.id, a.id, a.waba_id, c.line_id)
    WHERE (c.tenant_id, c.integration_id, c.account_id, c.line_id) =
          (:'pilot_tenant'::uuid, :'pilot_integration'::uuid, :'pilot_account'::uuid, :'pilot_line'::uuid)
      AND t.status = 'active' AND i.enabled AND l.enabled AND a.meta_app_id = i.meta_app_id
  ) AS scope_matches,
  (SELECT current_operator FROM operator) AS operator_session_valid,
  NOT EXISTS (SELECT FROM cfg WHERE armed_until > statement_timestamp()) AS initially_closed,
  (SELECT cardinality(recipients) FROM cfg) AS recipient_count,
  (SELECT count(*) = 3 AND bool_and(relrowsecurity AND relforcerowsecurity)
   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'saas' AND c.relname IN
     ('whatsapp_pilot_controls', 'whatsapp_pilot_attempts', 'whatsapp_pilot_audit')) AS pilot_rls_forced,
  (SELECT count(*) = 2 AND bool_and(NOT (technically_available AND status = 'active'))
   FROM saas.modules WHERE slug IN ('whatsapp.campaigns', 'ai_agents')) AS catalog_denies_campaigns_and_ai;
ROLLBACK;
```

`scope_matches` y `operator_session_valid` describen filas locales, no una firma, un vínculo Meta o un contacto autorizado externamente. Cualquier `NULL`, fila faltante o error debe leerse como evidencia pendiente para esa condición. Si el grupo de roles no está disponible, no usar superusuario para aparentar que pasó. Los nombres reales de los activos se comparan sólo en el inventario del custodio. No se introduce ninguna rutina de preflight en el runtime.

Comprobación de 04.4-A: el bloque exacto, con seis UUID sintéticos sin designación, devolvió `f|f|t||t|t` en el orden de las columnas mostrado y ejecutó `ROLLBACK`. Con el rol `nexo_runtime` se detuvo en la guardia antes de efectuar la consulta. Esta evidencia comprueba el filtro local y el estado inicial cerrado sin acreditar activos externos.

Repetir desde la raíz de `backend/` del archivo Git de pruebas, con sus variables **de fixture** y PostgreSQL/Pub/Sub ya aislados, el comando `npm run test:saas -- whatsapp-admission whatsapp-pilot-safety whatsapp-pilot-telemetry whatsapp-receipts-media`. Estos casos no deben crear recursos externos. Consultar [el runbook de ejecución](PILOT_EXECUTION_RUNBOOK.md) para los bloqueos entre esta validación y una futura solicitud de recepción.

## Actualización de Fase 04.4-B

El preflight real sigue **NO-GO**. El gateway aislado tiene evidencia local; esa evidencia no valida el proxy, los secretos ni la política efectiva de egreso del entorno futuro.

- **GET de desafío**: validar modo, token y challenge conforme a [WEBHOOK_CHALLENGE_VALIDATION.md](WEBHOOK_CHALLENGE_VALIDATION.md); sin persistencia, sin secretos en logs y sin activación de send. Casos locales ejecutados; la redacción de logs del proxy no se verificó en un entorno real.
- **Inicializador**: exigir `receive`+`batches` y negar `send`/`media` conforme a [RECEIVE_ONLY_INITIALIZATION.md](RECEIVE_ONLY_INITIALIZATION.md); verificar que el arranque no inicia workers de despacho ni exige credencial de mensajería saliente.
- **Suspensión diferenciada**: distinguir suspensión de despacho, suspensión de nuevos ingresos, recibos anteriores, procesamiento persistido, consulta autorizada y desafío según [ZERO_DISPATCH_GUARANTEES.md](ZERO_DISPATCH_GUARANTEES.md).
- **Entorno**: `SAAS_WHATSAPP_RECEIVE_ONLY_ENABLED` por defecto `'false'`; `SAAS_RECEIVE_DATABASE_URL` (rol `nexo_receive`) solo cuando se habilita explícitamente; `SAAS_WHATSAPP_CREDENTIALS_KEY` para abrir `app_secret`/`verify_token`.

Mientras la evidencia esté pendiente, mantener el tráfico cerrado y el veredicto **NO-GO** para activación real.

## Evidencia de Fase 04.4-B.1

La [evidencia reproducible local](INBOUND_ACCEPTANCE_REPORT.md) no satisface el preflight de un host concreto. Antes de una futura solicitud: inventario de entorno/activo y responsables; prueba de aislamiento de egreso con excepciones mínimas; evidencia de DNS, TLS y rutas permitidas del proxy; ausencia del Verify Token en acceso, errores, trazas y cuerpos; ACL efectiva y procedimiento de suspensión verificado en el entorno autorizado. No ejecutar contra Meta durante esta ronda.
