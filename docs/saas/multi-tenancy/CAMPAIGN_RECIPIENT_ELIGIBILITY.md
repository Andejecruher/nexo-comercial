# Campaign recipient eligibility (Phase 2.6F)

Status: **implemented and verified technically; commercial execution remains
disabled.** No tenant enabled, no real send, no Meta production account.

Related: [CAMPAIGN_EXECUTION_AND_OUTBOX.md](CAMPAIGN_EXECUTION_AND_OUTBOX.md),
[CAMPAIGN_DATA_OWNERSHIP.md](CAMPAIGN_DATA_OWNERSHIP.md),
[CAMPAIGN_SCOPED_REPOSITORIES.md](CAMPAIGN_SCOPED_REPOSITORIES.md).

## 1. What consent means here

The existing data carries several different things, and they are not
interchangeable:

| Concern | Existing representation | Used as |
| --- | --- | --- |
| stored consent | `citizens.consent_given` | necessary condition for a Citizen audience |
| consent evidence | `citizens.consent_at` | recorded evidence, never invented |
| actor attestation | `campaigns.consent_confirmed_at` | the actor confirmed the campaign; NOT individual proof |
| exclusion / opt-out | `campaign_exclusions` (new, tenant-scoped) | blocks new sends for that tenant/channel/identity |
| revocation | `consent_given = false` or an exclusion | blocks new sends |
| current eligibility | `evaluateRecipientEligibility` | decision re-evaluated before every send |

An approved template, a phone number, a CSV row or the absence of an exclusion
is never positive consent.

## 2. Central policy

`CampaignEligibilityService` and the pure `evaluateRecipientEligibility` in
`backend/src/services/campaigns/campaign-eligibility.service.ts` are shared by
HTTP preparation and the pre-send worker. Codes:

- `ELIGIBLE`
- `RECIPIENT_TERMINAL` / `RECIPIENT_UNCERTAIN`
- `CSV_REQUIRES_INDIVIDUAL_EVIDENCE`
- `CITIZEN_MISSING` / `CITIZEN_TENANT_MISMATCH`
- `CONSENT_MISSING`
- `PHONE_MISSING` / `PHONE_CHANGED`
- `OPT_OUT`

The decision is stored on `campaign_recipients.eligibility_code` for audit. It
is not a permanent consent record.

## 3. Citizen audiences

Before an intent is created:

- the Citizen must belong to the campaign tenant;
- the persisted recipient must match that Citizen;
- the phone must exist and normalize to the same destination;
- `consent_given` must be true;
- the tenant must have no exclusion for that normalized phone;
- the campaign and template must be compatible.

Immediately before the external send the same checks run again. If the contact
changed phone after preparation, the intent is blocked (`PHONE_CHANGED`): the
system never sends to the new number automatically and never assumes the old
consent covers it.

## 4. CSV audiences

CSV recipients inherit ownership from the campaign only. A phone number is never
matched to a Citizen of any tenant, and `consent_confirmed_at` is not individual
proof. Initial conservative policy:

- CSV audiences can be persisted/imported;
- their execution is blocked with `CSV_REQUIRES_INDIVIDUAL_EVIDENCE`;
- they become executable only after an explicit, tested individual eligibility
  mechanism exists.

No consent is fabricated and no cross-company contact match is used.

## 5. Opt-out and exclusions

`campaign_exclusions` is unique by `(tenant_id, channel, recipient_identity)`:

- a tenant's exclusion never applies to another tenant, even for the same phone;
- identity is the normalized destination, not a global person;
- fields: tenant, channel, identity, excluded date, source, optional reason,
  minimal evidence JSON and optional author;
- `ON DELETE RESTRICT` for the tenant, so an exclusion is never silently lost.

Creating an exclusion is currently an internal/administrative persistence
operation (tested); no commercial opt-out UI or inbound keyword automation was
added in this phase. An exclusion blocks new intents and is rechecked before
send. It does not cancel an external request already in flight.

## 6. Re-evaluation points

| Moment | Evaluation |
| --- | --- |
| campaign creation | audience ownership and Citizen consent at selection time |
| execution authorization | Citizen tenant, consent, exclusion, phone equality |
| before each provider send | the same checks again, plus template/line/actor/capability revocation |

## 7. Revocation policy

A revoked permission, suspended membership, disabled capability or disabled
global gate stops **new** sends. A disabled capability/gate parks the intent;
authorization revocation (permission, membership, consent, opt-out) terminates
it without marking it sent. Uncertain external results are never resent. A
resumed commercial execution requires a new explicit authorization; it is not
automatically reactivated.

## 8. Limitations

- No legal or Meta-policy compliance is claimed.
- Consent semantics are those already stored in the product; this phase does not
  implement a full consent-management system.
- An already-issued signed URL or an in-flight provider call cannot be revoked
  retroactively.
- Opt-out intake automation and a commercial UI remain future work.


## Phase 2.6G update

Campaign delivery states, reconciliation, analytics and campaign realtime were implemented technically in Phase 2.6G. No tenant was enabled and `TENANT_OUTBOUND_MESSAGING_ENABLED=false` in the real configuration. This is not a commercial approval.

Authoritative records: [CAMPAIGN_DELIVERY_AND_RECONCILIATION.md](CAMPAIGN_DELIVERY_AND_RECONCILIATION.md) and [CAMPAIGN_ANALYTICS_AND_REALTIME.md](CAMPAIGN_ANALYTICS_AND_REALTIME.md).

Rollout requirement: an authorized operational mechanism to record opt-out requests must exist before any tenant is enabled. An exclusions table without a real, permissioned intake process is not sufficient. No such mechanism was added in 2.6G.
