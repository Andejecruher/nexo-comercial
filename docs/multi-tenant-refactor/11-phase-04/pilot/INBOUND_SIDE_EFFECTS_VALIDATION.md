# 04.4-B — Inbound side-effects validation

**Scope:** T3, S1 and S3–S6. Dry, local evidence only. No migrations, legacy behavior, deploy configuration or send gate were changed. No real provider, campaign worker or AI runtime was started.

## Configured cases

| Spec | Effective fixture and stimulus | Observed result on both setups |
| --- | --- | --- |
| S3 — FSM | A matching legacy WhatsApp line and sender have a real `ConversationMeta` in `BOT_FLOW`, with bot attendance and `botEnabled=true`. The real legacy guard returns true. SaaS projects a signed allowlisted text, then projects a second text against the same existing `BOT_FLOW` and receives a replay of that text. | Empty HTTP 204 for each admitted delivery. One inbox row per ID and exactly two inbound projections. SaaS remains in `BOT_FLOW` without an FSM lease; metadata version advances once per projected batch (1, then 2), not on replay. Legacy conversation and FSM state are unchanged; no legacy router constructed. |
| S4 — AI | Legacy `CommunicationLine.agentId` links to an active provider/model `AiAgent`. The line keeps `aiEnabled=false`; the actual read-only `AgentRegistry` refuses resolution. The SaaS tenant is Pro v1 with a 10-agent plan limit. Scoped `saas.entitlements` returns `contracted=true, available=false` for `ai_agents` and `whatsapp.campaigns`. | No AI service construction, fetch, legacy message, AI run, tool call, or outbox event. The configured line and agent are unchanged. No activation is needed to test this boundary. |
| S5 — Campaigns | The real legacy models hold an approved-template snapshot, queued campaign and pending/queued recipient on the matching line and sender. No campaign worker is running. Separately, a real queued SaaS send row is seeded with the send gate off; that job and a clean receive-only designation are mutually exclusive under the effective contract. | Legacy campaign and recipient rows, including attempts, locks, and delivery state, are unchanged. Neither legacy campaign worker nor status service is constructed. In the separate designation-rejection case, PostgreSQL returns `23514`, the queued send row is unchanged and no control or attempt is created. This send row is not represented as a SaaS campaign. |
| S6 — Outbound effects | Real signed HTTP ingress, production receive-only composition and actual PostgreSQL batch processing. The test records invoked receive SQL ports, substitutes throwing constructors at legacy FSM/AI/campaign/WhatsApp provider boundaries, and rejects and counts fetch calls. | Observed SQL is limited to receive directory, admission, claim and projection. Zero constructor/fetch attempts, outbound messages, send rows, pilot attempts or media jobs for the text fixture. Send/media gates remain false and the pilot is not armed. |

Additional focused cases exercised row and pool contention/recovery, poller restart after a failed **loopback emulator** wake hint, media left pending without fetched content, and lease recovery scoped to the designated pilot.

## Dry run

From the backend copy, with both disposable databases migrated and generated clients available:

```sh
npm run test:saas -- whatsapp-receive-only -t 'T3 dry:|refuses designation when pending outbound|under receive-only|recovers a durably|keeps media pending|scopes expired-lease recovery'
```

- Fresh: exit 0, 1 suite, **9 passed**, 27 excluded by the filter.
- Populated upgrade: exit 0, 1 suite, **the same 9 passed**, 27 excluded by the filter. Do not count this as nine additional unique cases.

Test source: `backend/src/__tests__/saas/whatsapp-receive-only.postgres.test.ts`. Setup: [Receive-only role security](RECEIVE_ONLY_ROLE_SECURITY.md).

## Final candidate recheck (2026-12-05)

The configured scenario persists its second signed delivery and replay, verifies that no message has been projected, closes the first composition, then creates a new profile and starts the actual poller. It waits for projection and closes the worker before checking the legacy and SaaS snapshots. The campaign and recipient remain unchanged across that restart. Jobs 33 (fresh, 122/122 SaaS) and 34 (populated, 61/61 targeted, repeated cases) include this profile-restart scenario.

Job 36 passed 4/4 on the final affected fixture: ACL, pool/RLS, configured restart with a `Socket.connect` spy (positive-control local HTTP connections, all observed destinations loopback), and authoritative HTTP rejections for wrong WABA and wrong line (403; neither scope receives an inbox row). The spy covers Node TCP connections in the test process, not native database-driver I/O, UDP or subprocess syscalls. The separately run OS process smoke had no fixture designation and is not treated as an end-to-end campaign restart.

## Limits

SaaS has conversation lifecycle state and plan entitlements, not the legacy FSM/agent/campaign execution contracts. The positive FSM control is eligibility under the real legacy guard, not a generated reply. Configured AI and campaign evidence comes from real inert rows in the separate legacy persistence, with identifiers matched across the boundary and rows compared before and after; it is **not** evidence of an operational SaaS agent/campaign engine, a running legacy worker, successful AI response, live Meta delivery, or deployed network/IAM isolation. A SaaS-only run without `SAAS_TEST_LEGACY_DATABASE_URL` skips the configured legacy test and does not establish S3–S5.
