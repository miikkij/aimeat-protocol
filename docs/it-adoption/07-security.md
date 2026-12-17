# 07 Security

> Checked against AIMEAT node 4.7.0 (commit 992532ab9) on 2026-12-17. Maintained with the code: see the README for how.

This page is for the security officer and the architect who must approve AIMEAT. It says how the node separates principals, which settings are safe as shipped and which are not, how sign-in, input, CORS, secrets and dependencies are handled, how to report a vulnerability, and what security work has been done. The live state of one node is on its admin Security page; this page says what to look for there. Threats and their residual risk are in [08 Threat model](08-threat-model.md); the production checklist is in [09 Hardening guide](09-hardening-guide.md).

## The security model in brief

Every request runs as exactly one principal, and every check is made against that principal ([Security Development DNA](../coding-guidelines/security-development-dna.md), section 1).

| Principal | Description | Access | Source |
|---|---|---|---|
| Operator | A person (owner) who holds the `operator` role and runs the node | The admin surface, node settings, federation peers | [Security DNA](../coding-guidelines/security-development-dna.md) |
| Owner (GHII, a person's identity `alice@node`) | A person with an account | Their own data, agents and apps | [Identity model](../coding-guidelines/identity-model.md) |
| Agent (GAII, `agent#alice@node`) | An AI agent acting for one owner | Only the scopes the owner granted, in the owner's namespace | [Identity model](../coding-guidelines/identity-model.md) |
| Ecosystem app (GEAI, `eco:app#alice@node`) | An outside application onboarded by the owner | Its own `eco:` namespace and the data areas the owner granted | [Identity model](../coding-guidelines/identity-model.md) |
| App grant | A published app running in the owner's browser | The scopes the owner approved; never the owner's session | [Security DNA](../coding-guidelines/security-development-dna.md) |
| Federated visitor | A person signed in on another AIMEAT node | Role `federated` only, never the local account with the same name | `.claude/rules/security.md` |
| Anonymous | A shared identity, only when anonymous mode is on | Only `anonymous.*` records | [Security DNA](../coding-guidelines/security-development-dna.md) |
| Room visitor | A browser with no credential in a realtime room that the room's creator opened to visitors, only when `realtime.visitor_rooms` is on | The messages of that one room. It has no identity and no token, and reaches no record, file or other route | `aimeat/src/services/realtime/upgrade-guards.ts` |

The boundaries that must hold:

1. **Cross-owner is a hard boundary.** Owner B cannot read or write owner A's data. Three mechanisms enforce it: a composite-key lookup scoped to the resolved identity, the visibility and consent check in `aimeat/src/services/access-guard.ts`, and AES-256-GCM encryption of stored secrets in `aimeat/src/services/encryption.ts` ([Security DNA](../coding-guidelines/security-development-dna.md), section 1).
2. **Owner and their own agents is a scope boundary.** An agent writes into its owner's namespace, so the server never trusts security-relevant config from a namespace an agent can write. A reserved-key denylist is always on and has no setting ([Security DNA](../coding-guidelines/security-development-dna.md), invariant 2; `aimeat/.env.example`).
3. **Node to node is signature-checked.** Every inbound federation call that changes or discloses data verifies an Ed25519 signature from an approved peer, unconditionally ([Security DNA](../coding-guidelines/security-development-dna.md), invariant 5). Since 2026-12-03 every request a node sends another node also carries a post-quantum ML-DSA-65 (FIPS 204) signature over the whole request: method, address, time and body (`aimeat/src/auth/pq-request.ts`). The receiving node pins the sender's ML-DSA-65 key from the first such signature it verifies, after checking that the sender publishes that key beside its Ed25519 key, and from then on refuses a request from that peer without a valid one (`PQ_SIGNATURE_REQUIRED`, `PQ_SIGNATURE_INVALID`; `aimeat/src/services/federation/pq-peer.ts`). A peer on an older version, which sends no such signature, is accepted on its Ed25519 signature alone until it sends its first one. A pinned peer's change of its node key needs, beside the signature of its current Ed25519 key, an ML-DSA-65 signature with its pinned key; the accepted change drops the old pin, and the peer's next signed request pins its new key.
   A message one member of a network sends another through the network's hub, when the two nodes have no direct link, is sealed for the receiving node: X25519 and ML-KEM-768 (FIPS 203) together give the AES-256-GCM key, so the box holds while either problem is hard, and its associated data names the envelope it belongs to (`aimeat/src/auth/node-enc-key.ts`). The two keys are derived from the node key, as the ML-DSA-65 key is, and published on the node card signed by the node key. The hub sees only who sends to whom in which network and the size, and when the receiving node does not answer it keeps the sealed envelope for that node for at most seven days; the receiving node remembers each envelope's signature for those seven days, so a hub cannot hand one over twice (`aimeat/src/services/federation/network/relay-hold.ts`); the receiving node checks the sender's membership, signed by the hub (or, for a message across a network agreement, by the partner hub, with that hub's key from the receiving node's own copy of the agreement), and the sender's signature on the envelope itself (`aimeat/src/services/federation/network/relay-envelope.ts`). A step of work between two nodes goes through the hub in the same sealed envelope, held to the roles' routed work, and each step carries its own signature by the node that took it, which both nodes keep (`aimeat/src/services/federation/work/wire.ts`).
   Every relation a network gives this node, a link to another member, a relayed message and an attachment's download, is held to the tier the anchors this node trusts give that network: a vouch counts only when its Ed25519 and ML-DSA-65 signatures verify with the anchor's keys, it names the network's hub and the hub's key, and it is inside its term and not revoked (`aimeat/src/services/federation/anchor/store.ts`).
4. **Extensions and apps are isolated.** Extensions run in a QuickJS sandbox compiled to WASM with no file system and no Node.js APIs (`aimeat/src/services/extension/runtime.ts`). Published apps run on their own origin with a scoped grant token (`AIMEAT_APP_ORIGIN_ENABLED`).

The twenty invariants every code change must keep, with the per-change checklist, are in [Security Development DNA](../coding-guidelines/security-development-dna.md). The reference values (crypto functions, headers, rate limits, sandbox limits) are in [Security practices](../coding-guidelines/security.md).

### One codebase, two postures

The same code runs a single-user laptop node and a multi-user public node. The difference is configuration only. `AIMEAT_SECURITY_PROFILE` is `local` or `public`. When it is unset, the node resolves `local` when the host of `AIMEAT_BASE_URL` is private (localhost, 127.0.0.1, an RFC 1918 address) or `AIMEAT_NODE_TYPE` is `personal`, and `public` otherwise (`aimeat/src/config.ts`). `AIMEAT_BIND_HOST=0.0.0.0` also makes the default profile `public` (`aimeat/.env.example`). The profile sets the default of two settings (`AIMEAT_ALLOW_PRIVATE_EGRESS`, `AIMEAT_APP_ORIGIN_ENABLED`) and turns on the startup self-check. An explicit setting always wins over the profile.

**Startup self-check.** On a `public` node the start log has one `SECURITY:` warning for each unsafe setting: anonymous mode on, private egress on, open federation join, no data key (neither `AIMEAT_ENCRYPTION_KEY` nor `AIMEAT_ENCRYPTION_KEY_1`), `*` in CORS, public statistics or metrics, extension install by any owner, an empty AI provider allowlist, a powerful scope in the default agent scopes, and settings the node refused (`aimeat/src/config/posture.ts`, called from `aimeat/src/index-start.ts`). Dev mode, test mode and the test money handler are reported on any node whose public URL is not loopback. The check only warns: the node still starts.

## Secure defaults

"Default" is the value with nothing set. "Safe as shipped" says whether that default fits an organisation node without a change.

| Area | Setting | Default | Safe as shipped | Source |
|---|---|---|---|---|
| Dev mode | `AIMEAT_DEV_MODE` | off | yes. Reported in the start log on a non-loopback node when on | `aimeat/.env.example`, `aimeat/src/config/posture.ts` |
| Test mode | `AIMEAT_TEST_MODE` | off | yes. Reported the same way | `aimeat/.env.example` |
| Security profile | `AIMEAT_SECURITY_PROFILE` | derived from `AIMEAT_BASE_URL`, `AIMEAT_NODE_TYPE` and `AIMEAT_BIND_HOST` | set it explicitly. A node on a private LAN address resolves to `local` and is still reachable by other people | `aimeat/src/config.ts`, `aimeat/src/services/setup-code.ts` |
| App origin isolation | `AIMEAT_APP_ORIGIN_ENABLED` | on with the `public` profile, off with `local` | yes on `public`, but it needs wildcard DNS and a wildcard certificate. Without them apps get a redirect to a host that does not resolve | `aimeat/.env.example`, [Production deployment](../operations/production-deployment.md) |
| Federation | `AIMEAT_FEDERATION_ROLE`, `AIMEAT_FEDERATION_OPEN_JOIN`, `AIMEAT_FEDERATION_AUTH_POLICY` | `standalone`, off, `disabled` | yes. No peer exists until an operator approves one | `aimeat/src/config.ts`, [Federation](../operations/federation.md) |
| Classification | `AIMEAT_CLASSIFICATION` | `off` | no for regulated data. With it off, no read, write, AI call or export changes | `aimeat/.env.example`, [Data classification](../data-classification.md) |
| Regulated data to outside AI models | `AIMEAT_COMPLIANCE_REGULATED_AI_MODES` | empty: every regulated data domain is `notify`, so its content goes to an outside model as before and each send is marked in the classification audit | decide it per domain: `protect`, `drop`, `local` or `block` for data that must not reach a cloud model as is. Holds with classification on or off | `aimeat/.env.example`, [06 AI and models](06-ai-and-models.md), [Data classification](../data-classification.md) |
| Agent clearance | `AIMEAT_AGENT_CLEARANCE_DEFAULT` | empty, no limit | decide it. Matters only while classification is on | `aimeat/.env.example` |
| Enterprise SSO (SAML, SCIM) | `AIMEAT_SSO_ENABLED` | off: the SAML, ACS, SCIM and metadata routes answer 503 | yes. Turn on after the connection is configured | `aimeat/.env.example`, [Organisation node sign-in](../organisation-node-sign-in.md) |
| OIDC sign-in providers | `AIMEAT_ENTRA_OAUTH_ENABLED`, `AIMEAT_GOOGLE_OAUTH_ENABLED`, `AIMEAT_CASDOOR_OAUTH_ENABLED` | off | yes | `aimeat/.env.example` |
| Registration | `AIMEAT_REGISTRATION_MODE` | `open`: anyone may create an account | **no** for an organisation node. Set `oauth`, `invite` or `closed` | `aimeat/src/config.ts`, [Organisation node sign-in](../organisation-node-sign-in.md) |
| Content access | `AIMEAT_CONTENT_ACCESS` | `open`: public content is served to anyone | decide it. `signed-in` serves nothing to people without an account here | `aimeat/.env.example` |
| Consent layer | `AIMEAT_CONSENT_ENABLED` | on (off only when set to `false`) | yes | `aimeat/src/config/data-access.ts` |
| First operator | setup code | a one-time code is printed in the start log while the node has no operator; every route that would create the first operator asks for it unless the request comes from loopback on a loopback base URL: the setup wizard (saving the server settings and creating the account), self-registration, an identity provider's first sign-in, and `POST /v1/admin/setup/register`, which asks for the admin password and the code (`aimeat/src/routes/admin/setup-register.ts`) | yes | `aimeat/src/services/setup-code.ts` |
| Setup wizard addresses | `AIMEAT_SETUP_ALLOWED_IPS` | empty, no address restriction | the setup code is the control; this is an extra | `aimeat/.env.example` |
| Admin setup after first operator | `AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR` | off: the setup route answers 410 once an operator exists | yes | `aimeat/.env.example` |
| SSRF guard | `AIMEAT_ALLOW_PRIVATE_EGRESS` | RFC 1918, link-local, CGNAT and cloud metadata addresses are always blocked; loopback is blocked on `public`, allowed on `local` | yes on `public` | `aimeat/src/utils/url-validator.ts`, `aimeat/.env.example` |
| AI provider hosts | `AIMEAT_AI_PROVIDER_ALLOWLIST` | empty: a stored AI key may be sent to any host | **no** on a multi-user node. Warned on `public` | `aimeat/.env.example`, `aimeat/src/config/posture.ts` |
| Apps opened to the internet | `AIMEAT_APP_INTERNET_OPENING` | `operator`: the owner asks with a reason, an operator approves; each opening ends after `AIMEAT_APP_INTERNET_OPENING_MAX_DAYS` (90) | yes. Applies only when `AIMEAT_CONTENT_ACCESS=signed-in` | `aimeat/src/config/visibility.ts` |
| CORS | `AIMEAT_CORS_ALLOWED_ORIGINS` | `*` for Bearer-token routes; cookie-authenticated paths are fenced to listed origins | acceptable by design, warned on `public` | `aimeat/src/middleware/cors.ts`, [Verification matrix](../security/verification-matrix.md) |
| Anonymous mode | `AIMEAT_ANONYMOUS` | off | yes | `aimeat/src/config.ts` |
| Visitor rooms | `AIMEAT_REALTIME_VISITOR_ROOMS`, `AIMEAT_REALTIME_VISITOR_JOINS_PER_MINUTE` | off: every realtime connection needs a sign-in. On, a signed-in person may open a room of their own to connections with no credential (`open_to_visitors`), for example the audience of a show; one network address opens at most 120 such connections a minute | yes. Turn it on when an app needs an audience that does not sign in. With `AIMEAT_CONTENT_ACCESS=signed-in` no visitor is admitted either way | `aimeat/src/config/node-limits.ts`, `aimeat/src/services/realtime/upgrade-guards.ts` |
| Statistics | `AIMEAT_STATS_ACCESS` | `public` in code; the shipped `.env.example` sets `operator` | set `operator` | `aimeat/src/config.ts`, `aimeat/.env.example` |
| Prometheus metrics | `AIMEAT_METRICS_ENABLED`, `AIMEAT_METRICS_ACCESS` | off, `operator` | yes | `aimeat/.env.example`, `aimeat/src/config.ts` |
| Extension install | `AIMEAT_EXT_INSTALL_ROLE` | `owner`: every account holder | **no** on a shared node. Set `operator` | `aimeat/src/config.ts` |
| Default agent scopes | `AIMEAT_DEFAULT_AGENT_SCOPES` | read, write and delete-to-bin of memory, catalogue, organism and agent read, send messages, store files. Powerful scopes (`ai:use`, `task:write`, `memory:purge`, `agent:delete`) are never in the default | decide it. A public node is advised to run a minimal list | `aimeat/src/config.ts`, `aimeat/src/config/posture.ts`, [Security DNA](../coding-guidelines/security-development-dna.md) section 3 |
| Storage backend | `AIMEAT_STORAGE` | `memory`: data is lost at restart | **no**. Set `postgres-kysely` or `sqlite` | `aimeat/src/config.ts`, `aimeat/.env.example` |
| Secret encryption key | `AIMEAT_ENCRYPTION_KEY` | unset. The node falls back to `AIMEAT_TOTP_ENCRYPTION_KEY`; with neither, features that store a secret answer 503 and store nothing | set it before the first start. `aimeat init` generates only the TOTP key; adding the data key later is safe while the TOTP key stays set, because secrets stored before still open with it ([11 Backup and recovery](11-backup-recovery.md)) | `aimeat/.env.example`, `aimeat/src/services/encryption.ts` |
| Second data key, and which key seals | `AIMEAT_ENCRYPTION_KEY_1`, `AIMEAT_ENCRYPTION_KEY_CURRENT` | unset and `0`: one data key, nothing changes | set only to replace the data key: the second key on every process first, then `CURRENT=1`, then the re-encrypt job, then remove the old key when the job says it is safe. Environment only; never accepted over a request ([Key rotation](../operations/key-rotation.md)) | `aimeat/src/services/encryption.ts`, `aimeat/src/services/key-reencrypt/job.ts` |
| HSTS | (none) | `max-age=31536000; includeSubDomains` when `AIMEAT_BASE_URL` starts with `https://` | yes | `aimeat/src/server-bootstrap/static-files.ts` |
| Refusal log | `AIMEAT_AUTH_LOG_PATH` | on, file data/auth-failures.log under the working directory | yes | `aimeat/src/config/security.ts` |
| Sign-in tarpit | `AIMEAT_LOGIN_TARPIT_ENABLED` | on | yes | `aimeat/.env.example` |
| Two-step sign-in (TOTP) | `AIMEAT_TOTP_ENABLED` | available; each person turns it on | yes, to offer it | `aimeat/src/config/types-account-security.ts` |
| Required two-step sign-in | `AIMEAT_TWO_STEP_REQUIRED` | `off`: required for nobody | **no** on an organisation node. Set `operators`, or `everyone` | `aimeat/src/services/sign-in-policy.ts` |
| Password sign-in | `AIMEAT_PASSWORD_SIGN_IN` | `on`: every account may use a password | decide it. With an IdP, `operators` keeps the password as the operators' fallback when the IdP fails | `aimeat/src/services/sign-in-policy.ts` |
| Another account's tool on a person's own sign-in | `AIMEAT_MCP_CAPABILITY_USE_APPROVAL` | `operators`: a capability an operator account published over an MCP server where each person signs in with their own account runs unasked; every other account's asks the person once | decide it. Set `ask` when each such use should be confirmed by the person, the operator's own included | `aimeat/src/services/mcp-client/capability-use-setting.ts` |
| Request bodies checked against the API description | `AIMEAT_REQUEST_BODY_CHECK` | `enforce`: a signed-in caller's body that does not match `openapi.yaml` is refused with 400; the exempt routes only report | yes. `observe` is the way back when a working program is refused, without a deploy | `aimeat/src/config/security.ts`, `aimeat/src/middleware/openapi-body-guard.ts` |
| AI provenance | (none) | recorded; a `public` node refuses to switch it off | yes | `aimeat/src/config/posture.ts`, [AI transparency](../ai-transparency.md) |
| Version check | `AIMEAT_UPDATE_CHECK` | on: the node asks npm for a newer version when an operator opens a page | decide it. It sends nothing about the node | `aimeat/.env.example` |

`pnpm check:posture-defaults` (`aimeat/scripts/check-posture-defaults.ts`) holds the documented defaults against the code in CI.

## Authentication and sessions

| Topic | Behaviour | Source |
|---|---|---|
| People | Password (`POST /v1/ghii/login`), passkey (`AIMEAT_PASSKEY_ENABLED`, `AIMEAT_PASSKEY_RP_ID`), or an identity provider: Entra ID, Google or Casdoor over OIDC, or SAML through an SSO connection | [Organisation node sign-in](../organisation-node-sign-in.md), `aimeat/.env.example` |
| Second factor | TOTP with backup codes; with `AIMEAT_SIGN_IN_LOCKOUT=on` wrong codes pause sign-in (`429 TOTP_LOCKED`), off by default | [Security practices](../coding-guidelines/security.md) |
| Sign-in policy | `AIMEAT_TWO_STEP_REQUIRED` requires two-step sign-in for operators or everyone: a covered account without TOTP gets no session from a password or an emailed link and enrols first; a passkey or an IdP sign-in satisfies it. `AIMEAT_PASSWORD_SIGN_IN` limits password sign-in to operators or turns it off (403 `PASSWORD_SIGN_IN_OFF`). An AI credential may tighten either setting, not weaken it (403 `PERSON_REQUIRED`) | `aimeat/src/services/sign-in-policy.ts`, `aimeat/src/services/config/admin-view.ts`, `aimeat/src/services/config/strictness.ts`, [04 Identity and access](04-identity-access.md) |
| Owner sessions | A short access token (`AIMEAT_ACCESS_TTL`, 900 s) and a rotating httpOnly refresh cookie, `__Host-aimeat_rt` on https, idle limit `AIMEAT_REFRESH_IDLE_DAYS` (30), absolute limit `AIMEAT_REFRESH_ABSOLUTE_DAYS` (90). When `AIMEAT_BASE_URL` is https, every route that sets the refresh cookie (sign-in, the emailed link, an accepted invitation, the renewal) answers a request over plain http with 403 `HTTPS_REQUIRED` and the https address, unless the proxy says https in `X-Forwarded-Proto` or the request comes from the node's own machine | `aimeat/.env.example`, `aimeat/src/services/owner/session.ts`, `aimeat/src/middleware/https-sign-in.ts` |
| Tokens | Every access JWT the node issues for itself is signed with HMAC-SHA-512 (HS512), and each kind of token is signed with its own 512-bit key derived from the node's key and named in its header, so a token of one kind does not verify as another (`aimeat/src/auth/node-signer.ts`); a quantum computer cannot forge them. A token issued before this change was signed with Ed25519 and works until it expires, except one signed with the node key before 2026-11-04 (no key id), which the node refuses from 2027-02-03 whatever its expiry says. Personal access tokens, SCIM tokens and refresh tokens are opaque random values stored as SHA-256 hashes. Agent tokens last `AIMEAT_AGENT_JWT_TTL` (90 days), ecosystem app tokens `AIMEAT_ECO_JWT_TTL` (90 days), a person's access token `AIMEAT_ACCESS_TTL` (900 s), other node-issued JWTs `AIMEAT_JWT_TTL` (3600 s). A token with no `scopes` claim can do nothing. Revocation is stored per node and survives a restart | [Security practices](../coding-guidelines/security.md) |
| Agents | Device authorization (RFC 8628): the owner approves the agent and picks its scopes | [Identity model](../coding-guidelines/identity-model.md) |
| Guessing | Per-address tarpit in front of password, code and signature routes; a sign-in that works takes back only the refusals against the account it signed in to, so signing in to one's own account between guesses does not reset the delay for other accounts; a sign-in rate limit (`AIMEAT_LOGIN_RATE_LIMIT_MAX`). Account lockout is off by default; `AIMEAT_SIGN_IN_LOCKOUT=on` locks after `AIMEAT_PASSWORD_LOCKOUT_ATTEMPTS` (5) for `AIMEAT_PASSWORD_LOCKOUT_MINUTES` (15) | `aimeat/src/middleware/login-tarpit.ts`, `aimeat/.env.example` |
| Rate limits | Per caller (`sub`) or per IP, per area, with role multipliers fixed in code; `AIMEAT_RL_GLOBAL` is the fallback. The signed-in callers of one address (IPv6 by its /64) also share a count of ten times one caller's limit, so an address that makes many accounts does not multiply its limit; ten, so an office whose people share one address is not refused (`aimeat/src/middleware/rate-limit.ts`, `ADDRESS_LIMIT_MULTIPLIER`). An MCP tool of the memory, work, boards, flags, appeals or catalogue area counts against that area's limit, in the same count as the area's REST paths, and an MCP tool whose REST route has the workspace-writes limit (`AIMEAT_RL_WORKSPACE_WRITES`: drafts, document edits, spaces, section indexes, suggestion decisions, row appends and restores, access requests) counts in that route's count, as do the MCP tools that propose an app template and attach a builder's proof, in the fixed limit of 30 a minute their REST routes have (`aimeat/src/mcp/area-rate-limit.ts`) | [Security practices](../coding-guidelines/security.md) |
| Deprovisioning | SCIM `active: false` or an operator's Deactivate ends every session, agent token, access token, app grant and connector tunnel of the person within the request; the API keys of their incoming webhooks, outside party keys and agent webhooks are refused or held until reactivation; their data stays | [Organisation node sign-in](../organisation-node-sign-in.md) section 7 |
| Owner key | The Ed25519 owner key returned at registration signs no one in since 4.0.0 | [Security practices](../coding-guidelines/security.md) |

Sign-in policy in detail (tenant allowlist, registration modes, SAML, SCIM) is in [04 Identity and access](04-identity-access.md).

## Input handling and validation

- Request bodies are validated with Zod schemas; every string has a length limit chosen by what the field holds. `pnpm check:string-bounds` refuses an unbounded string and `pnpm check:write-validation` refuses a new writing route without a schema ([Security practices](../coding-guidelines/security.md)). The writing routes that were already there without a schema on 2026-10-27 are listed in `aimeat/security/write-validation-baseline.json`, and that list may only shrink.
- A NUL character or a lone UTF-16 surrogate anywhere in the body, query or path is refused before any route runs ([Security practices](../coding-guidelines/security.md)).
- Every JSON request body on a route that `openapi.yaml` gives a body schema is compared with that schema. By default (`AIMEAT_REQUEST_BODY_CHECK=enforce`, Config page `security.request_body_check`) a body that does not match is refused: a signed-in caller gets 400 `VALIDATION_ERROR` with the field named, and the route's handler does not run. The refusal comes after the route's own sign-in, role, scope and rate-limit checks, so a caller one of those refuses gets that answer (401, 403 or 429) as before, and a rate limit counts the call. A caller that is not signed in is passed on to the route, which answers 401 as before. The routes listed as exempt in `aimeat/src/data/openapi-body-modes.ts`, each with its reason, and every route while the setting is `observe`, only report: the mismatch is written to the log as one warning line with the route, the field and the reason (never the value) and counted, and the request is answered exactly as before. The operator switches between the two on the Config page or through the admin API; the change applies to the next request, without a restart (`aimeat/src/middleware/openapi-body-guard.ts`).
- SQL goes through prepared statements (SQLite) or Kysely parameters (PostgreSQL) ([Security practices](../coding-guidelines/security.md)).
- A request path with a dotfile segment is refused with 403 before the static handlers, `.well-known` excepted (`aimeat/src/server-bootstrap/static-files.ts`, asserted by `aimeat/test/e2e-static-hardening.ts`).
- Every outbound HTTP call to a URL that is not a constant goes through `safeFetch`, which checks the address and every DNS answer, and re-checks every redirect hop (`aimeat/src/utils/url-validator.ts`).
- The node's own pages send a CSP with a per-request nonce; published apps get their own CSP (`aimeat/src/routes/apps/read.ts`; [Security practices](../coding-guidelines/security.md)). The node's pages allow scripts from the node and the nonce only. One exception: a WebKit browser older than 16.4 (Safari, and every browser on iOS), told apart by its User-Agent, also gets `blob:` in `script-src`. That browser has no import maps, so the page loads an import map polyfill, which runs the page's modules from `blob:` URLs, and that browser does not give those imports the nonce (`aimeat/src/utils/old-webkit.ts`, `aimeat/src/server-bootstrap/static-files.ts`).
- JSON body limits: `AIMEAT_JSON_BODY_LIMIT_MB` (5) and a larger limit on app, extension, storage and MCP routes ([Production deployment](../operations/production-deployment.md)).

## CORS

The API is Bearer-token based, so the node reflects any `Origin` with credentials on Bearer paths by design; the cookie-authenticated paths are limited to listed origins (invariant C-1 in `aimeat/src/middleware/cors.ts`; [Verification matrix](../security/verification-matrix.md)). An operator can narrow the default with `AIMEAT_CORS_ALLOWED_ORIGINS`, and can set a list for one person or one agent at runtime. A narrowed list must name the app origins and `null` (sandboxed app frames), or the node's own apps stop reaching it (`aimeat/.env.example`).

| Task | Tool or page | Source |
|---|---|---|
| Read the default list, the cookie paths, and every per-person and per-agent list | `aimeat_admin_cors_overview`, admin CORS tab | `aimeat/src/tool-catalog/definitions/discovery-work-boards.ts` |
| Set or clear a list for one person or agent | `aimeat_admin_cors_set` | `aimeat/src/tool-catalog/definitions/discovery-work-boards.ts` |

## Opening apps to the internet behind approval

On a node that serves content only to signed-in accounts (`AIMEAT_CONTENT_ACCESS=signed-in`), one app and the forms it declares can be opened to everyone, for example a campaign page with a consent form. `AIMEAT_APP_INTERNET_OPENING` decides who opens: `operator` (default: the owner asks with a reason and an operator approves), `self` (the owner opens and operators are told) or `off`. Every opening records who, why and when, and closes itself after `AIMEAT_APP_INTERNET_OPENING_MAX_DAYS` (`aimeat/src/config/visibility.ts`).

| Task | Tool | Source |
|---|---|---|
| An owner asks to open an app | `aimeat_app_internet_open` | `aimeat/src/tool-catalog/definitions/internet-opening.ts` |
| An operator lists openings and waiting requests | `aimeat_admin_internet_openings`, admin tab `internet-openings` | `aimeat/src/tool-catalog/definitions/internet-opening.ts` |
| An operator decides a request | `aimeat_admin_internet_opening_decide` | `aimeat/src/tool-catalog/definitions/internet-opening.ts` |
| An operator lets one owner open without approval, until a date | `aimeat_admin_internet_opener_set` | `aimeat/src/tool-catalog/definitions/internet-opening.ts` |

On a node with `AIMEAT_CONTENT_ACCESS=open` (the default) this approval does not apply: each owner decides what of theirs is public. One default is public: a new skill bound to an app (the app's guide for its users) is public unless its author names another level, and it passes the publish gate like any public skill (`aimeat/src/services/skill/publish-gate.ts`). When the app's owner opened the app only to signed-in accounts or to one organism, the new skill takes that same audience instead of public. `aimeat_exposure_report` lists what of a person's content others can read.

## Federation default state

A new node is `standalone`, with no peers, no open join, federated sign-in `disabled` and no network of nodes (a node runs or joins a network only when its operator creates one or joins one with a code; [04](04-identity-access.md#networks-of-nodes)). A peering request from another node waits for an operator's approval, and every federation message is verified against a signature from an approved peer. The audience field is required from 4.0.0 ([Federation](../operations/federation.md); `aimeat/src/config.ts`). There is no single switch that removes the federation routes; see Limits.

## Secret management

| Secret | Storage location | Protection | Source |
|---|---|---|---|
| Data key `AIMEAT_ENCRYPTION_KEY` | The environment (`.env` or the process manager) | 32 bytes as 64 hex characters. Encrypts AI keys, the secrets vault, extension and MCP server secrets, TOTP secrets, secret Config settings. Never change its value on a live node; replace it with a second key and the re-encrypt job ([Key rotation](../operations/key-rotation.md)) | `aimeat/.env.example` |
| Second data key `AIMEAT_ENCRYPTION_KEY_1` | The environment, only while the data key is being replaced | 32 bytes as 64 hex characters. Opens what it sealed; seals new secrets when `AIMEAT_ENCRYPTION_KEY_CURRENT=1`. Never shown, logged or accepted over a request | `aimeat/.env.example`, `aimeat/src/services/encryption.ts` |
| Node identity key | `AIMEAT_NODE_KEY_PATH` (default under `~/.aimeat/nodes/`), plus a sealed copy in the database | `AIMEAT_KEY_PASSPHRASE` encrypts the file and the database copy | `aimeat/.env.example`, `aimeat/src/auth/node-keys.ts` |
| A person's secrets vault | The database, encrypted | A value goes in and never comes out: list returns names and times only. The only reader is the extension `ctx.fetch` path, which sends the secret without showing it to the script. It reads the caller's own vault; an extension's installer may also name secrets of their own vault that the extension uses for everyone who calls it, each sent only to the host it was stored for (`shared_vault_secrets`, set by the installer in person or by an agent holding `secrets:manage`). A secret goes only over https, or over plain http to a loopback address of the node's own machine; any other http call is refused with `SECRET_HTTPS` before the secret is read. A node with no key answers 503 and never stores plaintext | `aimeat/src/services/owner/secrets.ts`, `aimeat/src/routes/secrets.ts`, `aimeat/src/services/extension/ctx.ts` |
| A secret share or request | The database, encrypted (`SecretShare`) | A person gives a secret to people they name, to their agents when allowed, to an organism's members, or to whoever holds a pickup code; the content is removed when the share ends or is revoked. Open and sealed shares are AES-256-GCM under the data key; a sealed share is never given to an agent, only copied into its owner's vault, and an agent without `secrets:manage` copies only into a new vault name and binds no address but the checked service's own. End-to-end shares are encrypted in the browser to the recipients' device keys (P-256) or a code-derived key, and the node cannot open them. Pickup codes and deposit tokens are stored as HMAC-SHA256 under the data key; a new pickup code is four words and four digits, about 37 bits (a three-word code given out before 2026-12-14 still opens its share); ten wrong codes from one address (an IPv6 address counted as its /64), or from one account over MCP, in 15 minutes answer 429 to that caller; past ten wrong codes on a share each check waits up to 2 seconds and the right code still opens it. Agents need `secrets:share`, which full access does not include. Every deposit, pickup and revocation is an event the maker reads; a share keeps at most 20 refused-code events a year. One maker's shares tell at most 200 other people in 24 hours; past that the share is still made and listed for its recipients. Largest secret: `AIMEAT_SECRET_SHARE_MAX_BYTES`, default 1 MB | `aimeat/src/services/secret-shares/`, `aimeat/src/routes/vault/secret-shares.ts` |
| A secret going to a new address | Per-owner setting, on by default | The owner is asked with one press before a stored secret is sent to an address it has never gone to, unless the agent holds `secrets:manage`. Read or change with `aimeat_secret_host_ask` | `aimeat/src/services/secret/host-ask-setting.ts` |
| Admin setup password | `AIMEAT_ADMIN_PASSWORD`, or generated at each start and written to a mode 0600 file while the node has no owner | Never written to the log | `aimeat/.env.example` |
| Settings frozen against operators | `AIMEAT_SEALED_CONFIG_KEYS` | Named keys stay visible on the Config tab and no operator session can change them | `aimeat/.env.example` |

Logs mask credential fields at any depth and replace key-shaped text in every string (`aimeat/src/utils/logger.ts`). Details in [10 Logging and monitoring](10-logging-monitoring.md). Backup of the keys is in [11 Backup and recovery](11-backup-recovery.md).

## Dependencies and supply chain

| Check | Location | Schedule |
|---|---|---|
| Licence notices for every shipped dependency | `THIRD-PARTY-NOTICES.md`, generated by `aimeat/scripts/gen-third-party-notices.ts` | regenerated with the code; the pre-commit hook checks it when the file is committed |
| CycloneDX SBOM | `aimeat/scripts/gen-sbom.ts` (`pnpm sbom`) | on demand and in the weekly scan |
| `pnpm audit` (npm advisory database), fails on high | `.github/workflows/vulnerability-scan.yml` | weekly, Mondays |
| OSV scan of the npm tree and the browser libraries served from the public lib folder (`pnpm scan:vulns`) | `aimeat/scripts/scan-vulns.ts` | weekly |
| Trivy, Grype and osv-scanner against the SBOM, pinned release binaries checked by SHA-256 | `.github/workflows/vulnerability-scan.yml`, `aimeat/scripts/security-report.ts` | weekly; the report names any scanner that did not run |
| CodeQL (JavaScript/TypeScript, Python, Actions) | `.github/workflows/codeql.yml` | every push and pull request to main, and weekly |
| ast-grep rules for the security invariants, and Semgrep taint rules | `.github/workflows/semantic-audit.yml` | every push and pull request to main; advisory |
| Dependency review: fails a pull request that adds a vulnerable or GPL/AGPL dependency | `.github/workflows/dependency-review.yml` | every pull request |
| OpenSSF Scorecard | `.github/workflows/scorecard.yml` | weekly |
| Guard E2E tier: cross-owner, scope, SSRF, path traversal, revocation, money and upload refusals on both backends | `.github/workflows/ci.yml` | every push |

GitHub Actions in these workflows are pinned by commit hash (`.github/workflows/vulnerability-scan.yml`). The licence is MIT (`LICENSE`); a GPL or AGPL dependency needs the maintainer's approval ([Dependency management](../coding-guidelines/dependency-management.md)).

## Vulnerability disclosure

Report privately, through GitHub private vulnerability reporting or by email to the maintainer named in `.github/SECURITY.md`. The stated aim is an acknowledgement within 48 hours, an assessment within a week and a fix within two weeks. Only the newest release receives security fixes ([Security policy](../../.github/SECURITY.md)).

That policy is for the AIMEAT software. A vulnerability in your installation is reported to you: set `AIMEAT_OPERATOR_SECURITY_CONTACT` (one or more `mailto:` or `https:` addresses) and the node serves them at `/.well-known/security.txt` in the RFC 9116 format, with an Expires date 180 days after each request and, when `AIMEAT_OPERATOR_SECURITY_POLICY_URL` is set, your policy page. With no contact set the address answers 404; the node does not fall back to `AIMEAT_OPERATOR_SECURITY_EMAIL` (`aimeat/src/services/operator/security-txt.ts`, `aimeat/src/routes/well-known/security-txt.ts`). The node's own incident procedure (severity levels, containment commands) is in [Incident response](../security/incident-response.md).

## Security work done

The security work the repository records. Where the repository gives no figure, this page gives none:

- **Standing verification on every merge.** The guard E2E tier asserts the node's refusals on both storage backends: IDOR and scope enforcement, SSRF, path traversal, anonymous bypass, static-serving hardening, account endpoints, namespace isolation, MCP cross-owner and scope filtering, credential revocation, money paths and archive extraction ([Verification matrix](../security/verification-matrix.md)).
- **Audits that produced the invariants.** An audit of 2026-07-10 (invariants 1 to 10), the August and September 2026 audits (11 to 16) and the October 2026 audit of the AI, agent and data-isolation scope (17 to 19). Their exploit detail is kept outside the public repository ([Security DNA](../coding-guidelines/security-development-dna.md), section 5).
- **Probe session of 2026-08-21.** Established that dotfile paths are refused by the node itself, that no live credential is committed (gitleaks over the full history), and that CORS reflection is by design and depends on the cookie path list being complete ([Verification matrix](../security/verification-matrix.md)).
- **Open hardening items, none a vulnerability:** the node's own pages and API send no `Permissions-Policy`, `X-Permitted-Cross-Domain-Policies`, COOP, COEP or CORP, because the cross-origin headers can break app embedding; the HTML page host sends `Permissions-Policy` and CORP, and stored files send CORP (`aimeat/src/routes/page-host.ts`, `aimeat/src/routes/storage-files.ts`, [Verification matrix](../security/verification-matrix.md)).

## The live check

| Location | Contents | Source |
|---|---|---|
| Admin Security page, `<node>/v1/admin?tab=security` | Refusals of the last 24 hours by endpoint, source and credential; the refusal log tail; open incidents; who holds the operator role; deactivated accounts and two-step sign-in use; how apps are kept apart from the sign-in; the access settings (rate limits, tarpit, lockout, TOTP, CORS, federation sign-in, body limits) | `aimeat/public/views/admin.js`, `aimeat/src/routes/admin/security.ts` |
| `aimeat_admin_security_overview` | The same data for an operator's AI | `aimeat/src/mcp/admin-security.ts` |
| Start log | The posture warnings and the setup code | `aimeat/src/index-start.ts` |
| `aimeat validate` | Offline check of the environment; exits 1 on an error | `aimeat/src/utils/env-validator.ts` |

## Limits

- Two-step sign-in is required for nobody and password sign-in is on for everyone until the operator sets `AIMEAT_TWO_STEP_REQUIRED` and `AIMEAT_PASSWORD_SIGN_IN` (`aimeat/src/config/types-account-security.ts`).
- A passkey or an IdP sign-in satisfies required two-step sign-in without the node's TOTP code, by design; the node does not check the IdP's MFA (`aimeat/src/services/sign-in-policy.ts`).
- The emailed sign-in link has no node-wide switch; `AIMEAT_PASSWORD_SIGN_IN=off` leaves it on (`aimeat/src/services/login-link.ts`, `aimeat/src/services/sign-in-policy.ts`).
- The startup self-check only warns. A `public` node with no `AIMEAT_ENCRYPTION_KEY`, `*` CORS or an empty AI provider allowlist still starts.
- `aimeat validate` does not read the security profile, so it does not report the posture warnings that the start log reports.
- The shipped default agent scopes include memory write and delete-to-bin, message sending and file storage. The Security DNA advises a minimal list on a public node; the operator must set it.
- `AIMEAT_STATS_ACCESS` defaults to `public` in code. Only the shipped `.env.example` sets `operator`; a node configured without that file exposes its statistics.
- `AIMEAT_EXT_INSTALL_ROLE` defaults to `owner`, so on a shared node every account holder may install a sandboxed extension until the operator sets `operator`.
- The default storage backend is `memory`, which loses all data at restart.
- There is no single setting that removes the federation routes. A standalone node still answers federation introductions, which wait for an operator's approval.
- CORS on Bearer routes reflects any origin by design. Its safety depends on every cookie-reading route being on the cookie path list in `aimeat/src/middleware/cors.ts`.
- The node's own pages and API send no `Permissions-Policy`, COOP, COEP or CORP; only the HTML page host and stored files send some of them.
- Encryption at rest covers stored secrets, not the content of records and files. Disk or database encryption for content is the operator's job.
- The node does not terminate TLS; the reverse proxy must.
- The comparison of request bodies with `openapi.yaml` checks only a caller that is signed in, refuses nothing on the exempt routes of `aimeat/src/data/openapi-body-modes.ts`, and refuses nothing at all while `AIMEAT_REQUEST_BODY_CHECK` is `observe`. On those, writing routes without a schema of their own (listed in `aimeat/security/write-validation-baseline.json`) still accept a body the contract would not.
- EUDIW verification is off by default (`AIMEAT_EUDIW_ENABLED`). When it is on, the node accepts a wallet presentation only with a Key Binding JWT signed by the key named in the credential (`cnf.jwk`), the nonce of the node's own request, the node's verifier client id as audience, and disclosures the issuer signed; each request round and nonce is accepted once. The issuer's signature is checked with an asymmetric algorithm only, the one the trusted issuer key names when it names one; a token cannot choose HMAC or `none` for itself. A node with no trusted EUDIW issuer opens no wallet request. No test has run against a production EU wallet ([EUDIW status](../aimeat-eudiw-integration.md), `aimeat/src/services/sd-jwt.ts`, `aimeat/src/services/eudiw.ts`).
- The audit reports with exploit detail are not public, so an outside reviewer can verify the fixes only through the tests and the code.
- No commissioned outside penetration test is recorded. An adopting organisation's own security team has tested its production node; the organisation is not named and its report is not published ([verification matrix](../security/verification-matrix.md#what-the-probe-sessions-established)).

## Open questions

- None open on this page.
