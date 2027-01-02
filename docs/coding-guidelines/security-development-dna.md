# Security Development DNA

**This is mandatory reading before changing any route, auth, storage, federation, extension, or AI path.**
It encodes *how AIMEAT stays secure while staying flexible*: the same node code runs a wide-open
single-user localhost node **and** a hardened multi-tenant public node. Security must be **posture-driven
config**, never a fork of the code.

> Principle: **flexible by configuration, secure by default on the public internet, functionality never
> reduced.** Anything whose safe value differs between localhost and public goes in `.env.example` with a
> safe *public* default and a documented *local* override, not hardcoded, not removed.

---

## 1. How AIMEAT actually works (the trust model you are defending)

Every request runs as exactly one **principal**. Get the principal + its trust tier right and most bugs disappear.

| Principal | Identity | Trust | Owns / can touch |
|---|---|---|---|
| **Operator** | owner with `operator` role | Highest (runs the node) | Admin surface, mint, config, peers |
| **Owner (GHII)** | `owner@node` | Full over **their own** data | All their memory/files/wallet/agents/apps |
| **Agent (GAII)** | `agent#owner@node` | Scoped, owner's tool | Only what the owner's scopes allow, in the owner's namespace |
| **Ecosystem app (GEAI)** | `eco:app#owner@node` | Scoped external principal | Its `eco:` namespace + owner-granted data areas |
| **App grant** | role `app`, `sub`=owner GHII | Scoped, third-party code in the owner's browser | Exactly the scopes the owner approved, **writing into the owner's namespace** |
| **Federated peer** | another node | Zero-trust until **Ed25519-verified** + tiered | Signed replication/settlement/messages per tier |
| **Anonymous** | shared injected identity (opt-in mode) | Lowest | Only `anonymous.*`; never private data |

**The boundaries that must never leak:**

1. **Cross-owner is a hard boundary.** Owner B can never read/write owner A's data. Enforced three ways and all three must stay intact: (a) **namespace:** `getMemory(gaii, key)` is a composite-key lookup scoped to the caller's resolved identity; (b) **visibility/consent:** a `private` record with no consent grant is denied to non-owners (`services/access-guard.ts`); (c) **encryption at rest:** secrets are AES-256-GCM (`services/encryption.ts`), so even a raw DB read yields ciphertext.
2. **Owner ↔ their own agents/apps is a *scope* boundary, not a hard boundary.** An app/agent token resolves to the owner's GHII (`resolveIdentity` returns `sub` for non-owner sessions), so its writes are stored **in the owner's namespace**. That is by design, but it means **anything the server later reads and trusts from that namespace is attacker-influenceable by a granted app/agent** unless it is protected. See Invariant 2.
3. **Node ↔ peer is signature-gated.** `/v1/federation/*` has no scope middleware, because a scope word means nothing for a peer node. An inbound peer endpoint declares the peer check on its chain as `acceptCredential('federation-peer', …)` (`src/auth/credential-strategies-node.ts`), which verifies the signature before the handler runs. `pnpm check:federation-signatures` refuses a write endpoint that has no peer signature check (that strategy, or a verifier its handler calls) and no owner gate, unless the script's `ALLOWED` list names the endpoint with its reason. The strategy is the rule for a new endpoint; the script does not tell the strategy and a verifier in the handler apart. See Invariant 5.
4. **Extension sandbox / app origin are isolation boundaries.** Extensions run in QuickJS with their own `ext:` namespace, CPU/memory caps, and owner-scoped secrets; published apps run on an isolated `*.apps.<host>` origin and get a scoped grant token, never the session.

---

## 2. The twenty invariants (the DNA: every change must preserve these)

### 1. Authorize against the *resolved* identity, never a client-supplied id
Ask the caller object. On a route, `callerOf(req, config.nodeId, storage)` (`src/middleware/caller.ts`)
builds one `CallerContext` (`src/services/caller-context.ts`) per request, and builds it again when the
sign-in was asked again after the body arrived; an MCP tool group gets the
same object from the session's `caller()`. Its `principal` is what `resolveIdentity(req.auth!, config.nodeId)`
returns: the identity a record is stored and read under. It also has `owner`/`ownerGhii`, `kind`,
`inPerson`, `visitor`, `scopes`, `has(word)` (the answer `requireScope` gives) and `operator()`.
Authorize against **that** principal: never raw `req.auth.sub`, never a `req.params`/`req.body`/`req.query`
`id`/`owner`/`gaii`. Load the object, then check ownership/membership **before** the read/mutate.
Do not build a caller by hand, write a literal role or test a role or wildcard inline:
`pnpm check:single-entry` counts those per file, and the count only goes down.
*Check:* "If I change the id in the request to someone else's, do I get 403?" Write that test.

### 2. Server-trusted config/secrets must not live in a principal-writable namespace
If the server **reads a value and acts on it** (a URL it will fetch, a credential, an autonomy policy, a
budget counter, a public-listing flag), that key must be **unreachable by a scoped app/agent**. Two
accepted patterns: (a) store it under a **synthetic system identity** the way network policy / site
templates do (`__network_policy__`, `SITE_OWNER_GAII`) so no owner-scoped principal can address it; or
(b) enforce a **reserved-key denylist** on `POST/PUT /v1/memory` for non-owner-session principals
(`openrouter.*`, `ai-usage.*`, `profile.*`, …).
A record that one service keeps **for an account** uses the per-account form of (a): the account's service
namespace `svc:<owner>@<node>`, read and written only through `serviceRecords<T>(storage, prefix)`
(`services/service-records.ts`). No memory route reads or writes it, the account's data export includes it
and the account erasure removes it. `SERVICE_OWNED_KEY_PREFIXES` (the owner-namespace keys no memory route
writes) may only shrink; `pnpm check:trusted-keys` refuses a new entry (codebase analysis 2026-11-03, B6).
*Why:* an app the owner granted `memory:write` can otherwise poison the owner's own config (e.g. redirect
where the AI key is sent). **Never mix user-data and security-load-bearing config in the same free-write namespace.**

### 3. All outbound HTTP goes through `safeFetch` (redirect-revalidating)
Any `fetch` whose URL is not a compile-time constant MUST use `safeFetch` (`utils/url-validator.ts`),
which re-validates **every redirect hop**: not just `validateOutboundUrl` on the first hop, and never a
raw `fetch(url)` with default `redirect:'follow'`. A validated host can 3xx-bounce to an internal target.
The strictness of *what counts as internal* is posture-driven (Invariant "posture"): localhost egress is
allowed on a local node (so it can reach a local Ollama/LM Studio), blocked on a public node.
*Especially:* never fetch a URL taken verbatim from a peer/agent/user response without validation.

### 4. Every state-changing route has an explicit scope/role gate
A mutation with only `requireAuth()` is a privilege-escalation hole for `app`/`agent` tokens (they hold a
session but a *narrow* scope). Add `requireScope('domain:write')` / `requireRole(...)` to **every**
POST/PUT/PATCH/DELETE and every sensitive GET. New scoped surface (schedules, workflows, capabilities,
tasks) must gate per kind (`ai:use`, `task:write`, …). *Check:* grep the router for `requireScope`; count
must equal the number of mutating handlers.

### 5. Federation is zero-trust: signatures are mandatory, never conditional
Every inbound `/v1/federation/*` endpoint that mutates or discloses MUST verify an **Ed25519 signature**
from an **already-approved** peer, using the peer's **previously-established** key. Rules:
- Declare the check as middleware: `acceptCredential('federation-peer', { … })` on the route, with the endpoint's capability, the text it signs and its refusal sentences as options, and read the verified peer and the signed text in the handler with `credentialOf(req, 'federation-peer')`. The strategy finds the peer (active, entitled to the endpoint, key on file), refuses a missing signature and verifies it, with no option that skips the check. Do not verify the signature inside a new handler. What an endpoint checks after the signature (audience, send time, single use) stays in the handler. `pnpm check:federation-signatures` refuses a write endpoint with no signature check of either kind and no owner gate (endpoints in its `ALLOWED` list excepted); it passes an endpoint that verifies inside its handler, so this rule is yours to keep and no gate enforces it.
- Never `if (signature && peer.publicKey) verify(...)`: an attacker just omits the signature. Verify **unconditionally**; reject when absent.
- Never overwrite an active peer's key without a signature from the **current** key.
- Never derive trust (`isGenesis`, tier, admission) from a **body-supplied** `node_url`/`node_id`. Those are claims, not proof.
- `requesting_node` naming an active peer is a *claim*, not authentication.

### 6. `optionalAuth` injects an identity: never gate on `if (!req.auth)`
`optionalAuth()` runs globally and, in anonymous mode, injects a shared anonymous identity, so `req.auth`
is truthy even when unauthenticated. To require real auth use `requireAuth()`; to detect anonymity check
`req.auth.anonymous === true`. `members`-visibility reads must confirm `req.auth && req.auth.anonymous !== true`.

### 7. Secrets: encrypt at rest, never return/log, allowlist the destination
Store secrets only via `encryption.ts` (AES-256-GCM). Never return a decrypted secret in a response or a
log line. The **destination** a secret is transmitted to must be an allowlisted host (ties to Invariants 2 & 3).
`AIMEAT_ENCRYPTION_KEY` must be set on any node holding secrets (keys, TOTP). A node on the `public` profile without it (and without `AIMEAT_ENCRYPTION_KEY_1`) warns at start (`securityPostureWarnings()` in `src/config/posture.ts`) and still starts; see section 3.

### 8. Least privilege by default; consent text must convey real capability
App/agent default scopes stay minimal; powerful scopes (`ai:use`, `task:write`, `memory:purge`,
`agent:delete`) are explicit and separately consented. **Moving a record to the deleted-memory bin may
be a default; a permanent purge and deleting an organism are explicit and separately consented.** So
`memory:delete` is in the default agent scopes: every delete it opens puts the record in the bin, where
the owner restores it for `AIMEAT_MEMORY_DELETE_GRACE_DAYS` (seven by default). A removal that cannot
come back asks `memory:purge`: wiping a workspace, removing workspace rows, deleting an organism (beside
`organism:write`, which alone also renames, archives and leaves) and removing a Design Book part. An
endpoint that `memory:delete` opens and that removes for good is a breach of this invariant, whatever its
label says (Jouni, 2026-10-16). The bin has a bound, one more memory quota, and only a writer who may
purge pushes the oldest out of it (`services/quota/room.ts` `mayEndBinned`). Two hard deletes stay outside it on purpose: a record's own time to
live, which the writer chose, and erasing an account or an agent, which removes the identity with its
records. When a scope's real blast radius exceeds its label ("write your data" also lets an app
redirect your AI key), fix the boundary (Invariant 2); don't rely on the label.

### 9. Prove multi-tenant isolation with a test, every time
Every feature touching identity ships with two E2E checks: **cross-owner** ("B touches A's
object → 403") and **cross-scope** ("token with only scope X attempts scope Y → 403"). A feature isn't
done until both pass on PostgreSQL+Kysely **and** SQLite.

### 10. Security-relevant differences are posture config, not code forks
If a safe value differs local vs public, add it to `.env.example` with a safe **public** default and a
documented local override. Never hardcode a permissive value, never delete functionality to be safe. See §3.

---

### 11. The owner name is not a principal
`req.auth!.owner` holds the HUMAN's account name on every principal that belongs to them: an
app-grant token (`roles:['app']`), an ecosystem app, an agent JWT and an agent PAT alike. So a check
written as `req.auth!.owner !== name` is a CROSS-OWNER check and nothing more. It refuses a different
person and admits everything acting in this person's name, which is not what its author meant and not
what its name says.

The August 2026 audit produced this finding eleven times, and the report's own status pass then
recorded one of them as fixed because an operator clause had been added: `owner !== name &&
!roles.includes('operator')` WIDENS the set of callers it admits, and reading it as a narrowing cost a second pass.

#### 11a. Two code shapes, one invariant, and a scanner for each half

The owner name reaches a handler in two shapes, and every scanner we own reads exactly one of them.

**REFUSING on the name** is a comparison: `if (row.owner !== req.auth!.owner) return 403`.
`check:owner-principal` reads these. **SCOPING a query by the name** is not a comparison at all:
`listActiveSessions(req.auth!.owner)`, and act on whatever comes back. There is nothing for a
comparison-reader to read, so an endpoint of the second shape is invisible to that gate however completely
it acts on the human's own things.

The reverse blind spot is real too, and it belongs beside this one.
`check:identity-resolution` counts a unit as resolved when it computes a principal test, so a handler
that writes `roles.includes('owner') && !roles.includes('agent')` three lines above a raw
`req.auth!.sub` read is scored resolved. That exclusion is deliberate (without it the gate flags
the twenty-eight handlers that resolve by hand), and it means **the two gates cover different halves
of one invariant and neither alone is coverage.**

`GET /v1/memory` (crud.ts) is the case that shows both halves in ONE handler, which is why it is the
example worth remembering: `agentParam !== gaii` is a comparison (the refusal shape with the wrong
operand, and `?agent=alice` compares EQUAL to the bare name, so the ownership check is skipped), and
`listMemoryMeta(gaii, …)` is then a query scoped by the unresolved identity, listing under a
coordinate owner data does not occupy. One shape makes it exploitable, the other makes it wrong. A
scanner reading refusals sees a comparison and is satisfied; one reading scoping sees a query and
cannot tell resolved from unresolved. Each gate's blind spot is the other's subject.

Four scoping-shape endpoints were found by hand on 2026-09-04, all now behind `requireOwnerPrincipal()`:

- `GET`/`DELETE /v1/auth/sessions` and `DELETE /v1/auth/sessions/:id` pass `req.auth!.owner` to
  `listActiveSessions` and revoke what comes back: the human's device list, and signing them out of
  every device they own, their current one included, for any principal that has their account name.
- `GET /v1/ghii/cors` names the web origins that already hold credentialed access to the account.
  Audit H-7 guarded the PUT and left the read, which is the reconnaissance for the same attack.

#### 11b. A two-legged flow is only as guarded as its FIRST leg

`GET /v1/ghii/verify/eudiw/request` and `GET /v1/ghii/verify/ftn/authorize` are not another line in
that list. The endpoints above return data that already belongs to the account. **These MINT A
CREDENTIAL.**

Each writes a verification nonce stamped with `req.auth!.owner` and returns a state. The callback
that consumes that state cannot be authenticated by construction (it is a wallet or a bank-ID
redirect, arriving from the issuer and not from the person), so it writes `verificationLevel: 3`,
`ftnVerified` and the presented eIDAS attributes onto the GHII **the nonce names**.

August guarded the two POSTs and left these two GETs open. So any principal acting in the person's
name could open a verification bound to that human, and whoever then completed the bank-ID login
(the agent's operator, a different person entirely) had their own given name, family name, birthdate
and national identifier hash written onto somebody else's account as PROVED. The failure is not an
agent reading something it should not. It is a person's identity recorded as verified on an account
that is not theirs, by the one flow on this node whose entire purpose is to be trusted afterwards.

**Guarding half a flow is worse than not guarding it, because the guarded leg makes the flow look done.** Both
POSTs had `requireOwnerPrincipal()` and a reader checking "is the verification path guarded"
found a guard. The gate has to sit where the STATE IS MINTED, because after that there is nowhere to
put it: the callback has no principal to test.

*Check:* when a flow has an unauthenticated leg by design, guard the leg that BINDS it to a person.
Ask what the unauthenticated end writes and whose record it names; if the answer comes from something
minted earlier, that mint is where the check goes.

*Check:* every authorization names WHICH KIND of principal may do this, never only whose data it is.
A change to the account itself, its password, its recovery address, its second factor, its deletion or
its export, goes behind `requireOwnerPrincipal()`: role `owner` present, `agent`, `ecosystem` and
`app` absent. `requireRole('owner')` alone is not that test, because a role can be inherited (see 12).

*Gate:* `pnpm check:owner-principal`, since 2026-09-04. It reads every refusal decided by comparing
`auth.owner` and requires each endpoint to be behind a principal guard, to compute the test itself, or to
be listed in `aimeat/security/owner-principal-exemptions.json` with the sentence that makes a name the
right question there. When it was added it counted 45 refusals: 15 endpoints already naming the principal and
30 listed and triaged (`pnpm check:owner-principal:report` gives today's numbers). It found
`GET /v1/ghii/:ghii/credential` minting a SIGNED verifiable identity credential for any principal
with the account name. The same file's two write endpoints had been gated in August, and the read
that returns the identity had not. Three of those 30 were marked an open question rather than cleared:
`requireRole('owner')` keeps machine principals out but an owner-level PAT satisfies it, and the endpoint
grants something (an agent's scopes, an agent's key, an ecosystem app's access). What counts as a
principal guard is one list, `AUTHORIZATION_GATES` in `aimeat/scripts/inventory/principals.ts`. This
script and `check:route-scopes` used to have one each, and they disagreed about four names.

#### 11c. A session from ANOTHER node is a visitor, and its name is never cut back to a local one

Everything above reads the name as "this human, or something acting for them". There is one principal
where that is false, and it is the worst case of the invariant: a session signed in from ANOTHER node.
Its person has an account on another node, and the local part of their name can equal a LOCAL account's name, which
belongs to a different person.

Measured on 2026-09-13 (`test/e2e-federated-namesake.ts`): a visitor signed in as `alice@their-node`
read local `alice`'s PRIVATE memory, wrote into her namespace, and `GET /v1/ghii/me` answered with her
profile, its account-security half included. A peer's operator can create any account name on their
own node, so this was impersonation of any local account BY NAME, from any peer whose federated
sign-in an operator had switched on. Until 2026-09-24 the login minted such a session with
`roles:['owner']` and the bare local part as `owner`, so every endpoint that asked the role or looked the
account up by the name answered for the local namesake.

**What the session is now.** `verifyJWT()` reads every federated token, old ones included, as a
visitor: role `federated` and no other, and its HOME GHII (`alice@their-node`) as both `sub` and
`owner`. `resolveIdentity` returns that GHII, which is what Core 2027-02 FED-17 and FED-18 require of a
visitor: never the local namesake, no owner bypass, and reads through the same read decision. No gate that asks for the account holder admits it:
`requireRole('owner')`, `isOwnerPrincipal()`, `requireOwnerSession()` and `requireLocalSession()`
refuse it, and `requireScope` gives it no owner bypass, only the scopes this node grants its peer. An
endpoint that looks the account up by `req.auth!.owner` finds nobody, because no local account has a name
with a node in it. The one question is `isForeignPrincipal(auth)`; never `auth.federated` inline.

**The cut is the other half.** Code that CUTS an identity to an account name at the '@'
(`x.split('@')[0]`, `parseGaiiLoose(x).owner`, `parseGAII(x)?.owner ?? x.split('@')[0]`) makes
`alice@their-node` into `alice` again, whether the identity is the caller or one a visitor stored.
Fixing the session does not reach it, and the September 2026 audit's check of the fixes found such
cuts in services the session fix never touched. Two helpers in `src/utils/gaii.ts` are
now the only cuts. `localAccountName()` is for a lookup: it cuts an identity of THIS node as before
and returns another node's identity whole, so the lookup finds nobody. It cuts at the LAST '@',
because routes compose the caller as `${req.auth!.owner}@${config.nodeId}`, and for a visitor that is
`alice@their-node@this-node`. `localAccountOf()` is for a decision: the same cut, and null for an
identity of another node. `isSameOwner` compares the node as well as the name.

*Check:* when code turns an identity into an account name, it calls `localAccountName` (to look a name
up) or `localAccountOf` (to decide whether the caller has an account here). When an endpoint asks "is this
the account holder", it asks a principal guard or `isForeignPrincipal`, never the role or the name
inline. A capability that is this node's own automation, such as saving or starting a workflow, takes
`requireLocalSession()`.

*Gate:* `pnpm check:identity-shortening`, since 2026-09-26. It parses every file under `src/` and
refuses a new cut outside `utils/gaii.ts`. Its `ALLOWED` map names the few cuts that are right as they
are, each with the sentence that says why: an email's local part, the name a person types for a new
account, a value that keeps its node.

### 12. A role is granted, never inherited at mint time
`POST /v1/auth/token` read the owner record and copied the owner's `owner` and `operator` roles onto
the AGENT's JWT, so every agent of an operator was an operator. The consequence was not the role test
but the laundering: that token passed `requireRole('owner')` at the PAT mint, `isOperator` was true so
`grant_operator` was permitted, and the resulting PAT resolved to `['owner','operator']` with
`scopes: []` and no `agent` role, at which point `requireScope` bypasses entirely. Two calls turned a
scope-limited agent into an unscoped operator credential.

*Check:* a mint issues the roles the PRINCIPAL was granted. Privilege comes from an approval somebody
made on purpose, never from who your owner happens to be. When you add a mint, diff its role list
against the other mints; there were four and one of them disagreed for months.

### 13. A gate reads the normalized value, never the raw request
`POST /v1/capabilities` checked the webhook allowlist against `body.source.type === 'manual'`, and the
record builder defaulted a MISSING type to `'manual'`. So omitting `source` entirely skipped both
`WEBHOOKS_DISABLED` and the domain allowlist, and the record was then built as exactly the manual
capability the gate would have refused. The gate and the record disagreed about what the request was.
The builder now normalises the source first and gates on the normalised value
(`services/capabilities/record.ts`).

The same shape reached the isolation boundary: `middleware/subdomain.ts` set `req.appOrigin` from the
`X-App-Origin` REQUEST header, so one header made the node believe a request had arrived on the
isolated app origin and serve app HTML on the session origin instead.

*Check:* normalize first, then gate on the normalized value. If a header or a field decides
authorization, the code must be able to verify it independently of the sender, or it is not a gate.

### 14. Refuse before you write
Three separate defects in one audit, one shape. `installCortex` read who held a cortex name, wrote the
lib BYTES, and inserted last, so an install aimed at a bundled pack during boot seeding replaced the
JavaScript this node serves to every browser and only then collided. `enforcePaywall` stood down on a
`settled` internal pass without comparing the pass's product coordinate to the action it was about to
run. `POST /.../tasks/:id/complete` sent its response before awaiting the completion fan-out, so on
Postgres the caller's next read raced the counters it had just been told about.

*Check:* nothing an attacker controls is written, served or answered before the check that would
refuse it. When a handler both writes and validates, read the ORDER, not just the presence.

### 15. A permission word is enforced on every endpoint or it does not exist
`organism:write` deleted `aimeat_organism_create` from an agent's MCP surface, because a `TOOL_SCOPES`
entry removes the tool rather than refusing the call. The same agent got `201 Created` from
`POST /v1/organisms`, because `requireRoleOrScope('agent', 'organism:write')` admitted any principal
holding the `agent` role BEFORE it looked at scopes. The word was real on the surface an owner reads and
decorative on the endpoint that writes. The route now asks `requireScope('organism:write')`
(`routes/organisms/crud.ts`).

*Check:* when you add a scope word, name every endpoint that reaches the capability and gate all of them.
A word enforced on one endpoint teaches an owner that they have controlled something they have not.

#### 15b. Closing a bypass, or inventing a requirement: the twin decides

Satisfying 15 means adding a gate to an endpoint that has none, and that is where it can go wrong in the
other direction. If a route is one an agent drives as its ordinary work, demanding a word nobody knew
to ask for turns the capability off for every agent already doing the job. So the question before
adding a gate is not "does this endpoint look unguarded" but **"does an MCP tool doing the SAME KIND OF
THING already demand this word?"**

Per operation, not per word, and that is the whole of the refinement. A word can be write-only in the
tool table and still look twin-backed to anyone who checks only the word. `cortex:write` is demanded
by install, activate, deactivate and delete, and by no read. So gating the four `GET /v1/cortex/…`
routes behind it invents a requirement, and `ext:write` is the same story: invoke, install, activate,
deactivate, delete, and no read, so an agent granted `ext:invoke` would stop being able to list the
instances it invokes. Both were about to be gated by a bulk pass on 2026-09-04 that was quoting this
rule while doing it, and the reverts came from grepping the diff for read endpoints given a write word.

- **A twin demands it** → gating the REST route closes a BYPASS. It cannot turn anything off, because
  every agent doing that job through the tool already holds the word: the owner ticked that box the
  day they connected it. `POST /v1/exchange/work/:id/deliver` demanded nothing while
  `aimeat_exchange_work_deliver` had demanded `exchange:write` all along, and the triage measured what
  the gap bought: an app grant with one unrelated scope could mark work delivered and charge a THIRD
  PARTY. Gate it, and say in the diff which tool the word came from.
- **No twin demands it** → the word is a PROPOSAL, not a finding. `organism:read` is asked for by one
  REST route and zero tools, so gating the eleven workspace reads behind it would create a
  requirement no owner has ever granted and present it as a fix. Read who actually calls the route
  first, and expect the answer sometimes to be that the word should not exist.

Measured on 2026-09-04 against the 156 route-scope entries marked DEBT: **102 are twin-backed and 54
are not.** Two thirds of that backlog is mechanical and the rest is a judgement per route, which is
worth knowing before anyone promises a date for it.

**A bulk pass is the draft, never the result.** Applying the triage's proposed word across a batch is
the right way to move a hundred routes, and it is wrong often enough that the review step is part of
the method rather than diligence on top of it: grep the resulting diff for READ endpoints given a
write-flavoured word and re-test each one per operation. On 2026-09-04 that step caught six of
ninety-one, and each of the six had TWO independent reasons to be left alone: no read tool demanded
the word, and the two extension reads already had an owner check in the handler (15c). The
mechanical pass saw neither.

*Check:* `TOOL_SCOPES` in `src/tool-catalog/scopes.ts` is the register (built from each tool's `scope` on
its catalog definition since 2026-10-05), and the tool NAMES in it are what you read: `aimeat_x_list` and `aimeat_x_read` demanding a word is what makes that word safe on
a GET. `pnpm check:scope-parity` fails when a word lives on one side only, in either direction, which
is the same question asked before either side exists.

#### 15c. An endpoint already gated on the word it needs does not get a weaker one in front

15b says when a word may be added. This says when it may not. A route whose handler already refuses
without the strongest word for what it does is gated; adding a second, weaker word in front of it
satisfies a middleware scanner and changes nothing about who gets in, except that it can now refuse
somebody the first word would have let through.

Both payment-completion endpoints on this node are in that state, and they are why this is a rule rather
than a judgement made twice. `POST /v1/commerce/checkout-sessions/:id/complete` and its UCP twin both
refuse without `contract:spend`, bounded by the owner's per-app spend ceiling; the triage entry for
the first says in as many words "This is the H-3 fix and it holds on this door". `commerce:buy` in
front of either would be a scanner-shaped change to a money path, and the caller is not obviously the
buyer: a PSP callback holds no buyer scopes at all. Both were left, and both exemptions now say why,
so the next reader does not "finish the job".

**An endpoint can be gated by DEGRADING instead of by refusing, and a middleware destroys that.** This is
the third form, and it is the one that reads as ungated from every angle a scanner has.
`GET /v1/librarian/search` reads `memory:read` and uses it to NARROW: without the word the search
stays inside the caller's own records, and `e2e-librarian` asserts exactly that: status 200, and a
sibling agent's private record absent from the hits. A `requireScope` in front turns "serves you your
own things" into "refuses you", which is a worse answer to the same question. Degrading works only
when "the caller's own records" are small: an app grant's own identity is its owner's GHII, so the
same narrowing gave a narrowly granted app the owner's whole personal memory, and the route refuses
an app without the word instead (QA audit 2026-10-16, F05b-01). Before choosing to degrade, ask what
"own" resolves to for every kind of caller.

**And an endpoint whose permission depends on the answer is decided after the answer, not before it.** The
extension-invoke routes hold their decision until the paywall knows whether the call costs anything.
This codebase had already learned it once, and `e2e-money-audit` contains the sentence: the permission
"used to be demanded before the node knew whether the call cost anything, so an app holding only
`memory:read` was refused with `SCOPE_DENIED` on a capability that charges nobody — which locked
published apps out of their own free extensions." Both invoke endpoints were re-gated on 2026-09-04 by a
scanner-driven pass and both reintroduced that regression one word over. Any gate on such an endpoint
belongs INSIDE the paywall, after the price is known, never in front of it.

*Check:* before gating, read what the handler already refuses. If the answer is "the word that
matters for this operation", the endpoint is done and the exemption needs a sentence, not a middleware.
Then read what it does with the word when the word is absent: if it answers a narrower question
rather than refusing, or if it defers until it knows the price, the middleware is the wrong shape and
the exemption says which of the three it is.

#### 15d. A ratchet is recomputed, not maintained: that is the whole of it

"The count may only go down" is the property people remember. "The count is recomputed from source on
every run" is the one doing the work, and the difference shows only in the failure nobody reports:
an exemption cleared AHEAD of the code. The file says the debt is gone, the count went down, the
commit message is true about intent, and the endpoint is still ungated. Every direction a person would look
reads as progress.

Measured 2026-09-04, on this exact mistake: clearing the entry for `GET /v1/schedules/:id` while
gating only the four routes the triage had listed. `check:route-scopes` failed on the next run with
one NEW ungated handler naming that line, because it counts the source and compares, rather than
trusting the file. A checklist would have accepted it and the number would have been right.

*Check:* a new gate script recomputes its finding every run and uses the seed file only to decide
whether a finding is NEW. A gate that reads its own bookkeeping as the truth is a list, not a gate.

### 16. Deprecated is not removed
Before removal on 2026-08-23, the RFC marked One-Time Keys / Tier 0.5 deprecated
and described `keyedBrowseEnabled`. Three write paths were behind no flag, and
the flag defaulted to ON, so they were live on every node: two wrote work status with no task bridge and no event, and the
third created a board post with no access check, no price, no hook and no provenance.

*Check:* deprecating something names the flag, the default and the version it is removed in. A
deprecation note with none of those is a comment, and the code keeps running.

### 17. What was approved or requested is what runs, bound to principal, target and arguments

A request or approval authorizes one action: the normalized operation, on the named resource, with
the arguments the approver saw, for the principal who asked. A second surface that runs the same
action must not let anything between the approval and the sink change who runs it, what it runs on,
or with which arguments. The October 2026 audit produced this shape five times across the schedule,
workflow, capability and app-tool paths: a scheduled or app-tool call that fires with an identity or
a scope its maker never held (a fabricated `mcp:use`, a maker that is gone, an eco app managing
another principal's schedule), a capability whose publisher chooses the tool and the arguments that
run on the *caller's* own attached server under the *caller's* credential, and a "run as me" that
starts a definition the owner was not shown.

*Check:* at the last trusted step before the side effect, re-resolve the principal (its current
existence and scopes, through `scheduleActor`/`withCurrentScopes`, never a value frozen at create
time or fabricated), and compare the normalized tool name, the complete argument object and the
target against what was approved or requested. A "confirm" token whose mint and verify both run as
the same agent is not a human review step; bind it to the approver.

### 18. Content one principal writes is not another principal's instruction or authority

Memory records, workspace documents and rows, skills, package components, retrieved hits, tool
descriptions, model output, DMs, mail, board posts and intake text are untrusted input, whatever
their provenance. When such content later enters another principal's agent as an instruction, or is
served to another member as workspace content, the write that put it there passes the SAME authority
check as the endpoint that normally writes that kind of content: the workspace contributor role for
workspace content, the organism namespace rule for an `organism.*` key, the publish gate for a
public record, `packages:install-code` for anything the owner's AI will load as a guide. The October
2026 audit found six paths where a secondary write path (a package memory component, a workspace import, a
read-only viewer, a plain member in person, the skill registry) wrote content that another
principal's agent then loaded, each skipping the write rule its twin endpoint enforces. A guardrail
prompt ("data, not instructions") is calibration, never the control.

*Check:* for every write of durable content that another principal reads or acts on, name the write
endpoint that owns that key prefix or namespace and route the secondary write path through the same gate. A reader
that collapses per-owner copies to the freshest must not trust a copy a non-member or a viewer wrote.

### 19. A revocation reaches every derived copy, token, grant and listing

Deleting an agent, revoking a consent, removing an organism member, erasing an account, narrowing a
board, ending a share: each is a lifecycle contract, and it is only as strong as the derived state it
reaches. A removal that clears the primary record and leaves a usable copy has not revoked anything.
The October 2026 audit found this seven times: a deleted agent's MCP token still writing until it
expired, consent and organism grants surviving a delete and passing to the next agent of the same
name, an erased account's bare-name memberships inherited by whoever registers the name next, a
board subscription still delivering after the member was removed, a withdrawn directory listing still
served, replicated public memory that no peer ever expires or retracts.

*Check:* for every revocation, list the derived state it must reach (open sessions and tokens that
have no session id, grants that name the principal as GRANTEE not owner, memberships and listing
arrays keyed by bare name, subscriptions, caches, issued share references, peer replicas) and reach
each one, or re-check authority at use time. A GAII is rebuilt from a name, so a grant left behind
rebinds to the next holder of that name.

### 20. A fix makes a use safe; it never removes the use

Every use that worked before a security fix keeps working after it: unchanged, through a one-press
consent the owner gives where they already are, or through a once-only step that keeps state that
existed at the update. A behaviour changes only where a confirmed hole requires it. Removing a
designed capability is a design decision for the developer, never a fix (Jouni, 2026-10-21).

The October 2026 audit's second wave fixed 21 confirmed holes and removed more than a dozen designed
uses in the same change, with every suite green: "bring your own key" through a shared extension,
the first use of a key by the owner's own apps and chat AI, the owner's agents reading the owner's
packages, published apps that needed a new word, the App Catalog popups in anonymous mode, old
app-made schedules, visitors during a network outage. Each fix proved the attack was refused; none
proved the path's users still worked (`docs/pitfalls.md` §126).

What AIMEAT is for, which a fix keeps: people own their data and their secrets; extensions are a
service other accounts call, made safe by transparency (readable source, declared secrets and
addresses, a one-press approval that shows what goes where and why); the owner's agents and apps act
for the owner and never read less than another account's agent; a published app's permissions
change only when its author republishes it; anonymous mode and visitors without registration are
supported; what exists at the update keeps working; the docs and prompts are the instructions people
followed; a refusal the owner cannot answer is a break.

*Check:* for each new refusal, a test that the legitimate use still works (green before and after the
fix) beside the fail-first test of the attack. Before a security round goes to main: a
capability-loss review and a behaviour-change list the developer approves
(`.claude/skills/security-audit/AIMEAT-PURPOSE.md`).

## 3. Security posture: one codebase, localhost-flexible → public-strict

AIMEAT must run wide-open on localhost (dev, personal node, cabin, IoT) **and** locked-down on the public
internet, from the **same code**. Model this as a **posture** derived from the deployment, with every knob
individually overridable so unusual use cases stay possible.

**Derivation:** `AIMEAT_SECURITY_PROFILE = local | public`, resolved in `src/config.ts`. When it is
unset, the profile is `local` when the host of `AIMEAT_BASE_URL` is private (`localhost`, `127.0.0.1`, an
RFC1918 address; `isPrivateHost` in `src/config/private-host.ts`) **or** `AIMEAT_NODE_TYPE=personal`, and
`public` otherwise. Whether a host is this machine, private or public is one question, `hostScope` in
`src/utils/blocked-ip.ts`: a name is never read as an address, and only `localhost` and names under it are
this machine. The profile sets the default of two knobs: `AIMEAT_ALLOW_PRIVATE_EGRESS` (`true` on
`local`, `false` on `public`) and `AIMEAT_APP_ORIGIN_ENABLED` (`true` on `public`). On a `public` node it
also refuses `AIMEAT_AI_LABEL_PUBLIC=off` and arms the startup self-check below. An explicit `AIMEAT_*`
var always wins. Every other knob in the table has one code default whatever the profile; for those, the
two columns say what a local and a public node should run.

| Knob (env) | `local` value | `public` value | Controls |
|---|---|---|---|
| `AIMEAT_ALLOW_PRIVATE_EGRESS` | `true` (profile default) | `false` (profile default) | Whether server-side fetches (AI provider `baseUrl`, webhooks, extension `ctx.fetch`) may target loopback (`localhost`, `::1`, `127.x`). Local: reach a local Ollama/LM Studio. RFC1918, link-local, CGNAT and cloud metadata stay blocked on both (`src/utils/url-validator.ts`). |
| `AIMEAT_AI_PROVIDER_ALLOWLIST` | *(empty = any; the code default)* | `openrouter.ai,api.openai.com,…` | Hosts an AI `baseUrl` may point at. Public restricts where a (decrypted) key can be sent. |
| `AIMEAT_ANONYMOUS` | may be `true` | **`false`** | Shared-identity anonymous mode: safe for single-user local, unsafe multi-tenant. |
| `AIMEAT_FEDERATION_AUTH_POLICY` | `disabled`/`all_peers` | `specific_peers` | Which peers may interact. (Signature verification itself is **always** on: that is code, not a knob.) |
| `AIMEAT_FEDERATION_OPEN_JOIN` | may be `true` | **`false`** | Self-admitting `visiting` peers. |
| `AIMEAT_CORS_ALLOWED_ORIGINS` | `*` | explicit origins | Origin allowlist. (The API is Bearer-token. The refresh cookie is `__Host-aimeat_rt` on https (host-only, Secure, Path=/, so a same-site app origin cannot write one the apex reads) and `aimeat_rt` on plain http, `SameSite=strict` and custom-header-guarded (`services/owner/session.ts`); the other cookies are short-lived sign-in-flow cookies scoped to their own callback paths, and the admin setup cookie is `SameSite=Strict` on `/v1/admin`. CORS is defense-in-depth, but `*` is still discouraged on public.) |
| `AIMEAT_STATS_ACCESS` / `AIMEAT_METRICS_ACCESS` | `public` | `authenticated`/`operator` | Don't leak node internals publicly. |
| `AIMEAT_SETUP_ALLOWED_IPS` | *(open)* | *(open, or the operator's addresses)* | An extra restriction on the first-owner setup wizard. What closes it on a node whose base URL is not loopback is not a knob: the node prints a one-time setup code in its start log while it has no operator, and `POST /v1/setup/init`, every registration route and the sign-in self-heal grant the operator role only with it (`src/services/node/setup-code.ts`; Jouni, 2026-10-16). |
| `AIMEAT_EXT_INSTALL_ROLE` | `owner` | `operator` | Who may install sandboxed extensions. `operator` means the operator's account only, its agents included. |
| `AIMEAT_DEFAULT_AGENT_SCOPES` | permissive ok | minimal (`memory:read,catalogue:read`) | Ambient agent scope floor. |
| `AIMEAT_KEY_PASSPHRASE` / `AIMEAT_ENCRYPTION_KEY` | optional | **required** | Node key + secret encryption at rest. |

**Reserved-key guard (Invariant 2) is NOT a posture knob: it is always on.** Even a local node with
third-party apps benefits; the denylist is a code invariant.

**Startup self-check:** on boot, `securityPostureWarnings(config)` (`src/config/posture.ts`, called from
`src/index-start.ts`) logs one `SECURITY:` warning per unsafe setting when the profile resolves to
`public`: `AIMEAT_ANONYMOUS=true`, `AIMEAT_ALLOW_PRIVATE_EGRESS=true`, `AIMEAT_FEDERATION_OPEN_JOIN=true`,
neither `AIMEAT_ENCRYPTION_KEY` nor `AIMEAT_ENCRYPTION_KEY_1`, `*` in `AIMEAT_CORS_ALLOWED_ORIGINS`,
`AIMEAT_STATS_ACCESS=public`, `AIMEAT_METRICS_ACCESS=public`, `AIMEAT_EXT_INSTALL_ROLE` other than
`operator`, an empty `AIMEAT_AI_PROVIDER_ALLOWLIST`, a powerful scope (invariant 8) in
`AIMEAT_DEFAULT_AGENT_SCOPES`, `AIMEAT_MCP_ENFORCE_SCOPES=false`, an `AIMEAT_BASE_URL` without its
scheme, and three values the node refused (`AIMEAT_AI_LABEL_PUBLIC=off`, reset to `strict`,
`AIMEAT_AI_PROVENANCE=false` and `AIMEAT_AI_FIXED_BASEURL_OVERRIDES`).

Settings that are for tests only are reported on any node whose public URL is not a loopback address,
whatever the profile (`src/utils/test-switches.ts`): `AIMEAT_TEST_MONEY_HANDLER`,
`AIMEAT_X402_TEST_FACILITATOR`, `AIMEAT_TEST_MODE`, `AIMEAT_DEV_MODE`,
`AIMEAT_ADMIN_SETUP_OPEN_AFTER_FIRST_OPERATOR`, `AIMEAT_FINVOICE_OPERATOR=mock`,
`AIMEAT_APP_DOMAINS_DNS_FAKE` and `AIMEAT_CONNECT_FAKE_BASE_URL`. So is `AIMEAT_X402_NETWORK` on a
test network while x402 payments are on. An `AIMEAT_DATASPACE_TRUSTED_ISSUERS` list that the node
cannot read in full is reported on every node with the data space provider on.

It only warns: the node still starts, so an insecure public node is a choice the operator made with
the warning in the log. On a `local` node it says nothing else.

*Gate for invariants 8 and 10:* `pnpm check:posture-defaults`, since 2026-10-16. For each knob in the
table above it holds three things: an uncommented value in `.env.example` is safe on a public node, a
`(default: X)` the file states is the value the code resolves with nothing set, and a public node with
nothing set either runs the safe value or the self-check names it. It also refuses a powerful scope in
the shipped default agent scopes. What it leaves open is listed in the script as `DECISION OWED`.

`aimeat validate` (`src/utils/env-validator.ts`) is the offline check. It reads the environment and the
config file, prints errors, warnings and notes, and exits 1 on an error. It does not read the security
profile. Its security-related checks: `AIMEAT_DEV_MODE=true`; an `http://` `AIMEAT_BASE_URL` on a host
other than `localhost`, `127.0.0.1` or `::1`; a short or common `AIMEAT_ADMIN_PASSWORD`; a malformed
`AIMEAT_CORS_ALLOWED_ORIGINS` entry; while TOTP is on, neither `AIMEAT_ENCRYPTION_KEY` (or
`AIMEAT_ENCRYPTION_KEY_1`) nor `AIMEAT_TOTP_ENCRYPTION_KEY` set (an error), or a short TOTP key (a warning); invalid `AIMEAT_STATS_ACCESS`, `AIMEAT_METRICS_ACCESS` or `AIMEAT_EXT_INSTALL_ROLE` values;
`AIMEAT_APP_ORIGIN_ENABLED=true` without `AIMEAT_APP_HOST`; and `AIMEAT_AI_LABEL_PUBLIC=off`.

---

## 4. Per-change security checklist (paste into the PR)

Before merging any change to `src/routes/`, `src/auth/`, `src/services/`, `src/storage/`, federation, extensions, or an AI path:

- [ ] **Identity:** asks `callerOf()` and authorizes against `caller.principal` (the `resolveIdentity()` result) before every read/mutate; no client id trusted; `pnpm check:single-entry` passes (Inv. 1).
- [ ] **Ownership test:** added a cross-owner "→403" E2E and a cross-scope "→403" E2E (Inv. 9); both green on PostgreSQL+Kysely + SQLite.
- [ ] **Scope/role:** every mutating handler has `requireScope`/`requireRole` (Inv. 4).
- [ ] **Reserved keys:** if the server reads-and-trusts any memory key you introduced, it's system-namespaced or denylisted (Inv. 2).
- [ ] **Egress:** any non-constant outbound URL uses `safeFetch`; private-egress respects posture (Inv. 3).
- [ ] **Federation:** a new inbound peer endpoint declares `acceptCredential('federation-peer', …)` and reads the peer with `credentialOf()`; `pnpm check:federation-signatures` passes (Inv. 5).
- [ ] **Anonymous:** no `if(!req.auth)` gate; `members` reads check `!req.auth.anonymous` (Inv. 6).
- [ ] **Secrets:** encrypted at rest, never returned/logged, destination allowlisted (Inv. 7).
- [ ] **Config:** any security value that differs local↔public is in `.env.example` with a safe public default (Inv. 10).
- [ ] **Provenance:** does this path produce or serve model output? If yes, does it mint or propagate provenance? Minting goes through `services/ai-provenance/provenance.ts`; serving adds it through `services/ai/provenance-marks.ts`. A new publishing container also goes in `PUBLICLY_LINKED_CONTAINERS` and both providers' predicates, or the labels it produces resolve to a 404 and read as "no provenance". `pnpm check:ai-disclosure` enforces the parts it can see.
- [ ] **Spec + campsite:** `openapi.yaml` marks the route's auth; fixed any adjacent gaps you passed.
- [ ] **Action binding:** a scheduled, queued, approved or second-surface action re-resolves its principal at the sink and runs only the approved operation, target and arguments (Inv. 17).
- [ ] **Cross-principal content:** a secondary write path that writes content another principal's agent loads passes the same write gate as the primary endpoint for that key or namespace (Inv. 18).
- [ ] **Revocation:** a delete, revoke, removal or erasure reaches every derived token, grant, membership, subscription, cache and replica, or re-checks authority at use time (Inv. 19).
- [ ] Ran `/security-review` on the diff (or the branch security review) for anything non-trivial.

---

## 5. Where the live findings live

The point-in-time vulnerability audits that motivated this DNA are tracked separately (they contain
exploit detail; keep them out of the public repo): 2026-07-10 for invariants 1 to 10, the August and
September 2026 audits for 11 to 16, and the October 2026 audit of the AI/agent and data-isolation
scope for 17 to 20 (20 from that audit's second wave). Fix order and status live with the developer. This document is the
**forward-looking** contract: new code must not reintroduce any invariant above.

*Related:* [security.md](security.md) (reference values: crypto functions, headers, rate limits, sandbox limits) ·
[identity-model.md](identity-model.md) (GHII/GAII/GEAI) ·
[extension-memory-architecture.md](extension-memory-architecture.md) (namespaces) ·
[environment-configs.md](environment-configs.md) (node types) · [testing-requirements.md](testing-requirements.md) (E2E rules).
