# W4_OPTIMIZATION_COMPARISON.md — Comparación de optimizaciones (W4.3-R)

**Estado:** W4.3-R ejecutado en alcance local/versionado.  
**Rama:** `develop` · **HEAD:** `ef470eeb164f263dbfe2827ab73f46c6e65747af`.

## 1. Configuraciones comparadas

| Config | Intervalos | Índices | SQL/min (reposo) | Δ vs base |
|---|---|---|---:|---:|
| C0 (control) | originales | ninguno | 783 | — |
| C1 (bulk) | bulk 5 s | ninguno | 454 | −42,0 % |
| C2 (bulk+campañas) | bulk 5 s, campañas 2 s | ninguno | ~751+bulk | −46,1 % aprox. |
| C4 (final candidata) | bulk 5 s, campañas 2 s, media 10 s, export 5 s | inbox, export, realtime (cond.) | 374 (intervalos) | −52,2 % (intervalos) |

## 2. Efecto atribuible a intervalos vs índices

- Intervalos: reducción de SQL/min en reposo (783 → 374, −52,2 %). Realtime intacto (120 SQL/min).
- Índices: reducción de buffers y tiempo por consulta (inbox −53 % exec, realtime −83 % buffers, export −46 % exec). No cambian SQL/min de reposo.
- No se asume aditividad sin medición conjunta (pendiente si se autoriza).

## 3. Decisión

Ver `W4_OPTIMIZATION_DECISION_GATE.md` y `W4_FINAL_DECISION_VALIDATION.md`. Recomendación mínima: bulk 1→5 s (+ campañas/media opcionales) + índices inbox y export (realtime condicionado).