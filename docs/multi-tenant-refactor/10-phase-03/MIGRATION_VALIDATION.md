# Validación de migraciones

**Aprobada en PostgreSQL 16 descartable.** Se emplearon roles de migración y runtime separados y Prisma 5.22.0 desde una imagen local. No hubo conexiones a producción.

| Camino | Evidencia |
|---|---|
| Legacy desde cero | 60 migraciones aplicadas; esquema previo sin modificaciones. |
| SaaS desde cero | 7 migraciones aplicadas; la única incorporación es `00000000000006_conversation_isolation`. |
| Upgrade poblado | Primero se aplicaron las seis migraciones del checkpoint, luego catálogo/fixtures, y finalmente sólo la migración 06. Se conservaron dos tenants y el módulo operativo siguió no disponible. |
| Esquema Prisma | Ambos esquemas válidos y ambos clientes generados. `prisma migrate diff --exit-code` no detectó diferencias para el esquema SaaS. |
| Catálogo PostgreSQL | 10 tablas nuevas con RLS habilitada y forzada; 18 FKs compuestas; índices únicos parciales de conversación canónica, conversación activa y ticket activo. Tres planes poblados quedaron habilitados para el módulo separado de historial. |

Además, se ejecutaron los controles SQL previos de núcleo, branding, vertical CRM y rol runtime. La [matriz de Fase 03](../../../backend/src/__tests__/saas/conversation-isolation.postgres.test.ts) prueba restricciones y RLS bajo roles reales, no sólo la presencia de objetos en el catálogo.
