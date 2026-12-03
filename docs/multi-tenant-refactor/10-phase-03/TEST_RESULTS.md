# Resultados de pruebas · Fase 03

| Control | Línea base Fase 02 | Evidencia de Fase 03 |
|---|---:|---|
| Backend unitario | 1.730 aprobadas, 2 omitidas | 1.732 aprobadas en 178 suites. Las dos preexistentes se ejecutaron con Pub/Sub emulado. |
| Frontend Vitest | 663 aprobadas | 665 aprobadas en 109 archivos, incluidas las dos nuevas. |
| Frontend estructural | 4 | 4 aprobadas. |
| PostgreSQL legacy y Pub/Sub | 75 | 75 aprobadas en 12 suites. |
| HTTP SaaS | 22 | 30 aprobadas en cuatro suites (22 previas + 8 nuevas), ninguna omitida. El primer entorno omitió la URL de plataforma; se corrigió el fixture con un login separado y se repitió la suite completa. |
| Prisma, tipado, lint y builds | Aprobados | Ambos esquemas y clientes, tipado backend (también pruebas) y frontend, lint y builds aprobados. Backend mantiene 14 advertencias heredadas, sin errores. |

## Matriz nueva

La [matriz PostgreSQL](../../../backend/src/__tests__/saas/conversation-isolation.postgres.test.ts) cubre dos empresas, dos líneas por empresa, el mismo teléfono, identidades exclusivas, una con dos membresías, una con acceso a una sola línea y una desactivación. Los casos observados:

1. **Consultas:** aislamiento de línea y empresa, búsqueda literal, filtros, conteos, cursores, IDs ajenos y errores uniformes.
2. **Integridad:** contacto/línea ajena, mensaje o estado de otro scope, ticket de otra conversación, meta incoherente, reasignación de línea, idempotencia, versiones y adjuntos cruzados.
3. **Concurrencia:** seis intentos de creación canónica y apertura de ticket, reapertura concurrente sin duplicación y conservación de historial.
4. **Autorización:** asignación por membresía/grant, marcador de lectura propio, metadata pública mínima, línea desactivada conservada, protocolo sin contexto, rol runtime real y pool de una conexión.
5. **Frontera:** ausencia de escrituras HTTP, workers SaaS, envío, recepción y descarga.

Las [pruebas frontend](../../../frontend/tests/shared/saas/conversation-history.test.tsx) simulan el cambio de empresa y de línea con respuestas demoradas, verifican descarte y ausencia de controles operativos. Se observaron RED en el checkpoint y GREEN tras implementar. No se aumentaron timeouts ni se usaron servicios reales de Meta. No se ejecutó una pasada manual en navegador.
