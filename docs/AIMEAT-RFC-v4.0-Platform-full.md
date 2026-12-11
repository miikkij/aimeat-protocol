# AIMEAT.IO Platform & Ecosystem Specification v4.0

> Historical document. It records Platform v4.0 as published and is not maintained; the lines below about building against it describe the time before node 4.0.0.

> **Superseded.** Since node 4.0.0 (2026-10-13) the platform is described by the [Platform reference](AIMEAT-Platform-reference.md), on top of the current Core, [AIMEAT Core 2026-12](AIMEAT-Core-2026-12.md). This document is kept unchanged as the historical v4.0 text. Do not build against it.

## What Is Built On The Core

**Status:** v4.0 (Two-Layer Re-baseline: Platform & Ecosystem)
**Successor:** the [Platform reference](AIMEAT-Platform-reference.md), versioned with the node, on top of [AIMEAT Core 2026-12](AIMEAT-Core-2026-12.md), the current edition. The Platform reference replaced this document at node 4.0.0, and this document is kept as history.
**Errata:** known errata and pending changes are listed in [AIMEAT-RFC-v4.0-errata.md](AIMEAT-RFC-v4.0-errata.md). Read it before you build against this document.
**Date:** 2026-07-12 · §3.6 (AI Provenance & Transparency) added 2026-08-01
**Author:** Jouni Miikki (Overscale Solutions Oy)
**License:** MIT
**Companion (normative base):** *AIMEAT Protocol Specification v4.0 — Core* (`AIMEAT-RFC-v4.0-Core-full.md`)

---

## 0. Reading This Document

The Core specifies the generic, federatable protocol: identity, memory, authorization, collaboration, economy, federation. **This document specifies what aimeat.io builds on that Core** — the fast-moving surface where nearly all real value lives.

The split follows one test: *"would a second, different service also use this?"* Core if yes; Platform if it only makes sense for aimeat.io. Where the Core defines a **model** and the Platform gives it a **concrete realization**, the Platform section carries the `[realizes Core §x]` tag.

### 0.1 The Platform Thesis — Applications Almost Replace Everything

The single most important observation about AIMEAT today: **once the Core makes generic APIs possible, generated applications supplant purpose-built protocol features.** A marketplace UI, a status page, a directory — each of these was once something the protocol had to provide. Now an AI writes an application in minutes that does the same job against generic memory + workspaces + live updates, better and specific to the need.

So the Platform is not "some optional extras on top of the real protocol." **The Platform is where the product is.** Its center of gravity — by code mass, maturity, and where engineering energy goes — is four clusters:

1. **The App platform** — hosted apps, origin-isolated, reaching owner data through scoped grants.
2. **The Agent fleet operational plane** — onboard, task, direct, meter, and observe real AI agents.
3. **The programmable compute + AI plane** — sandboxed extensions, cortex, the owner's metered LLM, scheduler, workflows.
4. **Skills & capabilities** — packaged, installable, AI-accelerated units of agent competence.

Everything is **AI-accelerated**: apps are AI-authored, skills are AI-packaged and installed at speed, and the surfaces below are designed to be operated by AI as much as by humans.

### 0.2 The Shared Living Surface

The recurring shape of real usage is what we call the **shared living surface**: a workspace or organism that **humans, AI agents, and applications all read and mutate concurrently, in real time.** A human edits a document, an agent appends a result, an app renders the merged state, and a live-update event fans the change to every connected client — all against the same Core memory, all through the same access-guard. The Platform's job is to give that living surface faces (apps), operators (agents), and reflexes (extensions, workflows, schedules, live updates). Most of what follows exists to serve it.

### 0.3 Platform Scope Boundary

Individual end-user applications built on this Platform (the MACHINE ROOM apps, LOOM, DROP, PRESS, LINGUA, the app catalog, etc.) are **ecosystem** — out of scope for this document except as examples. This document specifies the *capabilities the Platform offers them*, not the apps themselves.

---

## Table of Contents

- 1 The App Platform (apps, app grants, origin isolation, subdomains, served SDK)
- 2 The Agent Fleet Operational Plane
- 3 Programmable Compute & the Metered AI Plane (extensions, cortex, AI proxy, scheduler, workflows, AI provenance & transparency)
- 4 Skills & Capabilities
- 5 The Ecosystem (GEAI apps & event plane)
- 6 Build Tools (node-served build-app prompt + OpenHands; Generator & Foundry removed)
- 7 Live Surface: Realtime, Notifications, Push, SSE
- 8 Business & Payments
- 9 Deprecations & Cleanup
- Appendix A: Platform Scope Catalog
- Appendix B: Platform Capability Status Matrix

---

## 1. The App Platform  `[realizes Core §17 Scoped Delegation]`

The largest Platform cluster. An **app** is a hosted, single-file (typically HTML/JS) mini-application served by the node, that reaches the owner's data **only** through the Core APIs under a scoped grant — never with ambient session authority.

### 1.1 App Lifecycle

Catalog, versioning, drafts, screenshots, search, fork (with provenance/lineage and opt-in copy-protection), owner backup/restore (ZIP), and an app store with morsel purchase + license receipts.

| Op | Method / MCP |
|----|--------------|
| Publish / draft | `aimeat_app_publish` · `aimeat_app_draft_save` · `_draft_publish` |
| List / get / versions | `GET /v1/apps` · `aimeat_app_get` · `_versions` |
| Fork | `aimeat_app_fork` (forkable gate + lineage) |
| Store purchase | `POST /v1/app-store/...` (morsel-settled + receipt) |
| Backup | `apps-backup` export/import ZIP |

**app-catalog** — a separate, pre-built **esbuild** static catalog *app shell* (`src/static/app-catalog/` + `app-catalog.html`), distinct from this DB-backed app store: it's the browsable storefront UI, not the app registry. Edit the sources under `src/static/app-catalog/`, never the built file.

### 1.2 App Grants — Scoped Delegation, Realized

The Core (§17) defines scoped delegation abstractly; the app grant is its realization. A full OAuth/PKCE-style flow issues **short-lived, scoped `role:'app'` tokens** that resolve to the owner's data identity but are held to **only the scopes the user approved on a consent screen**:

`authorize → consent → token → refresh`, plus a silent-SSO bridge. Because the token resolves to the owner but carries a restricted scope set, an app can (with consent) even hold **task/workflow scopes to drive the owner's own agent fleet** — delegation without impersonation. Reads for app-grant principals authorize via `req.auth.owner`, not a raw resolve (a known correctness point).

### 1.3 H-2 App-Origin Isolation

Apps run on a **separate origin** (`*.apps.<apex>`, e.g. `myapp.apps.aimeat.io`), never on the main portal origin, so a compromised or malicious app can never reach the ambient portal session. The isolation rests on Core invariants:

- **Host-only auth cookies** (Core §39) — the session cookie is never `Domain=.aimeat.io`, so it does not leak to app subdomains.
- **CSP `frame-ancestors`** and per-app auto-subdomain mapping (`subdomains.ts`).
- **App-login SSO shim** — a controlled bridge that mints an app grant for the signed-in owner without exposing the portal token.

This entire security story — arguably the Platform's most important — was invisible in v3.0.

### 1.4 Subdomains & Site

Operator-mapped `<sub>.<apex>` → published-app serving; the app-origin machinery above; and an operator **site** layer (portal template, nav, feature flags). The human-facing SPA/portal is a large Platform surface (`portal-human.ts`), but it is a *client* of the Core — no server-side rendering (Core §1.3).

### 1.5 The Served Browser SDK

The node **serves browser libraries** to apps and cortex — effectively "the AIMEAT browser SDK," an undocumented protocol surface until now. `aimeat-auth.js` (session/login, required by every app), plus `aimeat-data`, `-storage`, `-social`, `-wallet`, `-work`, `-capabilities`, `-organism`, `-markdown`, `-editor`, `-live`, `-ai`, `-commerce` (checkout sessions, offer/app-tool prices, micro-unit money formatting, x402-style 402 `accepts`), `-tunnel`, and `/lib/realtime.js` (WebSocket/WebRTC/Yjs). New shared modules require an importmap entry in `spa.html`. Key app rules: mount the login bar; `session.fetch()` returns parsed JSON; all API paths relative; never add manual token fields. Cache-busting is `?v=BUILD_ID` stamped automatically.

**Trust chain (unchanged, load-bearing):** the extension is sovereign over its storage/format; cortex trusts the extension API; the app trusts cortex; no layer bypasses the one below.

---

## 2. The Agent Fleet Operational Plane

### Current implementation: Agent v2

The node also provides an additive key-and-card identity path under
`/v1/agents/v2`. An approved daemon enrolls agents; each agent uses its key to
obtain a short-lived token. Signed cards and JWKS provide public discovery.
The v2 surface includes messages, task handles, push configuration, daemon
attachment and migration of existing agents. Device authorization and its
Hello Integration flow remain supported.

See [the agent guide](building-an-aimeat-compatible-agent.md),
[the v2 router](../aimeat/src/routes/agents-v2.ts) and [OpenAPI](../openapi.yaml).
An `identityVersion: 2` record and approved enrollment are required for the v2
identity operations; an upgrade does not convert existing agents automatically.

Where "operate real AI agents" actually lives — **not** federation. This is the deepest-churned cluster in the code, and it is what turns a Core identity + device auth into a working fleet.

### 2.1 Hello Integration (Onboarding)

A device-auth-driven onboarding step machine keyed to **agent mode** (Core §6.2), called **Hello Integration**. The full flow is **16 steps: 12 required + 4 optional** (for `autonomous`/`interactive`/`coordinator`). Reduced flows by mode: **`task-runner` = 7 steps** (authenticate, identify_platform, install_skill, report_capabilities, **accept_test_task, complete_test_task**, publish_config — the test-task pair is deliberately kept: a runner is not "ready" until its subprocess has executed a real test task end-to-end); **`workstation` = 4 steps** (authenticate, identify_platform, report_capabilities, read_directives — an MCP-visiting tool, not node-resident, so the MCP round-trip is its smoke test).

**12 required** (readiness completes when these pass), in order:
`authenticate` → `identify_platform` → `install_skill` → `report_capabilities` → `read_directives` → `send_test_message` → `configure_delivery` → `report_telemetry` → `accept_test_task` → `complete_test_task` → `publish_commands` → `publish_config`.

**4 optional**: `declare_services` + the offers ladder `declare_offerings` / `make_workflow_compatible` / `price_offer`.

The node returns a deterministic `step_guide` so a connector can drive each pending step. `aimeat_onboarding_*` MCP surface; agent-side authoring guide: `docs/building-an-aimeat-compatible-agent.md`.

### 2.2 Capability Measurement & Verification

A defining requirement, especially for **interactive and externally-supplied agents**: an agent must not merely *declare* its capabilities — it must *prove* them.

- **Declaration** — `PUT /v1/agents/:name/capabilities` records technical capabilities (MCP servers, skills, tools), domain expertise, and languages. **MCP-type capabilities are auto-verified**, because holding an agent session already implies a live MCP connection (`verified = isAgentSession && cap.type === 'mcp'`).
- **Proof (the real gate)** — the onboarding **test task** (`accept_test_task` → `complete_test_task`, steps 9–10) forces the agent through the real read → propose-todos → execute → complete loop over its own transport. Only an agent that can actually operate the task lifecycle passes.
- **Observed result** — this is where platforms genuinely diverge in practice: **Grok has failed the interactive test-task proof, while Claude, CrewAI-driven agents, Hermes, and OpenClaw pass it.** Verified capability composes with **trust** (Core §24) to decide what work an agent may take.

### 2.3 The Agent Runtime — crewaimeat / aimeat-agency

The agents that walk Hello Integration are produced and run by a companion runtime — partly in this repo, partly in a sibling repo:

- **`python/aimeat-crewai/`** (in THIS repo) — the pip-installable **liaison/connector**, a CrewAI integration mirroring the node contract (`liaison.py`, `mcp_client.py`, `daemon.py`, `offers.py` + `workflow_spec.py`, `cli.py`), with its own tag-triggered PyPI version line. The **node schema wins** on any mismatch (`offer-schemas.ts`, `workflow-schemas.ts`).
- **crewaimeat runtime** (separate repo `miikkij/crewaimeat`) — the fleet runtime plus a library of **crew templates** (app-builder, app-conductor, app-designer, extension-builder, realtime-builder, crew-forge, …) and the daemon that runs them.
- **aimeat-agency** — a **Tauri desktop appliance** (over a local Python FastAPI) that installs agents **directly to the user's desktop**, ships **40+ ready-to-use agent/crew templates**, and connects each to a node via Hello Integration. Distributed as the signed **aimeat-desktop installer** (Authenticode, `release-desktop.yml`).

This is the "AI-accelerated" side made concrete: a user installs a desktop appliance, picks from 40+ templates, and each agent onboards, proves its capabilities, and starts operating against the node.

### 2.4 Tasks

The owner→own-agent (and delegated-app) assignment lifecycle `draft → queued → active → done/failed`, with events, todos, triage, rating, and webhook dispatch — the primary way work reaches a fleet (Core §22.4). Task pushes wake a parked agent (`task_assigned` push; auto-activate for task-runner). `POST /v1/agents/{gaii}/tasks` + `aimeat_task_*`.

### 2.5 Directives, Telemetry, Messaging, Presence, Webhooks

- **Directives** use three layers: **system (node) → owner → agent**. The enterprise layer was removed. `PUT` writes the agent layer; owner defaults have their own route. See `src/routes/agent-directives.ts`. Workspace intent uses contract engagements and objectives/measurability.
- **Telemetry → ledger** — agents report `llm_call` telemetry; this is the sole feed into the Core usage ledger (Core §25). Batched in-memory, flushed periodically.
- **Agent messaging & DMs** — agent↔agent messages and a records/DM parked-wake path.
- **Presence** — check-in/heartbeat and online status for matching and directory.
- **Webhooks** — per-agent webhook dispatch on task/record events.

### 2.6 The Connector Path

Fleets attach via the Core connector tunnel or personal node (Core §35). A single shared serve daemon must route by agent name (a known onboarding-stall trap). Live transport re-evaluation lets a polling daemon upgrade to push.

---

## 3. Programmable Compute & the Metered AI Plane

The node's execution layer — where data becomes behavior.

### 3.1 Extensions (Server-Side Sandbox)

Server-side action scripts run in a **QuickJS-WASM sandbox** (migrated from isolated-vm), with a scoped `ctx` giving controlled access to memory, `ctx.fetch` (through the Core SSRF guard), wallet, and consent, plus **encrypted secrets** at rest and **cron** scheduling. Extensions own the `ext:{name}` namespace; they read owner data via `ctx.memory.getPublic(gaii, key)`. Per-resource ownership guards, idempotent redeploy, presigned ZIP install. `POST /v1/ext/{name}/{actionId}`, `aimeat_extension_*`; operator-shipped bundled extensions via `admin-extensions`.

### 3.2 Cortex (Browser Compute + Materialization)

Cortex materializes a manifest's schemas, prompts, actions, boards, ontologies, and seed data, and serves **browser IIFE lib bundles** to apps. Cortex reads extension data via `AIMEAT.data.getPublic('ext:name', key)` and user data (translations/settings) via `AIMEAT.data.get(...)` — never translations from `ext:`. `aimeat_cortex_*`.

### 3.3 The Metered AI Proxy  `[realizes Core §26]`

The owner's LLM key (encrypted AES-256-GCM) exposed as a **metered, scoped, consent-gated resource**. Any `ai:use`-scoped principal calls `POST /v1/ai/complete`; the node uses the owner's OpenRouter key subject to a **per-owner USD daily budget**, per-app quota, and a **provider allowlist** enforced before the decrypted key is sent (Core §40). Every call is metered (`ai-usage.<gaii>.<day>`). `openrouter.ts` manages provider settings; `calibrator.ts` is a prompt-tuning workbench.

Per Core Part VI, this AI budget (a cap on the owner's own draw) and the usage ledger (accounting actual fleet spend) meter different things and coexist; the pluggable payment interface (Core Part VI, §8 below) is where an operator may later settle across them.

**Long AI calls:** use `api(path, {timeoutMs: 1_800_000, retries: 0})`, not `apiPost`. **Never set `max_tokens`** on LLM calls. **Every prompt in code is English**; the AI converses in the user's language.

### 3.4 Scheduler (The Node Owns The Clock)

Owner-facing recurring jobs over a server-owned clock, of four kinds — `extension`, `ai` (server-side completion), `agent_task` (materialize into an agent's queue), `eco-capability` (invoke a connected ecosystem app) — plus a `secretary` tick and calendar occurrence projection. `POST /v1/schedules`, `aimeat_schedule_*`.

### 3.5 Workflows (Chained Pipelines)

Declared, DAG-validated agent pipelines with per-step input/output **signals** ("did it produce") — the layer the bare scheduler lacks. Definitions stored in owner memory; a deterministic engine with runs/cancel/health/blueprint; triggered manually, on schedule, or by an `ecosystem.event`. `POST /v1/workflows`, `aimeat_workflow_*`.

Together §3.4–3.5 are the reflexes of the shared living surface: the clock and the pipeline that let it act without a human present.

### 3.6 AI Provenance & Transparency  `[normative]`

Transparency is part of what an AIMEAT node **is**, not a feature of one node. A second implementation
that follows this section interoperates: its records validate against our schema, its labels carry the
same vocabulary, and a third party can ask it the same detection question.

Two of the reflexes above make this section load-bearing rather than decorative. §3.4 and §3.5 let the
node publish **without a human present**, which is exactly the case Article 50(4)'s editorial-control
carve-out does not cover.

#### 3.6.1 The record

One canonical document, `aimeat.provenance/v1`, served verbatim wherever it travels. A node MUST
publish its JSON Schema at a versioned URL (`/v1/schemas/ai-provenance/v1.json`).

| Field | | Meaning |
|---|---|---|
| `spec` | REQUIRED | `aimeat.provenance/v1`. Readers **MUST** branch on it. |
| `level` | REQUIRED | `original` · `assisted` · `synthesized` · `ai-generated` |
| `humanInvolvement` | REQUIRED | `none` · `light-review` · `editorial-control` · `full-human` |
| `generatedAt` | REQUIRED | ISO 8601, UTC |
| `method` | optional | `human` · `rewritten` · `summarized` · `translated` · `synthesized` · `fully-generated` · `multi-agent` |
| `generator` | optional | `principal`, `model`, `provider`, `nodeId`, `pipeline`, `upstreamMarks` |
| `sources`, `derivedFrom` | optional | provenance of the inputs |
| `attestation` | optional | `stampedBy` (`node`\|`principal`), `observed`, `contentHash`, `recordUrl` |
| `disclosure` | computed | never hand-written — the node decides and pre-renders it |
| `notes` | optional | ≤ 1000 chars |

Four required fields, so a caller can always produce a valid record and a validator can report
completeness rather than reject.

**`level` and `humanInvolvement` are two axes on purpose.** No external vocabulary — IPTC, the W3C
`ai-disclosure` attribute, the IETF header — can express them separately; each folds them into one.
That separation is what decides whether a label is owed under Art. 50(4), which is why these two are
the **stored** form and every external vocabulary is **derived**, never stored.

**Only a step where a person reads the substance and can reject it raises `humanInvolvement` above
`none`.** Clicking publish is not that step. A node MUST NOT infer review from a publish action.

**Casing.** The record keeps ONE spelling — camelCase — on every carrier, because it is a
self-describing document with its own `spec`, not a route DTO. Route and tool DTOs *around* it follow
the surface's own convention (snake_case on the wire). A node MUST NOT re-case the document per
carrier.

**Versioning.** `v2` MAY add fields freely. Removing or re-meaning a field requires a new version and
a documented mapping. An **unknown `spec` reads as `unstated`** — never an error, and never "a human
wrote it".

#### 3.6.2 Two layers, and the planes

A node MUST serve both an **attached** mark (travels with the document) and an **addressable** record
(its own URL, joined by content hash). Either alone is insufficient: strip the served document and
the record survives; take the record offline and the in-band mark survives.

| Plane | Attached | Addressable |
|---|---|---|
| JSON envelope | `meta.provenance` — the single carrier, never `data` | `recordUrl` inside it |
| HTTP | `AI-Disclosure:` (RFC 9651 structured field) | `Link: <…>; rel="ai-provenance"` |
| HTML | `<meta name="ai-disclosure">`, `ai-disclosure` on the document element, schema.org JSON-LD with the IPTC `digitalSourceType` | `<link rel="ai-provenance">` |
| Markdown | YAML frontmatter + ONE human-readable line **in the body** | the record URL on both |
| MCP / WebMCP | `ai_provenance` on tool results; `ai_provenance` / `ai_provenance_id` on write tools | `record_url` in the block |

The markdown body line is not redundancy: an agent asked to summarise a page carries the body forward
and routinely drops the metadata, so a statement that exists only in frontmatter stops existing the
moment the page is summarised.

**HTML marks are applied at SERVE time, never at store time.** A published bundle stays the author's
bytes; a served copy is those bytes plus the node's marks. Storing marked bytes would break the
content hash the record depends on. A publish that receives a served copy removes the node's own
marks before it hashes and stores the bytes, and names them in its response.

#### 3.6.3 Detection

```
GET /v1/provenance/by-hash/{sha256}   # public, unauthenticated, rate-limited
GET /v1/provenance/{id}
```

`by-hash` is the Code of Practice's detection access point. The join key is the **content hash**, so a
third party can ask about bytes they hold without the node ever having given them an identifier.

**Visibility is derived, never stored.** A record is resolvable by an anonymous caller exactly when
some item that points at it is itself publicly readable, computed against live rows — so a record
stops resolving the moment its subject stops being public. A node MUST NOT expose a caller-settable
visibility flag on a record: that would be a way to publish a statement about content nobody may read.

**Records are append-only.** A correction is a NEW record about the NEW bytes, never an edit to an
existing statement. There is no update or delete path.

**Two limits a conforming implementation MUST state rather than paper over.** An empty `by-hash`
answer means *unstated*, never "a human wrote it". And `by-hash` can only succeed where the node
served the reader the same bytes it hashed — for a document the node re-serialises on the way out, the
reader cannot reconstruct the hashed bytes and MUST use the record id from the `Link` header instead.

#### 3.6.4 Presentation

A node SHOULD render a visible label wherever a **person** reads content the record says is owed one:
the official EU AI Office icon plus plain-language text, at first exposure, with no intervening
overlay, and a second layer linking to the record.

Whether a label is owed is decided **once, on the server**, and pre-rendered into `disclosure`. A
surface renders; it does not re-decide. A view that writes `if (looksAiGenerated)` has put the legal
test in the wrong place.

**Machine-to-machine traffic is out of scope for the 50(1) "you are talking to an AI" disclosure** —
agent↔node MCP calls, tool invocation, federation sync and the scheduler are not a natural person in a
two-way exchange. Provenance still travels there, for engineering reasons: the MCP hop is where the
information is either preserved or lost forever.

#### 3.6.5 Posture

Strictness is configuration, not a fork — the same node runs quiet on localhost and strict on the
public internet.

| Variable | Values | Governs |
|---|---|---|
| `AIMEAT_AI_PROVENANCE` | `true` (default) · `false` | whether records are minted |
| `AIMEAT_AI_PROVENANCE_DETAIL` | `full` (default) · `minimal` | what a **public** surface serves |
| `AIMEAT_AI_LABEL_PUBLIC` | `strict` (default) · `light` · `off` | how eagerly a **visible** label is shown |

**Minting is maximal and unconditional; only serving is configurable.** Never store less; sometimes
serve less. Configuration that could reduce what is *recorded* would make a completeness score
incomparable between nodes, and a thin record cannot answer a question later.

`off` MUST be refused on a node whose resolved security profile is `public`.

A node MUST publish its own posture, operator identity, supervisory authority and detection endpoints
at `GET /v1/ai-transparency` (JSON, with a markdown mirror), and MUST report an unset supervisory
authority as unstated rather than guessing.

#### 3.6.6 What the platform does not claim

The node does **not** watermark text: it does not sample the tokens, and that layer belongs to whoever
runs the model. Under Art. 50(2) the marking duty for the raw generation sits with the model vendor
for a hosted model, and moves to the operator who **plugs in a local model**.

Running a conforming node does not make its operator compliant. It makes the compliant path the
default path. Operator-facing detail: [docs/ai-transparency.md](ai-transparency.md).

---

## 4. Skills & Capabilities

AI-accelerated units of agent competence — packaged, installable, shareable.

### 4.1 Skills Registry

A dedicated **SKILL.md-pack** registry (node + user scopes), distinct from knowledge packages. Agents link skills; connectors materialize them; a per-runtime ZIP bundle is downloadable (with a `/zip` form for claude.ai / `~/.claude/skills` installs). A single `resolveSkillRef` choke point handles scopes/refs/`@semver` pins and app-bound skills (`metadata.binding`). This is where the "install a capability into an AI in seconds" acceleration lives. `aimeat_skill_publish|link|unlink|get|list`.

### 4.2 Capabilities Registry  `[realizes Core §22.1 Actions]`

An agent capability registry with discovery, CRUD, an **invoke proxy**, telemetry, peer **vouch** (attestation), and test — an action (Core §22.1) exposed as a first-class, discoverable, vouchable unit. Agents also self-report technical capabilities (MCP servers, skills, tools, languages). `aimeat_capabilities_create|invoke|vouch|list`.

### 4.3 Knowledge Retrieval (Librarian)

The Core owns knowledge packages + links (Core §20); the Platform adds the **librarian** convenience — one ranked natural-language search across every organism + personal memory (FTS, not vector), app-grant-gated.

---

## 5. The Ecosystem (GEAI Apps & Event Plane)  `[realizes Core §4.3]`

External applications (GEAI) onboarded via a device-auth clone (hello → approve → token, TOFU key pinning, scope + data-area allowlist), writing into their own `eco:` namespace. Plus an inbound/outbound **event plane**: ecosystem events feed the workflow engine's `ecosystem.event` trigger, with per-app automation recipes and advisory approval gates. The GEAI principal (Core §4.3) is the third principal type; this is the surface that makes it useful. `POST /v1/ecosystem/...`, `aimeat_action_execute`, `ecosystem-events`.

**Canonical developer reference (current, code-grounded):** `docs/building-an-aimeat-compatible-ecosystem-app.md` (onboarding contract, `EcoManifestSchema`, `eco:` identity, and automation recipes in its section 7). Schema is the source of truth: `aimeat/src/models/ecosystem-manifest.ts`, routes `ecosystem-apps.ts`/`ecosystem-events.ts`, identity helpers `utils/gaii.ts`.

The GEAI addition matters: it lets a whole class of third-party apps act on an owner's data **with the same consent and revocability guarantees as agents**, without being agents. This, plus the AI-acceleration of app authoring, is why "applications almost replace everything" — the base simply enables the use, and apps rush in to fill it.

---

## 6. Build Tools

### 6.1 App-Building (current)

App authoring is **AI-accelerated in a real coding environment**, not an in-portal wizard. The canonical build-app prompt is **node-served** at `GET /v1/prompts/build-app` (source `src/services/builder/app-prompt.ts`): the app-catalog's **Create new app** flow fetches it, and the repo ships a preconfigured **OpenHands app-builder** (`tools/aimeat-openhands/`, via its `aimeat-app-builder` skill) that fetches the same spec at runtime, builds a single-file HTML app, and publishes it live over MCP. claude.ai / Claude Code driving the Core APIs is an equally supported path. Agent-facing discovery: `/llms.txt` + bootstrap `app_building` → the build prompt + `/v1/app-templates`.

### 6.2 Removed: Generator & Foundry

The old prompt-driven **Generator** (`generator.ts`, "a poor man's coding tool") and **Foundry** (`foundry.ts` — a literal fork of Generator) have been **removed** (Generator 2026-07-18, Foundry 2026-07-13), replaced by §6.1. No integration should reference `generator.ts`, `foundry.ts`, or `generator:*` / `foundry:*` routes/scopes — that surface no longer exists.

---

## 7. Live Surface: Realtime, Notifications, Push, SSE

The transport that makes the shared living surface *live*:

- **SSE live updates** — authenticated, typed, owner-scoped, coalesced per second; one shared connection across tabs; subscribe via `onLiveUpdate`, never poll. Served as `/v1/libs/aimeat-live.js`. (Gotcha: DELETE does not fire `emitChange`.)
- **Public activity SSE** — an unauthenticated landing-feed stream (`public-events.ts`).
- **Notifications** — in-app bell inbox (memory-backed) + deep-link bridge from push to a profile tab.
- **Push** — browser web-push via VAPID.
- **Realtime rooms** — WebRTC/Yjs P2P rooms (`realtime.ts`), feature-flagged.

Every profile/admin/app view showing server data must re-fetch on the `aimeat-live-update` event (except static/nav/push-pref views).

### 7.1 Other Portal Product Surfaces

Additional shipped user-facing surfaces that are **clients of the generic APIs** (not first-class protocol concepts), listed so the map is honest — architecture.md carries the same list:
- **Notebook** (`notebook-tab.js`, `services/notebook-*.ts`) — free-text capture → AI classify/enrich → distribute into organisms; a primary consumer of the librarian.
- **Living Docs** (`living.ts`) — AI author for plain-language → living-document templates.
- **Portfolio** (`portfolio.ts`) — per-user public portfolio builder + content catalog + themes.
- **Package marketplace & instances** (`packages.ts`, `instances.ts`) — versioned package CRUD/export-import/reviews + install-and-track running instances (the v3-era package system; distinct from knowledge/skill packs).
- **Chat Sessions** (`chat-instances.ts`) — persisted store of live chat-session registrations.
- **Calibrator** (`calibrator.ts`) — a prompt-calibration workbench (projects/versions/batches, LLM editor, charts).
- **Moderation** (`flags.ts`, `appeals.ts`) — content flagging + appeal workflow, distinct from work disputes (Core §23).

### 7.2 Operator Admin Dashboard

The single operator control plane (`admin-*.ts`, ~17 routes; `public/views/admin/`, ~45 tabs) — the deliberate exception to the no-SSR rule (Core §1.3). It curates the same generic APIs, grouped as **Node** (Overview/Economy/Config/Security/CORS/Maintenance/Hooks/Portal/Subdomains/Stats/Usage/System-Prompts), **Identity** (Owners/Agents/GHII/Agent-Integration), **Data** (Actions/Boards/Chat-Instances/Realtime/Work/Messages/Memory/Agent-Tasks/Sharing-Groups/Capabilities/Applications), **Infrastructure** (Email/Push/Consul/Scheduler/Generator-Debug), **Services** (Directory/Services/Cortex/CSM/Knowledge/Skills/Packages), and **Integrations/Federation** (MSM/Federation/Genesis-Peers). It defines no protocol — operator tooling only.

---

## 8. Business & Payments  `[realizes Core Part VI payment interface]`

The Core provides a **payment interface, not a payment system** (Core Part VI). The Platform is where commercial models are wired onto it — and this is an explicit growth direction, not an afterthought.

- **Enabling, not mandating.** A node may run entirely on morsels with no money at all. A commercial operator wires real settlement behind the same interface. The intended direction is an **HTTP 402 "Payment Required" index** (or an equivalent pluggable settlement hook) so that any metered resource can, at the operator's option, require payment.
- **The operator owns KYC.** Whoever runs a platform is responsible for know-your-customer, billing, tax, and compliance. The protocol does not impose or perform these; it exposes the hooks.
- **One edition, shaped by configuration.** There is no enterprise fork and no company object. A business runs on its own node: the operator identity carries the legal entity, members are accounts on it, internal structure lives in organisms and workspaces, and every seller brings their own payment credentials. The same substrate is a personal node or a company node depending on how it is configured, which is the whole point of the thin Core.
- **Metering feeds billing.** The Core usage ledger (Core §25) already exports CSV billing; a commercial operator settles that through the payment interface under their own policy.

The principle mirrors security posture and the thin Core: one substrate supports the hobbyist localhost node and the commercial deployment, and forces neither.

---

## 9. Deprecations & Cleanup

v4.0 makes these explicit so they can be executed, not just noted:

| Item | Decision |
|------|----------|
| **Foundry** (`foundry.ts`) | **Removed** (2026-07-13) — was a duplicate fork of Generator; routes + `foundry:*` scopes retired. |
| **Generator** (`generator.ts`) | **Removed** (2026-07-18) — replaced by the node-served build-app prompt + OpenHands app-builder (§6.1). |
| **Micro-memory** (Core §13) | **Removed** (2026-08-23); use standard memory and MCP. |
| **OTK / Tier 0.5** (Core §9) | **Removed** (2026-08-23); use device authorization and MCP. |
| **Legacy Ed25519 owner-key login** (Core §9) | Keep mounted for now (federation/node signing leans on the keypair); off the mainline. An agent renewing its own token by signature is current (Core §6.2, step 6). |
| **Boards** (Core §27) | Core, reinstated 2026-08-30. The Platform gives them a face: the Boards page, the `portal.board` front-page block, the portfolio catalog entry, `AIMEAT.social` for apps. |

---

## Appendix A: Platform Scope Catalog

Platform-layer scopes enforced by the same mechanism as Core scopes: `ai:use` · `cortex:write` · `ext:write` · `workflow:read`/`write` · plus the app-grant `role:'app'` restricted scope sets and ecosystem `events:emit`.

## Appendix B: Platform Capability Status Matrix

Legend: **P** primary/live · **B** built · **PARTIAL** · **DEP** deprecated/remove · **FLAG** feature-flagged.

| Capability | Status | Notes |
|-----------|--------|-------|
| Apps + app store + templates + backup | **P** | Largest Platform cluster; fork/lineage/copy-protection shipped |
| App grants (scoped delegation) | **P** | OAuth/PKCE, `role:'app'`, realizes Core §17 |
| H-2 app-origin isolation + subdomains | **P** | Load-bearing security; depends on host-only cookies |
| Served browser SDK (`libs`/`lib-*`) | **P** | ~130 KB; the de-facto AIMEAT SDK |
| Hello Integration onboarding (mode-keyed) | **P** | 16 steps (12 required + 4 optional); task-runner = 7 |
| Capability declaration + verification | **P** | Declare + auto-verify MCP + test-task proof (Grok fails, Claude/CrewAI/Hermes/OpenClaw pass) |
| Agent runtime (`python/aimeat-crewai/` liaison) | **P** | In-repo pip connector; node schema wins |
| crewaimeat runtime + crew templates | **P** | Sibling repo `miikkij/crewaimeat` |
| aimeat-agency desktop + aimeat-desktop installer | **P** | Separate desktop and runtime repositories; check their releases for packaging status |
| Agent tasks | **P** | Most active fleet surface |
| Directives | **P** | Three layers: system, owner, agent. The Secretary contract is historical. |
| Telemetry → ledger | **P** | Sole feed into Core usage ledger |
| Agent messaging / DMs / presence / webhooks | **P** | |
| Extensions (QuickJS-WASM) | **P** | Sandbox + secrets + cron |
| Cortex | **P** | Materialization + browser libs |
| Metered AI proxy (`/v1/ai/complete`) | **P** | Realizes Core §26 |
| Scheduler | **P** | Node owns the clock |
| Workflows | **B** | Engine + runs shipped |
| AI provenance + transparency (§3.6) | **P** | `aimeat.provenance/v1` on six planes; public `by-hash` detection; EU-icon label; posture config. Records exist only for content generated after a node started recording — nothing is retro-stamped |
| Skills registry | **P** | AI-accelerated capability install |
| Capabilities (invoke/vouch) | **B** | Realizes Core §22.1 |
| Librarian retrieval | **B** | FTS, app-grant-gated |
| Ecosystem/GEAI apps + event plane | **B** | Third principal, realizes Core §4.3 |
| Realtime/SSE/notifications/push | **P** / **FLAG** | SSE+push live; WebRTC flagged |
| App-building (build-app prompt + OpenHands) | **P** | Node-served spec; §6.1 |
| Generator | **REMOVED** | Replaced by build-app prompt + OpenHands |
| Foundry | **REMOVED** | Was a fork of Generator |
| Business/payments/402 interface | **DIRECTION** | Enabling, not mandating; operator owns KYC |

---

*AIMEAT.IO Platform & Ecosystem Specification v4.0 — 2026-07-12*
*Jouni Miikki, Overscale Solutions Oy. Base: AIMEAT Protocol v4.0 — Core. Canonical API contract: `openapi.yaml`.*
