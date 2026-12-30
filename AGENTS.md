# AGENTS.md — Nexo Comercial

Instrucciones para agentes de código que trabajan en este repositorio. Se cargan al inicio de cada sesión vía `opencode.jsonc` (`instructions`) y discovery de OpenCode.

## 1. Resumen del proyecto

**Nexo Comercial** es una plataforma SaaS multi-tenant de atención, canales y operación comercial, con canal principal por WhatsApp y panel web. El monorepo usa **pnpm workspaces** con dos paquetes: `frontend` y `backend`.

### Stack real detectado

| Capa             | Tecnología                                                                                                                                                                | Evidencia                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Monorepo         | pnpm workspaces                                                                                                                                                           | `pnpm-workspace.yaml`, `package.json` raíz              |
| Frontend         | Next.js 16 (App Router), React 19, TypeScript 5.7, Tailwind CSS 4, shadcn/ui (new-york, RSC), Radix UI, Zustand, React Hook Form + Zod 3, Socket.IO client, framer-motion | `frontend/package.json`, `frontend/components.json`     |
| Backend          | Node.js + Express 4, TypeScript 5.9, Prisma 5.22, PostgreSQL, Zod 4, JWT + bcryptjs, Socket.IO, Google Pub/Sub, Cloud Tasks, OpenAI SDK                                   | `backend/package.json`, `backend/src/server.ts`         |
| Procesos backend | API (`src/server.ts`), worker inbox/outbox (`src/worker.ts`), relay realtime (`src/realtime-relay.ts`)                                                                    | `backend/src/`                                          |
| Base de datos    | PostgreSQL vía Prisma; schema en `backend/prisma/schema.prisma`; migraciones y seeds en `backend/prisma/`                                                                 | `backend/prisma/`                                       |
| Tests            | Backend: Jest + Supertest (`backend/src/__tests__/`). Frontend: Vitest + Testing Library (`frontend/tests/`) + test estructural                                           | `backend/package.json`, `frontend/package.json`         |
| Infra / CI-CD    | Docker Compose dev/qa/prod, Caddy, GCP (Cloud SQL, Cloud Run, Pub/Sub, Cloud Tasks), GitHub Actions (`quality.yml`, `backend-ci.yml`), Makefile, Husky + lint-staged      | `docker-compose*.yml`, `.github/workflows/`, `Makefile` |

### Estructura de carpetas

```text
nexo-comercial/
├── backend/
│   ├── prisma/              # schema.prisma, migrations/, seed/
│   └── src/
│       ├── config/          # env y validación de variables
│       ├── controllers/     # adaptadores HTTP (req/res), sin lógica de negocio
│       ├── database/        # PrismaClient singleton y tenant-context
│       ├── middlewares/     # auth, RBAC, tenant-context, rate limit, errores
│       ├── repositories/    # acceso a datos por agregado
│       ├── routes/          # composition root manual (index.ts)
│       ├── services/        # lógica de negocio e integraciones
│       ├── ai/              # orquestación LLM, tools y FSM de IA
│       ├── utils/           # helpers puros
│       ├── __tests__/       # unit / integration
│       ├── server.ts        # entrypoint API
│       ├── worker.ts        # entrypoint worker
│       └── realtime-relay.ts
├── frontend/
│   ├── app/                 # App Router: (admin), (auth), (public), onboarding, registro…
│   ├── components/          # por sección + shared/ + ui/ (primitivos shadcn)
│   ├── hooks/               # por sección + shared/
│   ├── lib/                 # por sección + shared/ (api-client, realtime, utils…)
│   ├── store/               # Zustand por sección + shared/
│   ├── styles/              # estilos globales
│   └── tests/               # Vitest + frontend-structure.test.mjs
├── docs/                    # arquitectura, SaaS/tenants, módulos backend, seguridad…
├── deploy/                  # Caddyfile
├── .github/
│   ├── workflows/           # quality.yml (frontend), backend-ci.yml (backend)
│   └── instructions/        # reglas de ingeniería por área
├── .agents/skills/          # skills de agentes (ver §3)
├── docker-compose.*.yml
├── Makefile
└── opencode.jsonc
```

### Convenciones del repo

- **Multi-tenant**: el aislamiento vive en `backend/src/middlewares/tenant-context.middleware.ts` + `backend/src/database/tenant-context.ts` (`runWithTenant` y extensión de Prisma). El tenant se resuelve por header `X-Tenant-Id`, claim del token o membresía activa, se expone en `req.tenantId` y TODA query de negocio corre dentro del contexto. Los modelos `Tenant`, `TenantMembership` y `TenantBranding` viven en `backend/prisma/schema.prisma`; las tablas de dominio llevan `tenantId`. Documentación: `docs/saas/tenant-management/`.
- **Capas backend**: `routes → controllers → services → repositories/infraestructura`. El wiring es manual en `backend/src/routes/index.ts`. Controllers solo adaptan HTTP; la lógica y Prisma viven en services/repositories; lo transversal en `middlewares/`; la config validada en `config/`.
- **Aislamiento por sección en frontend**: cada sección de `frontend/app/` tiene su carpeta homónima en `components/`, `hooks/`, `lib/` y `store/`. `shared/` es transversal y `components/ui/` son primitivos. Una sección NUNCA importa de otra sección (solo de `shared/` o `ui/`). Lo verifica `frontend/tests/shared/frontend-structure.test.mjs`.
- **Estilos**: Tailwind CSS 4 con variables CSS; alias shadcn en `frontend/components.json` (`@/components/shared`, `@/components/ui`, `@/lib/shared/utils`, `@/hooks/shared`); helper `cn` en `@/lib/shared/utils`; iconos `lucide-react`.
- **Validación**: Zod en ambos lados (backend v4 junto a controller/service; frontend v3 con React Hook Form). Errores HTTP centralizados en el `errorHandler` de Express.
- **Cliente API**: `frontend/lib/shared/api-client.ts`. Realtime: `frontend/lib/shared/realtime/realtime-manager.ts`.
- **TypeScript estricto**: sin `any` injustificado ni `@ts-ignore`; usar `undefined` para ausencia de valor en código nuevo.
- **Documentación en español**: README, `docs/` y comentarios de dominio están en español; mantené ese idioma al documentar.
- **Instrucciones existentes**: además de este archivo, respetá `.github/instructions/backend-typescript.instructions.md`, `.github/instructions/ai-orchestration-layer.md` y `.github/instructions/base-ui-agent-contract.md` cuando apliquen.

Contexto ampliado: `docs/ARQUITECTURA.md`, `docs/technical-guide.md`, `docs/backend-modules-map.md`, `docs/frontend-section-structure.md`, `docs/design.md`, `docs/ux-writing-es-mx.md`.

## 2. Reglas de trabajo

- **Cambio mínimo**: cambiá solo lo que la tarea requiere. Sin refactors globales, renombres ni cambios de arquitectura.
- **Proponer antes de asumir**: si una decisión tiene dos o más caminos válidos, listalos con tradeoffs y esperá confirmación.
- **Sin dependencias nuevas** ni cambios de framework sin aprobación explícita.
- **Tests**: todo comportamiento nuevo o modificado debe tener test (Jest en backend, Vitest en frontend). No omitas tests por tiempo.
- **Nunca edites `.agents/skills/*`** sin confirmación del usuario. Si detectás una `description` débil, reportala y proponé el texto.
- **Commits**: conventional commits, sin atribución a IA ni `Co-Authored-By`.
- **Migraciones Prisma (forward-only en QA/prod)**: nunca modifiques ni elimines un `backend/prisma/migrations/*/migration.sql` ya versionado; para corregir/revertir, creá una migración nueva. CI rechaza cambios a migraciones existentes (salvo la excepción documentada de baseline).
- Antes de tocar infraestructura/CI, leé `docs/infrastructure-containers.md`, `docs/docker-runtime-vps.md` y los workflows en `.github/workflows/`.

## 3. Mapa obligatorio de skills (`.agents/skills`)

Cada skill se lee de su `SKILL.md` (y sus `references/` solo cuando el propio `SKILL.md` lo indique). **Obligatorio** = leerla completa ANTES de editar archivos de esa área. Nunca cargues skills de un área que la tarea no toca: es ruido de contexto.

| Skill                     | Ruta exacta                                       | Área                                 | Obligatoria antes de editar cuando…                                                                                                                                             | No aplica cuando…                                                                             |
| ------------------------- | ------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `accessibility`           | `.agents/skills/accessibility/SKILL.md`           | Frontend                             | creás o modificás UI interactiva: formularios, modales, menús, tablas, navegación, toasts, componentes con foco/teclado/ARIA                                                    | tarea de backend, base de datos o infraestructura; cambios puramente visuales sin interacción |
| `animate`                 | `.agents/skills/animate/SKILL.md`                 | Frontend                             | agregás o cambiás animaciones/transiciones web (framer-motion, CSS transitions/keyframes), o decidís si algo debe animarse                                                      | no hay movimiento involucrado                                                                 |
| `animation-performance`   | `.agents/skills/animation-performance/SKILL.md`   | Frontend                             | una animación se siente lenta o con jank; elegís qué propiedades animar; dudás entre CSS y JS por performance; usás `will-change` o capas GPU                                   | tareas sin animación o de backend                                                             |
| `apple-design`            | `.agents/skills/apple-design/SKILL.md`            | Frontend                             | construís o revisás UI con gestos, drag/swipe, sheets, springs, transiciones interrumpibles, materiales, tipografía óptica o `prefers-reduced-motion`                           | formularios CRUD simples sin interacción física                                               |
| `design-taste-frontend`   | `.agents/skills/design-taste-frontend/SKILL.md`   | Frontend                             | diseñás o rediseñás páginas, landings, dashboards, portfolios o componentes visuales; hay que criticar/mejorar UI genérica                                                      | backend, migraciones, CI; cambios funcionales sin superficie visual                           |
| `frontend-design`         | `.agents/skills/frontend-design/SKILL.md`         | Frontend                             | creás una interfaz o pantalla nueva, o embellecés UI existente                                                                                                                  | cambios de lógica sin UI                                                                      |
| `responsive-design`       | `.agents/skills/responsive-design/SKILL.md`       | Frontend                             | armás o ajustás layouts, breakpoints, container queries, tipografía fluida o comportamiento móvil/desktop                                                                       | tareas que no alteran layout                                                                  |
| `seo`                     | `.agents/skills/seo/SKILL.md`                     | Frontend (solo superficie pública)   | tocás rutas de `app/(public)`, metadata, `opengraph-image`, `manifest.ts`, sitemap, structured data o contenido indexable                                                       | rutas `(admin)`/`(auth)`/`onboarding`, backend, base de datos                                 |
| `taste-copywriting`       | `.agents/skills/taste-copywriting/SKILL.md`       | Frontend (copy)                      | escribís o editás texto visible: botones, labels, empty states, errores, formularios, landing, navegación                                                                       | cambios sin copy de UI (lógica, datos, estilos puros)                                         |
| `learn-taste`             | `.agents/skills/learn-taste/SKILL.md`             | Frontend (diseño)                    | el usuario pide convertir correcciones de diseño en reglas (`DESIGN.md`, skill de proyecto o lint). Tiene `disable-model-invocation: true`: solo se usa si el usuario la invoca | cualquier tarea normal; nunca se auto-activa                                                  |
| `nodejs-backend-patterns` | `.agents/skills/nodejs-backend-patterns/SKILL.md` | Backend                              | creás o modificás rutas, controllers, services, middlewares, repositorios, integraciones o APIs REST                                                                            | frontend, migraciones Prisma, CI                                                              |
| `nodejs-best-practices`   | `.agents/skills/nodejs-best-practices/SKILL.md`   | Backend                              | tomás decisiones de arquitectura, async/concurrencia, seguridad o estructura de un servicio Node                                                                                | frontend; cambios triviales de una línea sin decisión de diseño                               |
| `prisma-cli`              | `.agents/skills/prisma-cli/SKILL.md`              | Base de datos / migraciones          | ejecutás comandos `prisma` (`generate`, `migrate dev/deploy`, `db`, `seed`, `studio`, `mcp`) o cambiás el schema                                                                | no se toca `backend/prisma/`                                                                  |
| `prisma-client-api`       | `.agents/skills/prisma-client-api/SKILL.md`       | Base de datos (acceso desde backend) | escribís queries Prisma: `findMany`, `create`, `update`, `delete`, `$transaction`, filtros, includes, raw queries                                                               | frontend o cambios que no consultan la DB                                                     |
| `prisma-database-setup`   | `.agents/skills/prisma-database-setup/SKILL.md`   | Base de datos / infraestructura      | configurás una base nueva, cambiás de proveedor o diagnosticás conexión (Postgres/MySQL/SQLite/Mongo…)                                                                          | operación diaria sobre el esquema existente                                                   |
| `prisma-postgres`         | `.agents/skills/prisma-postgres/SKILL.md`         | Base de datos / infraestructura      | SOLO si se adopta Prisma Postgres (Console, `create-db`, Management API/SDK). El repo hoy usa PostgreSQL propio (Cloud SQL/Docker)                                              | por defecto, en cualquier tarea de este repo                                                  |
| `animate-expo`            | `.agents/skills/animate-expo/SKILL.md`            | Sin área en este repo                | nunca por defecto: no hay app React Native/Expo en Nexo Comercial. Solo si el usuario pide explícitamente mobile/Expo                                                           | frontend web, backend, DB, infra                                                              |

### Áreas sin skill instalada

- **Infraestructura / CI-CD / Docker / GCP**: no hay skill en `.agents/skills`. Aplicá las convenciones de este archivo + `docs/infrastructure-containers.md`, `docs/docker-runtime-vps.md` y `docs/DEPLOYMENT_GCP.md`.

### Protocolo de uso

1. Determiná el área por los archivos que vas a tocar (paths del mapa).
2. Leé el `SKILL.md` completo de cada skill obligatoria de esa área antes de editar.
3. Seguí únicamente las referencias que el propio `SKILL.md` indique.
4. Si la tarea cruza áreas (p. ej. endpoint + pantalla), leé las skills de cada área tocada; no las de áreas ajenas.
5. Si una skill no aplica al repo (`animate-expo`, `prisma-postgres`), no la cargues salvo pedido explícito.

## 4. Regla de verificación en la respuesta

Cada vez que modifiques código cubierto por una skill, la respuesta final debe incluir un bloque breve:

```markdown
## Skills aplicadas

- `.agents/skills/<skill>/SKILL.md` — criterios aplicados: <2–4 criterios concretos de esa skill>
```

- Si no aplica ninguna: `Skills aplicadas: ninguna (tarea fuera de las áreas cubiertas: <razón>)`.
- El bloque resume criterios CONCRETOS (p. ej. "container queries en vez de media queries", "transición interrumpible", "sin `null` en tipos nuevos"), no un "apliqué la skill" genérico.
- Leer una skill sin aplicar sus criterios también debe declararse (p. ej. "leída, sin cambios de movimiento: no aplica").

## 5. Comandos de verificación

Scripts reales en `package.json` / `Makefile`. `pnpm test` en raíz ejecuta **solo backend** (el frontend no corre en ese script).

### Raíz

```bash
pnpm typecheck   # backend + frontend
pnpm lint        # backend + frontend
pnpm build       # backend + frontend
pnpm test        # backend (Jest) únicamente
```

### Frontend (`frontend/`)

```bash
pnpm --dir frontend typecheck          # tsc --noEmit
pnpm --dir frontend lint               # eslint .
pnpm --dir frontend format:check       # prettier --check
pnpm --dir frontend build              # next build
pnpm --dir frontend test               # structure test + vitest run (todo)
pnpm --dir frontend check              # typecheck + lint + format:check
# test puntual (omite el structure test):
pnpm --dir frontend exec vitest run tests/shared/some.test.ts
```

### Backend (`backend/`)

```bash
pnpm --dir backend typecheck           # tsc --noEmit
pnpm --dir backend typecheck:test      # tsc de tests
pnpm --dir backend lint
pnpm --dir backend build               # tsc + assets
pnpm --dir backend test                # jest --runInBand (excluye src/__tests__/postgres/)
pnpm --dir backend test:postgres       # integración real contra PostgreSQL (jest.postgres.config.js)
pnpm --dir backend prisma:generate
pnpm --dir backend prisma:migrate      # migrate dev (schema local)
pnpm --dir backend migrate:deploy      # migrate deploy (forward-only, igual que prod)
# test puntual:
pnpm --dir backend test -- --runTestsByPath src/__tests__/unit/foo.test.ts
```

### Makefile (Docker / operación)

```bash
make lint
make typecheck
make test          # pnpm test (backend)
make validate      # lint + typecheck + test + smoke (config checks, sin build)
make smoke-docker  # levanta servicios y verifica /ready + /healthz + frontend
make test-docker   # Jest del backend dentro de Docker
```

Antes de cerrar una tarea: corré los comandos del área tocada (typecheck + lint + tests relevantes) y reportá el resultado real.
