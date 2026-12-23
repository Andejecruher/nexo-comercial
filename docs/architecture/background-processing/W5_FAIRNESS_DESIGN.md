# W5.1-B2-B — Diseño de fairness multi-tenant

**Estado:** B2-B ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Diagnóstico

El reconciliador y los workers ordenan trabajo por `id` asc. Esto genera sesgo temporal a favor de tenants cuyos registros tienen IDs menores. La evidencia de W3 y W5 muestra:

- Backlog balanceado (150 por tenant): primer dispatch A 28 ms, B 82 ms, C 1122 ms.
- Backlog desbalanceado (A=8, B=2, C=1): perTenantRun = [4,0,0], [4,0,0], [0,2,1] con maxPerType=4.

No se observa starvation permanente: todos los tenants eventualmente progresan cuando el tenant dominante agota su backlog elegible en el ciclo.

## 2. Estrategias evaluadas

| Estrategia | Descripción | Riesgo | Decisión |
|---|---|---|---|
| A. Orden actual por id | Baseline | Sesgo temporal documentado | Conservado |
| B. Límite por tenant (maxPerTenant) | Acota dentro de página sesgada | Insuficiente por sí solo (página sesgada) | No implementado |
| C. Selección intercalada por tenant | Round-robin por tenantId dentro del ciclo | Requiere query compleja o cursor durable | No implementado (sin migración) |
| D. Round-robin acotado | Puntero en memoria rotativo | No durable entre reinicios | No implementado |
| E. Estructuras persistidas existentes | Ordenar por (tenantId, id) | Agrupa por tenant, no intercala | No implementado |

## 3. Decisión

**Conservar el comportamiento actual.** Razones:

1. El comportamiento actual garantiza progreso suficiente en los escenarios de aceptación (todos los tenants eventualmente progresan).
2. Las alternativas que garantizarían fairness estricta requieren persistencia adicional (cursor durable por tenant) o cambios de schema, no autorizados.
3. Un límite por tenant únicamente dentro de una página sesgada no es suficiente (documentado).
4. No se encontró starvation permanente, solo sesgo temporal (diferenciado en la validación).

## 4. Garantías preservadas

- maxPerType, paginación keyset, límites de concurrencia, orden contractual, priorización existente, claims, fencing, recuperación de leases, incertidumbre, contexto tenant/system, cuota WhatsApp, reconciliación durable.