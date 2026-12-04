# Verificación · Fase 04

La comparación usa `saas-phase-03-validated` (`d0b88d1a`). Los controles finales pasaron en contenedores sin red externa. El resultado funcional no sustituye la [revisión adversarial](SECURITY_VALIDATION.md).

| Control | Checkpoint Fase 03 | Fase 04 |
| --- | ---: | ---: |
| Backend Jest con Pub/Sub de loopback | 1.732 | **1.748** en 181 suites |
| Frontend Vitest | 665 | **666** en 109 archivos |
| Frontend estructural | 4 | **4** |
| PostgreSQL legacy con Pub/Sub | 75 | **75** en 12 suites |
| SaaS PostgreSQL y HTTP | 30 | **46** en 7 suites |

No hubo omisiones en las ejecuciones aprobadas. Pasaron ambos esquemas y generación Prisma; 60 migraciones legacy y 14 SaaS desde cero; upgrade poblado; catálogo RLS; `migrate diff` sin diferencias; tipado de código y pruebas, lint y builds de backend y frontend. Backend conserva 14 advertencias heredadas.

## Cobertura observada

- [Evento, lote, fencing, despacho y asignación](../../../backend/src/__tests__/saas/whatsapp-events.postgres.test.ts): cuatro combinaciones de empresa/línea con el mismo teléfono; deduplicación; generación, expiración, takeover, acotación y cancelación; creación atómica; reintento, rechazo y estado desconocido; carrera de revocación; recorrido HTTP firmado con el emulador y proveedor de simulación.
- [Recibos y archivos](../../../backend/src/__tests__/saas/whatsapp-receipts-media.postgres.test.ts): línea, empresa, destinatario inmutable, deduplicación, precedencia, recuperación, leases y acceso a archivos revocado.
- [WebSocket distribuido](../../../backend/src/__tests__/saas/whatsapp-realtime.postgres.test.ts): dos instancias, commit frente a rollback, revocación durante un envío, expiración de sesión y logout. [Frontend](../../../frontend/tests/shared/saas/conversation-history.test.tsx): descarte de resultados tardíos al cambiar empresa o línea.
- La infraestructura de Pub/Sub se probó directamente en la API del emulador (creación, publicación, recepción y ACK). El recorrido con la aplicación usa el broker y el barrido de base; ese recorrido por sí solo no aísla el efecto del broker ni demuestra recuperación con un fallo deliberado de publicación contra PostgreSQL real.

## Repeticiones

La primera regresión frontend tuvo un fallo en un test de invitaciones ajeno al cambio; dos repeticiones secuenciales pasaron sin alterar el test. Una repetición SaaS en la base ya mutada falló por datos preexistentes de la fixture; sobre una base nueva pasaron los 46 casos. La edición de parámetros de medios mantuvo los valores y alcance, pero cambió la representación del SQL en el mock: se actualizó sólo la aserción de esa representación, se comprobó el camino real en PostgreSQL y se repitieron las 181 suites.

No se usaron credenciales de Meta ni servicios reales. La matriz no acredita todavía los escenarios abiertos de la revisión ni las pruebas de aceptación adicionales que éstos requieren.

El manifest de ejecución backend final es `5cfba03b88e8f1997988fd1609bfff18b9114e92256b1fa87e8ff04692003c2b`: respecto del candidato de revisión, sólo cambia la prueba unitaria que comprueba la representación del SQL de medios.

## Verificación independiente de requisitos

S1, S2 y S6 comprobados por inspección y evidencia funcional; la orquestación normal de S4 se comprobó, con el recontacto de una conversación resuelta pendiente de corroboración. S3, S5, S7, S8 y S9 no se dan por cerrados: quedan la equivalencia temporal del batching, la distinción entre reintentos agotados y rechazo, invalidación de la lista de línea y pruebas específicas de cola frente a revocación concurrente y fallo deliberado de publicación con PostgreSQL. Un único hallazgo HIGH fue corroborado por ambos jueces; véase [ronda 1](SECURITY_VALIDATION.md).


## Regresión de la corrección JD-01

- La ejecución final pasó **1.757/1.757 pruebas backend en 182 suites**, sin omisiones. Pasaron el tipado de código y pruebas, lint (14 advertencias heredadas, cero errores) y el build.
- Se reprodujeron las cinco aserciones fallidas sobre el despacho sin límite y el sondeo compartido. Las nueve pruebas unitarias de la corrección cubren el vencimiento, resultados tardíos, la continuidad de las etapas, notificaciones de error y el orden del bombeo manual.
- En una base nueva con PostgreSQL 16 y Pub/Sub de loopback pasaron 46/46 pruebas SaaS. La consulta independiente verificó directamente que el único despacho vencido quedó en `unknown`: un intento, ningún lease, ningún identificador externo y cero filas de estado `sent`.
- El resultado de la revisión y los límites no cubiertos se registran en [validación de seguridad](SECURITY_VALIDATION.md). No se reejecutaron los controles frontend ni PostgreSQL legacy para esta corrección: no hubo cambios en esos componentes.

## Fase 04.1 · candidato estabilizado

| Control | Fase 03 | Fase 04 tras JD-01 | Fase 04.1 |
| --- | ---: | ---: | ---: |
| HTTP y PostgreSQL SaaS | 30 | 46 | **63**, 10 suites, ninguna omitida |
| PostgreSQL legacy con Pub/Sub | 75 | 75 | **75**, 12 suites, ninguna omitida |

La comparación detectó que agregar las dos pruebas de tiempo real había sustituido por error la suite previa no versionada. Se restauraron los seis casos originales y las dos pruebas nuevas quedaron en un archivo distinto. El resultado de 63/63 reúne ambos grupos.

Las pruebas de recuperación separan el timeout del proveedor y la respuesta tardía del bloqueo PostgreSQL (`55P03`), el límite de sentencia (`57014`) y la adquisición (`P2028`). Una confirmación perdida se inyectó después de un commit real; no se simuló una partición de red. También se observaron rollback efectivo, limpieza del lease, rechazo de tokens vencidos, continuidad de lotes y cierre del sondeo.

El E2E comprobó primero publicación y recepción en el emulador; después eliminó el tópico y verificó el fallo de publicación y la recuperación por sondeo de dos líneas, un único despacho y su recibo. Otra prueba observó el lock de revocación de rol mediante `pg_blocking_pids`: al confirmar la revocación, la solicitud quedó denegada sin crear un trabajo. Incluye H1–H4, RLS e aislamiento del pool.

Frontend: 669/669 pruebas en 109 archivos (666 en Fase 04 y 665 en Fase 03); 4/4 controles estructurales. Pasaron tipado, lint y build de frontend. Ambos esquemas Prisma validaron y generaron cliente; pasaron el tipado de backend (código y pruebas), lint con 14 advertencias heredadas y el build.

Backend: 1.757/1.757 pruebas en 182 suites (1.757 post-JD-01 y 1.732 en Fase 03). No hubo pruebas omitidas en la regresión final. [Revisión adversarial y comprobación funcional independiente](SECURITY_VALIDATION.md).
