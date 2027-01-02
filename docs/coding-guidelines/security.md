# Security Practices

## Overview

This page is the lookup reference: library names, function signatures, environment variables and their defaults, and the headers the node sends. The rules come from [security-development-dna.md](security-development-dna.md): the trust model, the invariants every change must keep, the security posture and the per-change checklist. Read that file before you change a route, auth, storage, federation, an extension or an AI path.

Every fact on this page was read from the code. If the code and this page disagree, the code is right and this page needs a fix. Paths are relative to `aimeat/`.

**This page names settings, not their values.** For each one it says what the setting controls and which config field (`src/config.ts`, `src/config/`) reads it. To see a value:

- The admin **Config** tab (`GET /v1/admin/config`, operator role) shows every setting in `CONFIG_FIELDS` (`src/services/config/schema.ts` and its `internal/schema-*.ts` groups) with its value on this node and where that value came from. A setting nobody changed shows the source `default`, so the value shown is the shipped default. A secret (the data key, the key passphrase) shows only whether it is set. A setting marked immutable takes effect after a restart.
- `aimeat config` prints a separate list (`src/utils/env-config/sections-*.ts`) with each value and its source, the same way. It covers most settings below, but not all of them.
- `aimeat/.env.example` lists each variable with its shipped default, and [b-config.md](../b-config.md) explains the layers a value comes from.
- Every node setting has a `CONFIG_FIELDS` row; `pnpm check:config-coverage` fails for an `AIMEAT_*` variable read under `src/` without one, unless `aimeat/security/config-coverage-exemptions.json` says why.

---

## Authentication & Authorization

### Ed25519 Key Pairs

- Library: `@noble/ed25519` 3.x, async API only. `src/auth/keypair.ts` uses `getPublicKeyAsync` and `signAsync`, so no synchronous SHA-512 setup is needed.
- Functions in `src/auth/keypair.ts`:

  ```typescript
  import { generateKeyPair, sign, verify } from '../auth/keypair.js';

  const { publicKey, privateKey } = await generateKeyPair();   // base64 strings
  const signature = await sign(privateKey, message);           // base64
  const ok = await verify(publicKey, message, signature);      // false on any error, never throws
  ```

- **Owner keys are generated on the server.** `POST /v1/owners` (`src/routes/owners.ts`) and `POST /v1/ghii` (`src/routes/ghii/register-login.ts`) call `generateKeyPair()`, store the public key on the owner record and return the private key once in the response. The node keeps no copy of the private key. The owner key no longer signs anyone in (removed in 4.0.0), and the operator route that issued a new pair was removed on 2026-10-15.
- **Owner-key sign-in was removed in 4.0.0.** `POST /v1/auth/token` with an owner name and a signature made with that key answers `410 OWNER_KEY_LOGIN_OFF` and points to `POST /v1/ghii/login`, whatever `AIMEAT_OWNER_KEY_LOGIN` says (`OWNER_KEY_LOGIN_REMOVED_IN` in `src/config/security.ts`). New code signs owners in with a password session, never with the account key.
- The node's own key pair signs federation messages, and the keys that sign the node's own tokens are derived from it (`src/auth/node-signer.ts`). `AIMEAT_KEY_PASSPHRASE` encrypts the node key on disk. It is read in `src/auth/node-keys.ts` and is the `node.key_passphrase` row of the Config tab, which shows only that it is set (`keyPassphrase`).

### JWT Tokens

- Library: `jose`, algorithm `HS512`, signed with the session key that `src/auth/node-signer.ts` derives from the node's key. Every other token kind (upload, download, share) has a key of its own, so it does not verify as a session.
- Functions in `src/auth/jwt.ts`:

  ```typescript
  import { issueJWT, verifyJWT, revokeToken, isRevoked } from '../auth/jwt.js';

  const token = await issueJWT({ sub, owner, node, roles, scopes }, config.jwtTtlSeconds, sessionId);
  const verified = await verifyJWT(token);          // VerifiedToken | null
  await revokeToken(token, expiresAtEpochSeconds);
  ```

- Claims: `sub` (bare owner name for an owner, the GAII for an agent, the GEAI for an ecosystem app), `owner`, `node`, `roles`, `scopes`, `iat`, `iat_ms`, `exp`, and `jti` when a session id is passed. Optional claims (`mcp_client`, `federated`, `homeNode`, `homeUrl`, `eco_app`, `app_grant`, `app`, `via`, `pat`, `auth_time`, and `aud`, which MCP OAuth tokens set to the MCP endpoint) are written only when set. The full list is the `JWTPayload` interface.
- A missing `scopes` claim is written and read as `[]`, so an agent token that names no scopes can do nothing.
- `issueJWT` throws `AccountDisabledError` (403 `ACCOUNT_DISABLED`) for a deactivated local owner.
- `verifyJWT` reads every federated token as a visitor: role `federated` only, with its home GHII as `sub` and `owner`. See [identity-model.md](identity-model.md#a-visitor-from-another-node).
- Lifetime: `AIMEAT_JWT_TTL`, in seconds (`jwtTtlSeconds` in `src/config.ts`).
- Revocation is stored per node and keyed by a hash of the token's signed header and claims (`tokenIdOf`), so every spelling of a revoked token is refused.

### TOTP 2FA

Library: `otpauth`. Each setting is read in `src/config/types-account-security.ts` (`accountSecurityDefaults`):

| Env var | What it controls | Field |
|---|---|---|
| `AIMEAT_TOTP_ENABLED` | Whether people can turn on two-step sign-in | `totpEnabled` |
| `AIMEAT_TOTP_ISSUER` | The issuer name an authenticator app shows | `totpIssuer` |
| `AIMEAT_TOTP_PERIOD` | How long one code is valid, in seconds | `totpPeriod` |
| `AIMEAT_TOTP_WINDOW` | How many periods before and after the current one are still accepted | `totpWindow` |
| `AIMEAT_TOTP_BACKUP_CODE_COUNT` | How many single-use backup codes a person gets | `totpBackupCodeCount` |
| `AIMEAT_TOTP_MAX_FAILED` | With `AIMEAT_SIGN_IN_LOCKOUT=on`, how many wrong codes pause the account's sign-in (`429 TOTP_LOCKED`, `src/services/sign-in/password-check.ts`). With it off, twenty wrong codes in a row make the next one wait, then this many each time | `totpMaxFailedAttempts` |
| `AIMEAT_TOTP_LOCKOUT_SECONDS` | How long that pause lasts, in seconds | `totpLockoutSeconds` |
| `AIMEAT_TOTP_ENCRYPTION_KEY` | The older name of the at-rest key; see below | `totpSecretEncryptionKey` |

TOTP secrets are encrypted with the key described under [Encryption at rest](#encryption-at-rest).

### Role-Based Access

Who the caller is comes from one object: `callerOf(req, config.nodeId, storage)` in `src/middleware/caller.ts`, which returns a `CallerContext` (`src/services/caller-context.ts`). The rule is in `.claude/rules/security.md` and [identity-model.md](identity-model.md).

Route guards, in `src/auth/middleware.ts` unless noted:

```typescript
requireAuth()                          // a real session; the injected anonymous identity does not pass
optionalAuth()                         // runs globally; may inject the anonymous identity (invariant 6)
requireRole('owner')                   // role present on the token
requireScope('memory:write')           // agents and apps need the word; the owner in person passes
requireAnyScope('a:read', 'b:read')
requireRoleOrScope('agent', 'x:write')
requireLocalSession()                  // refuses a visitor from another node
requireOperator(storage)               // from src/auth/operator-gate.ts
requireModerator(storage)              // same file: an operator, or an account with the moderator role
requireOwnerPrincipal()                // src/auth/account-security.ts: the human in person, no agent, app or ecosystem token
```

The first real owner on a node gets the `operator` role (`POST /v1/owners` in `src/routes/owners.ts`, and `provisionOwner` in `src/services/owner/provisioning.ts`). A request that does not come from the node's own machine needs the one-time setup code from the start log for it (`src/services/node/setup-code.ts`).

---

## Input Validation

### Request Validation

- Request bodies: Zod, through `validateBody(schema, config.nodeId)` from `src/models/schemas.ts`. JSON Schema contracts use AJV (`src/services/schema-validator.ts`).
- Every string has a length limit from `src/models/input-limits.ts`, chosen by what the field holds (id, key, name, title, line, url, email, description, text). Text a person reads uses `safeText(max)` (no control character other than tab and line breaks) or `requiredText(max)` (also not only white space); a whole document uses `documentText()`, which the request body limit bounds. `pnpm check:string-bounds` refuses a `z.string()` with no limit.
- A writing route that reads its body checks it with a schema. `pnpm check:write-validation` refuses a new one that does not, and the routes that did not on 2026-10-27 are listed in `aimeat/security/write-validation-baseline.json`, a list that only shrinks.
- A refusal answers 400 `VALIDATION_ERROR` with `details: [{ path, code, message, max? }]` (`src/models/validation-issues.ts`), the message in the caller's language. A route that calls `safeParse` itself answers with `validationFailure(...)` so a form can show each message under its field (`public/js/field-errors.js`).
- A NUL character or a lone UTF-16 surrogate anywhere in a body, the query or the path is refused before any route runs (`src/middleware/input-junk.ts`): PostgreSQL cannot store U+0000, and a lone surrogate is stored as U+FFFD.
- Express 5 types `req.params` values as `string | string[]`: cast with `as string` (`.claude/rules/backend.md`).
- Check query parameters with explicit type checks.
- Reject unexpected fields. Do not ignore extra input without a reason.

### SSRF Protection

All outbound HTTP to a URL that is not a compile-time constant goes through `safeFetch` (invariant 3). The rules it applies, from `src/utils/url-validator.ts`:

- Only `http:` and `https:` are allowed.
- Blocked always: `localhost` names other than the loopback case below, private and reserved addresses (RFC 1918, link-local including cloud metadata at `169.254.169.254`, CGNAT), checked on the literal host and on every DNS record it resolves to.
- Loopback (`localhost`, `::1`, `127.x`) is allowed only when `AIMEAT_ALLOW_PRIVATE_EGRESS=true`. `AIMEAT_DEV_MODE=true` is a back-compat alias.
- `safeFetch` follows redirects by hand and validates every hop. On a redirect to another origin it drops credential headers.

The security posture decides the egress setting when nobody sets it. All three are read in `src/config.ts` and are immutable rows of the Config tab, so a change takes effect after a restart:

| Env var | What it controls | Field |
|---|---|---|
| `AIMEAT_SECURITY_PROFILE` | Whether the node runs as `local` or `public`. When unset, the node derives it from `AIMEAT_BASE_URL` and `AIMEAT_NODE_TYPE` | `securityProfile` |
| `AIMEAT_ALLOW_PRIVATE_EGRESS` | Whether `safeFetch` may reach loopback addresses. When unset, the profile decides | `allowPrivateEgress` |
| `AIMEAT_AI_PROVIDER_ALLOWLIST` | Which provider hosts a person's stored AI key may be sent to (`src/services/ai/call-guards.ts`). Empty means any host | `aiProviderAllowlist` |

An explicit value always wins over the profile. What each knob is for, and what a public node should set: [security-development-dna.md §3](security-development-dna.md#3-security-posture-one-codebase-localhost-flexible--public-strict). The full config list: [b-config.md](../b-config.md).

### Path Traversal

- Never build a file path from user input without validation.
- The storage layer uses validated keys, not raw user paths.
- The node answers 403 to any request path with a dotfile segment (`.env`, `.git/config`) before the static handlers run (`src/server-bootstrap/static-files.ts`). The guard skips paths under `/v1/`, `/local/` and `/.well-known/`, and the exact path `/.md`, which the routes answer themselves.

### SQL Injection

- SQLite: `better-sqlite3` prepared statements.
- PostgreSQL: Kysely, which parameterizes all values.
- Never interpolate user input into a query string.

---

## HTTP Security Headers

Set in `src/server-bootstrap/static-files.ts` on every response, API and static:

| Header | Value |
|--------|-------|
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `SAMEORIGIN` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Strict-Transport-Security` | A `max-age` with `includeSubDomains`, only when `AIMEAT_BASE_URL` starts with `https://` |

### CSP Policy

The node's own pages get this policy, with a new nonce per request (`res.locals.cspNonce`):

```
default-src 'self'
script-src 'self' 'nonce-<per request>' <blob:, only for a WebKit older than 16.4>
style-src 'self' 'unsafe-inline'
connect-src 'self' wss: ws:
img-src 'self' data: blob:
font-src 'self'
frame-src 'self' blob: data: <the app host family, when the app origin is on> <the page host, when set> <the signage screen's origin, when the operator set one>
object-src 'none'
base-uri 'self'
```

A WebKit older than 16.4 has no import maps. The polyfill it gets runs modules from `blob:` addresses, so that browser's policy allows them (`src/utils/old-webkit.ts`); every other browser gets the policy without `blob:`.

Exceptions, each set in its own handler:

- `/app-silent.html` drops `X-Frame-Options` and sets `frame-ancestors` to the app, portfolio and company host families, so an app origin can frame it for sign-in. Its sign-out (`?mode=logout`) ends the node session only when the embedding app shows a live token of the same person (`src/services/app/sign-out-proof.ts`); opened on its own it asks the person to confirm.
- Published apps get their own CSP from the routes under `src/routes/apps/`.

**Pitfall:** the node's own pages load scripts only from the node. A library they need is vendored under `public/lib/` (with its licence, skill `aimeat-library-authoring`), never loaded from a CDN: until 2026-11-04 the policy also allowed cdnjs.cloudflare.com and cdn.jsdelivr.net, which no page used, and jsDelivr serves any npm or GitHub content, so one injected tag could have loaded a stranger's script past the nonce. Fonts are self-hosted under `/lib/fonts`, so the policy allows no font CDN.

---

## XSS Prevention

### Backend

- API responses are JSON.
- No HTML rendering in route handlers: `.claude/rules/backend.md`.

### Frontend

Preact + HTM escapes text and attribute values. Interpolate user data directly:

```javascript
html`<span title=${user.name}>${user.bio}</span>`   // escaped by Preact
```

Do not wrap such a value in `escHtml()`: Preact escapes it again, and `<=` shows as `&lt;=`. The same goes for `t()` translations.

Helpers in `public/js/utils.js`, for the cases Preact does not cover:

| Helper | Use |
|---|---|
| `escHtml(s)` | A string that becomes markup outside HTM, for example through `innerHTML` |
| `escAttr(s)` | A value placed inside an attribute in such a string |
| `sanitizeHtml(html)` | Rich text passed to `dangerouslySetInnerHTML`. Keeps `b i em strong code a br p ul ol li blockquote` and their text; removes every attribute except `href` on `a`, which must start with `http://`, `https://` or `/`; adds `rel="noopener noreferrer"` and `target="_blank"` to links |

---

## Rate Limiting

### Configuration

Middleware: `rateLimit()` in `src/middleware/rate-limit.ts`. The bucket key is the caller's `sub` when the request is authenticated, otherwise the client IP (IPv6 grouped by /64). The signed-in requests of one address also share a limit of ten times one caller's (`ADDRESS_LIMIT_MULTIPLIER`), and an MCP tool call counts in the same limit as its REST path. Each setting is the number of requests allowed per window, read in `src/config.ts` into `config.rateLimits`:

| Env var | What it limits | Window | Field |
|---|---|---|---|
| `AIMEAT_RL_GLOBAL` | Every request, and the fallback for the per-area limits below that are not set | one second | `rlGlobal` |
| `AIMEAT_RL_AUTH` | Token and sign-in routes | one second | `rlAuth` |
| `AIMEAT_RL_WORK` | Work and task routes | one second | `rlWork` |
| `AIMEAT_RL_MEMORY` | Memory routes | one second | `rlMemory` |
| `AIMEAT_RL_BOARDS` | Board routes | one second | `rlBoards` |
| `AIMEAT_RL_OWNERS` | Owner account routes | one second | `rlOwners` |
| `AIMEAT_RL_REGISTRATION_INVITES` | Registration invitations sent | one hour | `rlRegistrationInvites` |
| `AIMEAT_RL_OPENROUTER` | Calls to the OpenRouter proxy | one minute | `rlOpenrouter` |

The other per-area limits (GHII, flags, appeals, admin setup, federation, catalogue, auth challenge) are `rate_limits.*` rows in `src/services/config/internal/schema-rate-limits.ts`, each with its own environment variable.

Sign-in attempts and password lockout have their own settings: `AIMEAT_LOGIN_RATE_LIMIT_MAX` (`loginRateLimitMax`) and `AIMEAT_PASSWORD_LOCKOUT_ATTEMPTS` (`passwordLockoutAttempts`), both in `src/config.ts`. The lockout counts only with `AIMEAT_SIGN_IN_LOCKOUT=on` (`signInLockout`); it is off by default (Jouni, 2026-11-02).

### Role Multipliers

The limit is multiplied by a factor for the caller's role: operator, owner, any other authenticated caller, and no authentication each have their own. The factors are fixed in code (`roleMultipliers` in `src/config.ts`) and have no environment variable, so the source is the only place to read them.

---

## Encryption at rest

`src/services/encryption.ts`, AES-256-GCM:

- `encrypt(plaintext, key)` / `decrypt(data, key)`.
- `encryptBound(plaintext, key, context)` / `decryptBound(data, key, context)` bind the ciphertext to a context string (AES-GCM additional data), so the value opens only where that context is named.
- `getEncryptionKey(config)` reads `AIMEAT_ENCRYPTION_KEY` (`encryptionKey` in `src/config/types-account-security.ts`; the Config tab shows only that it is set), then falls back to `AIMEAT_TOTP_ENCRYPTION_KEY` (`totpSecretEncryptionKey`). The key is 64 hex characters (32 bytes); any other length gives `null`.

The rules for secrets (never returned, never logged, destination allowlisted) are invariant 7.

---

## Data Protection & GDPR

### Cascade Delete

`DELETE /v1/owners/:name` (`src/routes/owners.ts`) deletes the account and everything it owns. The account holder in person may call it (`requireAuth`, `requireLocalSession`, `requireOwnerPrincipal`), and so may an operator, whose action is written to the operator trail. The account holder confirms it in the same request: `password`, and `totp_code` or `backup_code` as well when two-step sign-in is on; an account with no password, or whose home is another server, needs a sign-in at most 10 minutes old in its place (`src/services/owner/erasure-confirmation.ts`). A proof the session made itself does not count, because a session arms two-step sign-in and sets a first password with nothing else asked: a code never replaces the password, and a first password (`noteFirstPassword`) counts only in a session signed in after it was set. A session alone is refused with 403 before anything is written, and wrong tries are limited. Refusals are 403 or 429, never 401, because the web client answers a 401 with a token refresh and one retry. `GET /v1/owners/:name/erasure` says beforehand what goes and what stays (`src/services/owner/erasure-preview.ts`).

### Consent Layer

`authorizeRead()` in `src/services/access-guard.ts` makes the read decision for memory and files: visibility, consent grants and group rules, plus an audit entry for each refused read and each consent grant or revoke (allowed reads are not audited, `src/services/consent-audit/audit.ts`). The owner can read what their own agents and apps stored; an agent reading its owner's private data goes through the same consent check as anyone else (`.claude/rules/security.md`).

### Data Export

`GET /v1/owners/:name/export` (`src/routes/owners/export.ts`), for the account holder in person.

---

## Extension Security

Extensions run in a QuickJS sandbox compiled to WASM (`quickjs-emscripten`, `src/services/extension/runtime.ts`), in a worker thread apart from the node's own (`sandbox-thread.ts`). The script has no file system and no Node.js APIs. The node goes on answering requests while a script runs, and it ends the thread when the script is past its time limit inside an engine call that cannot be interrupted. Each limit is read in `src/config.ts`:

| Env var | What it controls | Field |
|---|---|---|
| `AIMEAT_EXTENSIONS_ENABLED` | Whether the extensions people install run on this node, on any path. The ones the node ships run either way (`src/services/feature-switch/shipped.ts`) | `extensionsEnabled` |
| `AIMEAT_EXT_MAX_MEMORY_MB` | Memory one action may use. A manifest may ask for less, down to a floor fixed in code | `extensionMaxMemoryMb` |
| `AIMEAT_EXT_TIMEOUT_MS` | CPU time one action may use. A manifest may ask for less, down to a floor fixed in code | `extensionTimeoutMs` |
| `AIMEAT_EXT_MAX_API_CALLS` | `ctx` API calls one invocation may make | `extensionMaxApiCalls` |
| `AIMEAT_EXT_MAX_CODE_SIZE_KB` | The largest script an action may have | `extensionMaxCodeSizeKb` |
| `AIMEAT_EXT_ZIP_MAX_FILES` | Files one extension or cortex ZIP upload may hold, manifest included (default 1000) | `extensionZipMaxFiles` |
| `AIMEAT_EXT_MAX_DEBIT` | The most morsels one call may debit (`extensions.max_debit_per_call`) | `extensionMaxDebitPerCall` |
| `AIMEAT_EXT_MAX_INSTALLED` | Extensions people install on the node; -1 (default) grows with the accounts, 0 refuses every new install | `extensionMaxInstalled` |
| `AIMEAT_MAX_EXTENSIONS_PER_OWNER` | Extensions one owner may install | `maxExtensionsPerOwner` |
| `AIMEAT_CORTEX_MAX_INSTALLED` | Cortexes people install on the node; -1 (default) grows with the accounts, 0 refuses every new install | `cortexMaxInstalled` |
| `AIMEAT_MAX_CORTEX_PER_OWNER` | Cortexes one owner may install; -1 (default) is 100, or no limit beside a node-wide number the operator set; does not bind an operator's account | `maxCortexPerOwner` |
| `AIMEAT_CORTEX_PRIVATE_PARTS` | The parts of a private cortex are its own account's alone (default off; `src/services/cortex/parts.ts`) | `cortexPrivateParts` |
| `AIMEAT_EXT_INSTALL_ROLE` | Who may install: `owner` or the stricter `operator` (only the operator's account, its agents included) | `extInstallRole` |
| `AIMEAT_EXT_COMPONENT_NAMES` | What a new extension or cortex is stored as: `shared` (the default) takes the plain name while it is free, `own` keeps plain names for the operator and stores every other account's as `<owner>/<name>` | `extensionComponentNames` |

Network access goes through `ctx.fetch` only (`src/services/extension/internal/ctx.ts`). It refuses unless the manifest declares the `network` capability, reaches only the hosts the manifest lists when it lists any, and sends every request through `safeFetch`, so the SSRF rules above apply.

---

## Security Testing

`test/e2e-security.ts` holds the cross-cutting refusals: auth, injection, path traversal and rate limits. Run it alone on both backends, after `pnpm test:env:init` has written the `.env.test.*` files:

```bash
cd aimeat
pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-security
pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-security
```

A new security behaviour gets its test in this suite or in the suite of the feature it guards, with a cross-owner and a cross-scope "→403" case (invariant 9). On the finished work, `pnpm check:fast` once and then `pnpm ready` are the final checks (CLAUDE.md, "Git, sessions and coordination"); a change to identity, scope, concurrent writes or erasure gets one change-prover run between them (`.claude/rules/security.md`).

---

## Checklist for Security-Sensitive Changes

Use the per-change checklist in [security-development-dna.md §4](security-development-dna.md#4-per-change-security-checklist-paste-into-the-pr). Two items it does not name:

- [ ] A new resource origin for the node's own pages is in the CSP.
- [ ] User data in the frontend goes through Preact, `escHtml()`/`escAttr()` or `sanitizeHtml()` as the table above says.
