# Auditoría del historial Git — consolidación SaaS final

> El candidato deriva de `14bc479`, que ya reúne `main` local y `origin/main`. No hacía falta otro merge. Los resultados y límites están en el [informe del candidato](CONSOLIDATED_CANDIDATE_REPORT.md).

## 1. Alcance y método

Auditoría de solo lectura del grafo real de ramas, commits, etiquetas y referencias relevantes para construir el candidato consolidado. Se cumplió S2: no se ejecutó `git pull` automático, no se realizó `fetch` con `--prune`, no se eliminaron ramas ni referencias y no se modificaron archivos durante la inspección inicial. No se realizó `push` ni se actualizó `main` (S10).

Comandos de inspección empleados (todos de solo lectura):

```bash
git status --porcelain
git worktree list --porcelain
git branch -avv
git show-ref
git for-each-ref 'refs/tags/*' --format='%(refname:short) %(*objectname)'
git log --all --graph --decorate --oneline
git merge-base
git merge-base --is-ancestor
git rev-list --count / --left-right --count
git diff / git diff --stat / git diff --name-only
git rev-parse '<sha>^{tree}'
git patch-id --stable
```

## 2. Referencias efectivas (ramas y tips)

| Rama | Tip | Observación |
|---|---|---|
| `main` (local) | `96505dd5ad9a29aab581e09dc9e7d22092035915` | Worktree raíz; contiene los seis primeros commits del PR, no el tip `9f34d41`. |
| `origin/main` (cacheado) | `9cc3557f1e9344d659ee6f687e20fe1a9db1211e` | Merge squash del PR #3; padre único `9ac8466`. |
| `feature/whatsapp-controlled-pilot` | `9f34d41324c3d11476c324220853b78bbcc897ab` | Head del PR #3. |
| `feature/multi-tenant-saas` | `2fc52dd3e364b2f7d26591bcb6423a6f7b9afaab` | Fase 01. |
| `feature/whatsapp-multi-tenant` | `edaf649dfa0fe61f0926a3466e16496733b43d1c` | Fase 02. |
| `feature/whatsapp-conversation-isolation` | `d0b88d1a5324d8649e0323596a8d0d0ca7d0be0b` | Fase 03. |
| `feature/whatsapp-event-processing` | `e384978f0589886242c41dd7125abdb87db09de8` | Fase 04 (simulación). |
| `integration/saas-local-docker` | `96505dd5ad9a29aab581e09dc9e7d22092035915` | Mismo tip que `main` local. |
| `integration/saas-qa-persistente` | `f8a80036f573638cc1070640fc0fd700a947798b` | Merge de `origin/main` en el candidato QA local. |
| `qa/saas-persistente` | `14bc4793b97a5ae726cbe3b095fdf15980e9e522` | Base del candidato consolidado. |
| `integration/saas-final-consolidation` | Base `14bc4793b97a5ae726cbe3b095fdf15980e9e522` | Worktree nuevo; el delta contra esa base contiene solo informes de auditoría. |

## 3. Grafo real de commits

```text
39332b0 → 603c480 → 147edec → 9ac8466
9ac8466 → 2fc52dd → edaf649 → d0b88d1 → e384978 → 23747b9 → 34cf91e
34cf91e → 9f34d41 (feature; head PR #3)
34cf91e → 64d2fd7 → 32877e8 → 1415e82 → 96505dd (main local) → f5793e4
9ac8466 → 9cc3557 (origin/main; squash PR #3)
[f5793e4, 9cc3557] → f8a8003 (merge) → b0b1ee5 → 14bc479 (QA)
14bc479 → integration/saas-final-consolidation (solo informes sobre la misma base)
```

Cadena de la feature (spine, 7 commits): `2fc52dd → edaf649 → d0b88d1 → e384978 → 23747b9 → 34cf91e → 9f34d41`.

Cadena local de `main`/`integration/saas-local-docker`: `34cf91e → 64d2fd7 → 32877e8 → 1415e82 → 96505dd`, seguida de `f5793e4` (corrección del simulador), `f8a8003` (merge de `origin/main`), `b0b1ee5` y `14bc479`.

## 4. Etiquetas y checkpoints (valores peeled)

Todas las etiquetas de fase son objetos de etiqueta anotados; su destino peel se resuelve a los commits de la spine correspondientes:

| Etiqueta | Objeto anotado | Peel (commit) |
|---|---|---|
| `saas-phase-01-validated` | `ed2f4171…` | `9ac8466847102c6fbd16e789d308404b24020cad` |
| `saas-phase-01-validated-v2` | `49ffb24f…` | `2fc52dd3e364b2f7d26591bcb6423a6f7b9afaab` |
| `saas-phase-02-validated` | `ed56727b…` | `edaf649dfa0fe61f0926a3466e16496733b43d1c` |
| `saas-phase-03-validated` | `1e361ead…` | `d0b88d1a5324d8649e0323596a8d0d0ca7d0be0b` |
| `saas-phase-04-simulation-validated` | `6d1d54ae…` | `e384978f0589886242c41dd7125abdb87db09de8` |
| `saas-phase-04-pilot-ready` | `4349df90…` | `23747b93cedb18585495b20d84c5bacd2fe17c3d` |
| `saas-phase-04-receive-only-validated` | `848a4ec6…` | `34cf91ec10c0325e421beeee143d37ccaedf446c` |

## 5. Relaciones de ancestro y divergencia

- `merge-base(main local, origin/main)` = `9ac8466847102c6fbd16e789d308404b24020cad`.
- Divergencia `main` local vs `origin/main`: 10/1 (no es fast-forward; no se incorporó el commit remoto a `main`).
- `origin/main` (`9cc3557`) es un merge squash con **padre único** `9ac8466` y árbol idéntico al head del PR (ver [PULL_REQUEST_RECONCILIATION.md](PULL_REQUEST_RECONCILIATION.md)).
- `34cf91e` es ancestro de `main` local (sí); `9f34d41` **no** es ancestro de `main` local (el tip del PR no está como commit en `main` local).
- `9cc3557` es ancestro del candidato `14bc479` (sí), a través del merge `f8a8003`.

Conteos `--left-right --count` frente al candidato `14bc479` (izquierda = únicos de la otra ref, derecha = únicos del candidato):

| Ref comparada | `left right` | Lectura |
|---|---|---|
| `main` local (`96505dd`) | `0 5` | Candidato 5 commits por delante; `main` sin commits únicos. |
| `origin/main` (`9cc3557`) | `0 14` | Candidato 14 por delante; `origin/main` sin commits únicos. |
| `feature/whatsapp-controlled-pilot` (`9f34d41`) | `1 9` | Feature con 1 SHA único (el tip `9f34d41`); candidato 9 por delante. |
| `integration/saas-qa-persistente` (`f8a8003`) | `0 2` | Candidato 2 por delante (`b0b1ee5`, `14bc479`). |

## 6. Referencias de respaldo

- Existen 22 referencias verificadas bajo `refs/backup/saas-final-consolidation/zvnZAear` (respaldo Git local privado).
- Inventario local privado (`LOCAL_INVENTORY.tsv`) con hashes SHA-256 de diez archivos se conserva en metadatos Git; **no se copian valores ni datos privados a esta documentación**.
- El manifiesto histórico de 14 rutas (`/tmp/nexo-integration.1BhWME/SHA256SUMS`) no está disponible; la evidencia previa de preservación se reutiliza, no se promueve a una pasada nueva. No se infiere una lista histórica exacta de 14/14.
- `9f34d41` toca 13 rutas; no debe confundirse con las 14 rutas históricas excluidas.

## 7. Worktrees

| Worktree | HEAD / rama | Estado |
|---|---|---|
| raíz (`…/nexo-comercial`) | `main` @ `96505dd` | Activo. |
| `.git-worktrees/saas-final-consolidation` | `integration/saas-final-consolidation` (apertura: `14bc479`) | Activo (este). |
| `.git-worktrees/saas-local` | `integration/saas-qa-persistente` @ `f8a8003` | Activo; cambios sin commit locales documentados aparte. |
| `.git-worktrees/saas-qa-checkpoint` | `qa/saas-persistente` @ `14bc479` | Activo. |
| `/tmp/nexo-integration.1BhWME/review-compose` | detached @ `1415e82` | Stale, no disponible; se deja intacto. |
| `/tmp/nexo-integration.1BhWME/review-postgres` | detached @ `64d2fd7` | Stale, no disponible; se deja intacto. |
| `/tmp/nexo-integration.1BhWME/review-simulation` | detached @ `32877e8` | Stale, no disponible; se deja intacto. |

La inspección original no encontró cambios staged ni stashes. No se encontró `AGENTS.md` aplicable en los worktrees activos; se consultó `CONTRIBUTING.md`. Después de la inspección y los respaldos se creó el nuevo worktree. `odd/tasks/saas-final-consolidation.md` es el registro local de esta tarea, no parte del candidato.

## 8. Reflogs

Los reflogs confirman las transiciones de checkpoint y el fast-forward de `main` local desde `9ac8466`. El reflog de `origin/main` registra un fetch anterior a `9cc3557`; no prueba qué flags se usaron. Esta auditoría no hizo fetch ni modificó esas referencias.

## 9. Migraciones

- **Legacy:** 60 migraciones en `backend/prisma/migrations/` (nombres `00000000000000_…` en adelante).
- **SaaS:** 21 migraciones en `backend/prisma/saas/migrations/`, numeradas `00`–`20` (`00000000000000_saas_core` … `00000000000020_whatsapp_receive_only`).

No se modificaron migraciones validadas; no se aplicaron migraciones legacy sobre la base SaaS.

## 10. Estado

- **NO-GO para actualizar `main`**: R3-qa-public-urls no está verificado y hay evidencia histórica pendiente.
- **No push**, no reescritura de historial, no eliminación de ramas, no movimiento de etiquetas, no creación de `saas-local-integration-validated` (S10).
- Los comandos de validación de regresiones corresponden a T3 (coordinador + verificador independiente); no se presentan aquí como ejecutados.
