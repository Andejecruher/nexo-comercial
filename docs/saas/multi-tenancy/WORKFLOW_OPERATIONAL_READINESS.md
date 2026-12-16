# Workflow Operational Readiness (Phase 2.8D.5E)

**Question answered:** what would actually run, with which identity, limits and
recovery, if an operator enabled the workflow engine? No deployment was
performed; nothing below is claimed as provisioned infrastructure.

## 1. Effective configuration (repository, this checkout)

| Variable | Default | Source | Meaning |
| --- | --- | --- | --- |
| `TENANT_WORKFLOW_EXECUTION_ENABLED` | `false` | `env.config.ts:225` | Outer kill switch for the `workflows_execution` capability |
| `WORKFLOW_EXECUTION_WORKER_ENABLED` | `false` | `env.config.ts` | Declares a durable step worker exists; otherwise admission returns `503 EXECUTION_CONSUMER_UNAVAILABLE` |
| `AI_EXECUTION_WORKER_ENABLED` | `false` | `env.config.ts` | Declares a durable private AI worker exists; gates the dispatcher and the worker loop |
| `WORKFLOW_CONSUMER_POLL_INTERVAL_MS` | `1000` | `env.config.ts` | Bounded poll interval (50–300000 ms) for the private workflow/AI loops |
| `TENANT_PRIVATE_AI_EXECUTION_ENABLED` | `false` | `env.config.ts:214` | Outer kill switch for the `ai_execution` capability |
| `TENANT_OUTBOUND_MESSAGING_ENABLED` | `false` | `env.config.ts` | Outbound messaging |
| `RETENTION_DRY_RUN` | `true` | `env.config.ts:117` | Retention reports counts, deletes nothing |
| `WORKERS_ENABLED` | `true` | `env.config.ts:88` | Historical worker loops (not the workflow/AI consumers) |

Every tenant capability, permission and workflow-facing gate is off by default.
Migrations 92 and 96 insert permission **catalogue** rows only; the upgrade
suites assert that no role, membership or Owner receives them and that no
capability is enabled.

## 2. Process wiring (verified, not assumed)

`src/worker.ts` starts inbox/outbox, campaigns, bulk, exports, media, delivery
status, rate-limit and retention loops, and the authorization-invalidation
runtime. Since 2.8D.5.1 it also constructs `WorkflowExecutionRunner` and
`AiExecutionWorker` **only when their gates are on**, and starts them through
`WorkflowConsumerRuntime`:

- `WORKFLOW_EXECUTION_WORKER_ENABLED` **and** `TENANT_WORKFLOW_EXECUTION_ENABLED`
  are required for the runner.
- `AI_EXECUTION_WORKER_ENABLED` **and** `TENANT_PRIVATE_AI_EXECUTION_ENABLED`
  are required for the AI worker.
- `WORKERS_ENABLED` and `DISABLE_INTERNAL_POLLING` still control internal polling.
- A gate that is on without a constructed consumer is a configuration error
  (`WORKFLOW_CONSUMER_CONFIGURATION_INVALID`), never a silent no-op.
- One interval per consumer, no overlapping cycles, and `stop()` clears the
  timers and waits for in-flight cycles.
- `DurableAiExecutionDispatcher` is passed to the tenant AI router only when
  `AI_EXECUTION_WORKER_ENABLED` is declared. The flag is a **deployment
  declaration**, not proof that a process is running; the worker process must
  actually start with it.

Nothing was deployed or enabled in this checkpoint. With the defaults both
consumers are absent and admission stays fail-closed. The remaining condition is
operational: deploy a process with separate identities and turn the gates on
deliberately. `src/worker.ts` and `src/routes/index.ts` are the effective wiring;
`workflow-consumer-runtime.test.ts` exercises the lifecycle with fake consumers.


## 3. Startup, shutdown and recovery

| Aspect | Evidence |
| --- | --- |
| Controlled start of the API | `src/server.ts`; workflow routes mounted under `/tenant/workflows` with JWT → session → TenantContext → RBAC |
| Worker start | `startWorker` with `WORKERS_ENABLED` / `DISABLE_INTERNAL_POLLING`; workflow/AI consumers start only behind their own gates (see §2) |
| Graceful shutdown | `worker.ts` handles SIGTERM/SIGINT, stops loops, closes the health server, disconnects Prisma with a bounded force-exit |
| Orphan leases | AI dispatch `recoverExpired` returns untouched runs to `pending` and fails runs with tool evidence as uncertain; workflow claim recovery is tested (`recovers a crash before the checkpoint...`) |
| Fenced heartbeat | `AI_WORKER_LEASE_HEARTBEAT_AND_FENCING.md`; tests `renews the lease during a long call and fences a worker without heartbeat` |
| No busy loop | Claims use `FOR UPDATE SKIP LOCKED` plus polling intervals; no spin test was run in this phase |

## 4. Identities and external dependencies

- No service account, OIDC identity or IAM binding exists in the repository.
  `RB-IDENTITY` remains open; Cloud Run / Scheduler / Pub/Sub identities are
  infrastructure decisions, not code.
- PostgreSQL is the coordination authority for claims, leases, the fairness
  cursor, semaphores and rate limits.
- Pub/Sub accelerates authorization invalidation; PostgreSQL catch-up works
  without it.
- Cloud Tasks serves historical background tasks, not the workflow claim.
- No real credential is used by any test.

## 5. Limits

Technical, local defaults only (not Meta limits, not commercial quotas):
concurrency global/tenant/line `50/10/5`, lease 300 s, AI dispatch lease
5–300 s (default 60), workflow graph limits (50 steps, 25 depth, 1 AI step),
bounded batches in retention. `RB-LIMITS` and `RB-CAPACITY` remain open; no
capacity certificate is claimed.

## 6. Rollback

- Disable the gates (already off) and stop consumers; no tenant is enabled.
- The 89–96 migrations are additive; no previous migration was modified and no
  shared database was migrated by this phase.
- Published versions and executions are durable evidence: the physical guards
  forbid deletion, so rollback means stopping work, not deleting evidence.
- No automatic compensation of effects is offered.

## 7. What an operator would still need

1. Deploy a process that actually starts the workflow runner and AI worker
   (the wiring exists behind default-off gates; the process and its separate
   identities do not).
2. Approve production limits and capacity.
3. Approve retention/legal periods.
4. Decide reconciliation of uncertain effects.
5. Obtain the independent security review.
6. Approve any tenant enablement commercially.

## Phase 2.8D.5.1 update

SEC-WF-02 is now **wired but not deployed**. `WorkflowConsumerRuntime` is the
single lifecycle owner for the runner and AI worker; it is default-off,
fail-closed and tested with fake consumers (gates off, missing consumer,
duplicate start, overlapping cycles, failed cycle, shutdown). The API passes the
durable dispatcher only when the AI worker is declared. No infrastructure is
claimed as provisioned and no gate was enabled.

## Verdict

**Operational readiness: APPROVED WITH EXPLICIT CONDITIONS.** Default-off is
verified, fail-closed behavior is verified, recovery/fencing evidence exists,
and the absence of a deployed consumer is documented. No infrastructure is
claimed as provisioned.
