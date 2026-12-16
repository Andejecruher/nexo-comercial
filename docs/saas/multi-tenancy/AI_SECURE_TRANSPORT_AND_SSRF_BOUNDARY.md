# Secure Transport and SSRF Boundary (Phase 2.8F.3)

**Status:** implemented application-layer boundary and controlled HTTPS
transport, verified with unit tests and a local TLS server. No real external
host was contacted. Network-level egress deny-by-default remains an
infrastructure decision.

Related: `AI_EXTERNAL_PROVIDER_SECURITY_MATRIX.md`,
`AI_PROVIDER_DATA_PRIVACY_AND_EGRESS_DESIGN.md`,
`AI_EXTERNAL_OPERATION_CATALOG.md`,
`AI_EXTERNAL_EFFECT_AUTHORIZATION_AND_BINDING.md`.

---

## 1. Threat addressed

The model or a hostile payload must not be able to:

- choose or inject a destination URL, method, port, host, path or header;
- reach loopback, RFC1918, link-local/cloud metadata, CGNAT, unique-local,
  multicast, documentation or otherwise reserved addresses;
- bypass validation with DNS rebinding (validate a public IP, connect to a
  private one);
- follow redirects, proxy headers, ambient proxy environment settings or
  credential forwarding;
- exhaust memory or time with compressed/huge/slow responses;
- capture credentials through headers, query strings, logs or evidence.

## 2. Destination policy (`destination.resolver.ts`, `address.policy.ts`)

`resolveAndPinDestination` accepts only a server-configured catalogue URL:

- protocol must be `https:`;
- URL must not contain username/password;
- port must be empty/443 (default HTTPS only);
- hostname is normalised; literal IPs are classified directly;
- blocked hostnames and suffixes include `localhost`, `metadata`,
  `metadata.google.internal`, `instance-data`, `.local`, `.internal`,
  `.localhost`, `.home.arpa`;
- non-literal hostnames are resolved once with `dns.lookup(host, { all: true,
  verbatim: true })`;
- **every** resolved address is classified; any private/reserved/invalid
  address refuses the whole destination with `blocked_address`/`invalid_address`;
- no addresses refuses with `no_addresses`;
- the first validated address is returned as the pinned address alongside the
  full validated address list and hostname.

Address classification is shared with the existing literal-URL guard
(`http-safety.ts` refactored to use `address.policy.ts`), covering IPv4
private/loopback/link-local/CGNAT/documentation/benchmarking/multicast/reserved
and IPv6 loopback/unspecified/ULA/link-local/multicast/documentation/discard,
plus IPv4-mapped, IPv4-compatible and NAT64-embedded IPv4 forms. Malformed
addresses classify `invalid` and fail closed. There is no allow-private flag.

## 3. Pinned transport (`controlled-https.transport.ts`)

`ControlledHttpsTransport` uses Node `https.request` with an explicit `lookup`
callback that returns only the pinned IP. No second DNS query occurs, so a
resolver cannot rebind between validation and connection while TLS SNI and
certificate hostname verification still use the original hostname. The test
uses an optional `ca` trust anchor; production omits it and uses the system
trust store.

Transport properties:

- HTTPS only; `agent` has `keepAlive: false`; no proxy environment variables are
  read; explicit request headers only (no ambient cookies/auth);
- rejects a non-IP pinned address and non-positive timeout/byte bounds;
- **redirects refused**: any 3xx aborts the response and raises
  `redirect_refused`; redirects are never followed;
- **compression refused**: any `content-encoding` other than empty/`identity`
  raises `compressed_response_refused` before decompression;
- 2xx response requires a JSON content type (`application/json` or `+json`),
  otherwise `content_type_rejected`;
- **byte bound**: declared `content-length` above bound or streamed bytes above
  bound abort the socket (`response_too_large`); body is accumulated only up
  to the bound;
- **timeout bound**: timer aborts request and rejects `timeout`;
- network/socket/TLS errors fail closed as `network_error`; certificate
  mismatch fails closed (verified locally).

The transport takes the already-built request object; it does not construct
URLs from model input and does not inject credentials. The gateway injects the
single credential header inside the credential lease callback and disposes
the lease afterward.

## 4. Request, header and response guards

`external-transport.policy.ts`:

- payload must be a plain JSON object; forbidden authority keys are rejected
  recursively with `request_rejected`;
- nesting depth capped at 8 and nodes at 500; canonical JSON serialization
  (`canonicalizeJson`) ignores key order for stable request hashing; non-finite
  numbers rejected;
- serialized request body capped by catalogue `maxRequestBytes`;
- header allowlist: `content-type`, `accept`, `authorization`, `x-api-key`
  (with catalogue-controlled auth scheme; only `bearer` or fixed
  `x-api-key`/`authorization` header);
- CR/LF/control characters, NUL and overlong headers rejected.

`external-output.guard.ts`:

- parses body strictly as JSON object; arrays/scalars rejected;
- authority-shaped fields (tenant/provider/credential/budget/effect ids,
  permissions, roles, tokens, URLs, endpoints, etc.) are stripped recursively
  before validation;
- closed schema supports string (bounded length), finite number, boolean,
  closed object (unknown keys rejected, required checked), bounded array;
- invalid output at the gateway boundary is contained as `uncertain`, never
  confirmed.

## 5. Tests and evidence levels

Unit and local-TLS evidence (DIRECT for application controls):

| Case | Evidence |
| --- | --- |
| internal hostnames/suffixes blocked | address policy unit test |
| every resolved address checked; public pin; no address fails | resolver unit tests + gateway DNS-once test |
| hostile payload URL/header/authority fields rejected before credential/budget/DNS | gateway unit + PostgreSQL tests |
| private resolution refuses before hold or binding | gateway unit + PostgreSQL test |
| pinned lookup without hostname DNS at connect | local TLS server test |
| redirect refused | local TLS server + gateway unit |
| compressed response refused | local TLS server test |
| non-JSON refused | local TLS server test |
| oversized response aborted | local TLS server test |
| timeout aborted | local TLS server test |
| invalid pinned address rejected | transport unit test |
| certificate hostname mismatch fails | local TLS server test |
| credential sentinel only in injected header, absent from snapshots/evidence/results | unit + PostgreSQL tests |

The local TLS test server binds loopback and is invoked by calling the
transport directly with an explicitly pinned address; it is not an external
network call. Gateway tests that resolve to private addresses assert refusal
without opening a socket.

## 6. Residual risks and explicit limits

- **Infrastructure egress policy is not implemented.** Application validation
  is defence in depth; production still needs network-level deny-by-default
  and allowlisting to catalogued destinations (also relevant to DNS resolver
  or Node TLS compromise).
- No OS-level sandbox/proxy, connection pool isolation or global connection
  concurrency budget exists in this module.
- Idle-timeout beyond total request timeout and TLS session pinning are not
  separately implemented; total timeout and non-keepalive agent bound
  connections.
- DNS resolution trusts the configured resolver; DNSSEC/Resolver integrity is
  out of scope.
- The transport profile is only `https_json`; `managed_sdk`,
  `smtp_client` and `browser_session` profiles have no executable transport
  and all production operations remain blocked.
- No real provider was contacted, so real-world provider redirects, CDN
  compression, certificate chains or rate limits are untested by design.
