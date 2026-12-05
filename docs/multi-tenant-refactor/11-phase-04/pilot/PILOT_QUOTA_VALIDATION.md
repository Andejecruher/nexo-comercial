# Cuotas durables y concurrencia · piloto seco

- Un intento en curso por piloto.
- Una frecuencia efectiva de como máximo un intento por 60 segundos móviles.
- Diez intentos por día UTC. La aceptación o entrega no es condición de consumo.

La prueba de concurrencia debe demostrar que dos procesos no pueden reservar más cupo de forma independiente. El contador y el intento se persisten antes de autorizar la llamada, sin mantener la transacción durante la espera del proveedor. Un fallo ambiguo conserva la reserva y no habilita otro intento. Deben probarse los límites, los reinicios y la transición de día con datos sintéticos.

Véanse [límites operativos](CONTROLLED_PILOT_PLAN.md) y [resultados](PILOT_HARDENING_REPORT.md).

La [migración 17](../../../../backend/prisma/saas/migrations/00000000000017_whatsapp_pilot_safety/migration.sql) serializa la reserva con la fila de control y una restricción de intento activo único. La ventana móvil se mide desde el mayor de reserva y finalización; un intento que cruza medianoche se cuenta conservadoramente en los dos días UTC involucrados. La [suite](../../../../backend/src/__tests__/saas/whatsapp-pilot-safety.postgres.test.ts) usa dos clientes, reservas fechadas con reloj controlado de fixture, diez intentos persistidos, expiraciones y resultados fallidos o inciertos. El caso ambiguo no libera cupo ni habilita un reenvío.

**Pendiente P43-R01:** la prueba normal de concurrencia no acredita aislamiento REPEATABLE READ. No recomendar uso real mientras una instantánea anterior pueda ocultar un intento consumido.

## Actualización de Fase 04.3.1

La reserva y la liquidación actualizan la tupla de control. La prueba 04.3.1 diferencia conversaciones, reproduce la reserva doble del checkpoint y confirma que una instantánea anterior no obtiene una segunda reserva. Véase el [informe de concurrencia](PILOT_CONCURRENCY_REMEDIATION_REPORT.md).
