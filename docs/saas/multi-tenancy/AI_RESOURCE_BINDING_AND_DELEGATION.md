# Resource binding and delegation — Phase 2.8C

Historical authority is limited to the resources reached from the persisted inbound message. Owning a tool definition, selecting a topic, or knowing an ID within the same partition grants no resource authority.

| Tool or effect | Boundary |
| --- | --- |
| `updateCitizenProfile` | Only the execution's citizen. Supplied citizen/phone must match the bound resource; the adapter derives the citizen ID. Existing CRM repository scope and domain validation apply. `name`, `email`, `neighborhood` and `interests` are the only writable fields. |
| `validateNeighborhood` | Historical geographic catalog read. Bounded query, no authority over a citizen. |
| `getMunicipalInfo`, `getWeeklyEvents` | Existing historical public-read adapters with bounded inputs/results. No equivalent commercial grants. |
| `createCitizen`, `confirmCitizenRegistration`, `tagCitizen` | Historical handlers remain blocked. Phase 2.8C.1 adds transaction-bound tenant adapters (bound citizen only, tenant tags, registration conversion plus active-ticket close) behind the default-off private gate. |
| `closeTicket`, `closeConversation`, `assignDepartment`, `escalateToHuman` | Historical handlers remain blocked. Phase 2.8C.1 adds transaction-bound tenant adapters with bound conversation/ticket checks, FSM transitions, ticket state and bot silencing, behind the default-off private gate. |
| `sendMessage` | Blocked as a tool. Existing historical model replies use a verified conversation, receiver and line and persist an outbox intent atomically. Private sends require `messaging.send`, `messaging_outbound`, global gate, consent/exclusions, admission, rate limits and fencing. |
| External HTTP, attachments and broad resource search | Blocked. Real private execution additionally requires a credential identity, an authorized effective destination, and secure connection enforcement. |

The historical policy is explicit and versioned. Private human delegation must intersect the actor's existing authority and the domain operation; private autonomous delegation needs a persisted policy. Neither configuration permissions nor administrative ownership are execution authority. No new permission/capability rows, grants or synthetic human accounts are added.

Phase 2.8C.1 implements the human branch: the initiating actor is recorded on the run, but the
delegated authority is the actor's live membership/permissions and the tenant's enabled
`ai_execution` capability, re-read in the executing transaction. The catalogue-only
`tenant.ai.execution` permission is never granted automatically. The adapters cannot select
another tenant, actor or resource; they always use the server-derived binding. See
[delegation and recovery acceptance](AI_EXECUTION_DELEGATION_AND_RECOVERY_ACCEPTANCE.md).

Batch admission follows the same resource rule: `v1:<owner>:<line>:<conversation>` comes from the persisted inbox message and conversation, never the contact phone. Claims and fragments use the same key. Existing phone-only task envelopes are acknowledged without draining mixed groups; eligible legacy events can be admitted again by ID.
