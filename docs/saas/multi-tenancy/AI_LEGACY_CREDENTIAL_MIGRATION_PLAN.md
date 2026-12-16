# Legacy Credential Migration Plan (Phase 2.8F.1)

**Status:** design only. No value is read, exported, re-encrypted or written. No
backfill and no dual-write are authorized or executed.

---

## 1. Current legacy surfaces (no values)

| Surface | Storage | Retrieval | Versioning |
| --- | --- | --- | --- |
| WhatsApp line credentials | encrypted columns on `communication_line` | `decryptOrRaw` in the line cache | none |
| Application encryption key | `ENCRYPTION_KEY` | `utils/crypto` | deployment |
| LLM / multimodal keys | environment | `env.*` / direct `process.env` | deployment |
| GCS / Document AI | ADC | Google auth library | workload identity |
| Google Drive | OAuth client + refresh token | environment | none |
| External tool auth | logical reference → env catalogue | server catalogue | none |
| Webhook verification | environment + line metadata | direct compare | none |

`decryptOrRaw` accepts plaintext legacy data when decryption fails. That
behaviour is preserved for historical consumers and is **not** imported into the
new resolver.

## 2. Compatibility boundary

- Historical consumers keep using `CommunicationLine` + `decryptOrRaw` until a
  migration is explicitly approved.
- The new `CredentialResolver` never resolves `legacy_encrypted`; it denies with
  `legacy_backend_not_resolvable`.
- There is no automatic fallback between the new backend and the historical
  mechanism in either direction.
- No plaintext legacy value is converted into a form the new resolver accepts.

## 3. Future migration phases (not executed)

### F0 - Inventory without values
Enumerate lines and credential-bearing columns by id, tenant, channel, presence
(has token / has secret), never by value. Record counts per provider and purpose.

### F1 - Classification
Classify each entry by provider, purpose, owner (`line` for lines, `platform`
for env keys), format (encrypted vs plaintext legacy), and whether it is still in
use.

### F2 - Target references
For each entry create a credential identity and version metadata with an
external reference in the approved SecretStore. The value is written directly
by the operator or a one-shot authorized tool, never by a web endpoint and never
into PostgreSQL metadata.

### F3 - Verification
Use `SecretStore.describe` (existence/enabled) and a non-commercial probe.
Never print the value. A failed verification leaves the legacy path active.

### F4 - Rollout by groups
One tenant/purpose group at a time behind a default-off gate:
1. dual-read with an explicit `source` (`reference` or `legacy`) recorded;
2. reference-first once verified;
3. reference-only;
4. stop writing legacy columns.

### F5 - Rollback
Flip the group gate back to legacy. References remain registered but inactive;
no value is deleted during the rollback window.

### F6 - Retirement
After a retention period and with a verified rollback plan, revoke versions and
delete legacy ciphertext under the retention policy. Audit rows remain.

## 4. Explicit separation

- **Schema migration:** additive tables (already done in 102). It moves no value.
- **Value migration:** external, operator-driven, not automated here.
- **Consumer update:** each caller moves to the resolver separately, with its
  own tests.

## 5. Prohibitions

- No automatic credential export.
- No dual-write without authorization.
- No decryption of production values in this phase.
- No deletion of legacy columns or evidence.

## 6. Phase 2.8F.5.3 update (no transfer executed)

The GCP adapter makes the future target concrete, but **no value was moved**:

| Form | State |
| --- | --- |
| Metadata in PostgreSQL | `ProviderCredential` + `ProviderCredentialVersion` (owner, provider, purpose, logical reference, exact external version) |
| Existing encrypted secrets | unchanged; legacy backend still not resolvable by the new resolver |
| Legacy plaintext | not read, not exported |
| Environment variables | historical consumers still use them; the resolver has no `process.env` fallback for private operations |
| Future GCP references | closed `gcp-sm:` grammar, exact version, server-built resource name |
| Versioning / rotation | new version row + exact external version; no silent `latest` |
| Validation | `describe` via metadata, `access` via CRC32C-verified value |
| Rollback | keep the old backend and reference rows; no destructive step |
| Retirement of old mechanisms | only after F.5.4+ evidence and explicit authorization |

Integration matrix for F.5.4: provider → operation → owner scope → purpose →
credential reference → budget operation → gateway operation. It is prepared,
not executed. No real secret was read or written.
