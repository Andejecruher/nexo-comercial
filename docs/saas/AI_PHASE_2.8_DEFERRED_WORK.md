# Phase 2.8 — Deferred Work Register (reorientación 2026-12-15)

La reorientación a SaaS local **difiere** el trabajo avanzado de IA; no lo cancela ni lo aprueba comercialmente. Cada ítem conserva sus documentos, gates y condiciones en `docs/saas/multi-tenancy/`.

| Trabajo                                                       | Estado al diferir                                                      | Condición para retomar                                                                                             | Bloqueos que siguen abiertos                                                                 |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| 2.8F.5.4.3+ (evidence/value support, extracción estructurada) | 2.8F.5.4.2 aceptado localmente, default-off; F.5.4.3 no iniciado       | Decisión de cross-schema mapping (brand→make, etc.) + aprobación de alcance                                        | RB-AI-\* en `COMMERCIAL_ROLLOUT_BLOCKERS.md`                                                 |
| Evaluación de modelos IA reales                               | No autorizada; solo corpus sintético                                   | Experimento sintético aprobado, credenciales efímeras, sin datos reales                                            | D-REVIEW, RB-AI-SECRETS, RB-IDENTITY                                                         |
| IA conversacional real / multicotizador real                  | Backend diferido (quotations/documents/external-effects), gates en off | Gates comerciales + evidencia de aislamiento por tenant                                                            | RB-AI-CONTEXT, RB-AI-QUOTA, RB-BOT                                                           |
| Browser automation, RAG, integraciones externas avanzadas     | Diseño/inventario; sin habilitación                                    | ADR + presupuesto + identidad de servicio                                                                          | RB-LEGACY, RB-LIMITS, RB-CAPACITY                                                            |
| Habilitación comercial productiva                             | **Bloqueada**                                                          | Revisión independiente firmada + decisiones de producto/legal (consentimiento, opt-out, retención, reconciliación) | D-CONSENT, D-OPTOUT, D-RET, D-REC, D-HIST, D-PUBLIC, P-006, RB-SCHED, RB-SIGNED-URL, RB-INV… |

## Reglas durante la fase SaaS local

- Nada de 2.8 se habilita «de paso» al integrar pantallas del workspace: documentos/cotizaciones/IA aparecen deshabilitados o simulados de forma transparente.
- Los toggles de capacidad de plataforma (`ai_execution`, `workflows_execution`, `external_tools`, `provider_reconciliation`, `human_approval`) pueden mostrarse, pero el gate global sigue gobernando la efectividad; habilitar una fila no aprueba uso comercial.
- Este registro no cierra ningún bloqueante de `COMMERCIAL_ROLLOUT_BLOCKERS.md`.
