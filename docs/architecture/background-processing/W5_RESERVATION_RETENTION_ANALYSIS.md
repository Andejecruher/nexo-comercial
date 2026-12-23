# W5.2 — Análisis de retención de reservas WhatsApp

**Estado:** W5.2 ejecutado.
**Rama:** `develop` · **HEAD base:** `4997a89`.

## 1. Estados de reserva

| Estado | Función | Eliminable |
|---|---|---|
| reserved | Reserva activa de cuota | No |
| consumed | Reserva consumida (efecto realizado) | No |
| released_pre_effect | Reserva liberada antes del efecto (cuota devuelta) | No |
| uncertain | Reserva con efecto incierto (conservador) | No |

## 2. Decisión

**No se implementa purga automática de reservas WhatsApp.** Todos los estados se conservan.

### Razones:

1. **reserved:** activa, necesaria para coordinación.
2. **consumed:** evidencia de idempotencia. Eliminar permitiría repetir un efecto comercial.
3. **released_pre_effect:** evidencia de liberación de cuota. Necesaria para auditoría.
4. **uncertain:** evidencia de efecto incierto. Requiere revisión humana. No purgar.

## 3. Propuesta futura

Si se necesita reducir el tamaño de la tabla, se puede considerar una tabla de archivo para estados terminales (consumed, released_pre_effect) con antigüedad > N días. Esto requiere autorización específica y una nueva migración. No implementado en W5.2.