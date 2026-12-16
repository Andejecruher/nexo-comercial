# OpenAI Local Contract Verification (Phase 2.8F.5.4.1)

## 1. Purpose

Verify the exact request, bounded parsing and transport behavior of the
OpenAI Responses adapter without contacting OpenAI. The evidence is a local TLS
server on the loopback address reached through the real
`ControlledHttpsTransport` with a pinned address and a test-only CA.

It does **not** prove OpenAI availability, compatibility, latency, quality or
data handling.

## 2. Harness

`backend/src/__tests__/unit/extraction/openai-responses.local-contract.test.ts`

- Self-signed certificate for `effect.invalid` and `127.0.0.1`, generated
  locally with OpenSSL.
- HTTPS server bound to `127.0.0.1` on an ephemeral port.
- Transport pinned to `127.0.0.1`; the hostname is never re-resolved.
- Synthetic bearer value only; it is never written into the request body.

## 3. Verified contract

| Check | Evidence |
| --- | --- |
| Exact request body equals the codec output | Deep equality on the server-received JSON |
| Header allowlist | Only `accept`, `authorization`, `connection`, `content-length`, `content-type`, `host` |
| Model snapshot | `gpt-5.4-mini-2026-03-17` |
| Schema strictness | `text.format` json_schema, `strict: true`, closed schema |
| Output ceiling | `max_output_tokens: 4096` |
| No persistence | `store: false` |
| No tools/stream/history | Absence asserted by the codec test |
| Usage metadata | Input, output, total, cached and reasoning fields parsed |
| Provider request id | `x-request-id` is read as bounded metadata |
| Refusal / incomplete | Parsed and classified |
| Hostile answer | Authority keys rejected |
| Timeout | Local transport aborts with `timeout` |
| Cancellation | AbortSignal produces `cancelled` and destroys the local socket |
| Error status | 400 is returned as an HTTP response, not a valid envelope |
| Network failure | Bounded `ExternalTransportError` |

## 4. Honest boundaries

- The destination resolver's production port policy is not bypassed in
  production; this test exercises the transport directly, as the F.3
  transport test does.
- The server is synthetic: it reproduces the documented envelope shape, not
  OpenAI's full response object.
- No real credential, document or external network is used.
- A local green contract is not a commercial or privacy authorization.
