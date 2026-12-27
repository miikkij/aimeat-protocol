/**
 * @file reserved-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reserved owner-namespace memory-key prefixes that the SERVER reads and TRUSTS for
 *   behavior, plus the write gate that stops a scoped H-2 app-grant principal (role 'app') from
 *   poisoning them. An app-grant token's `sub` is the OWNER's GHII, so its `memory:write` lands in the
 *   owner's own namespace — the same namespace the server reads for: the AI-provider URL a decrypted
 *   key is sent to (`openrouter.*`), the daily AI-spend cap (`ai-usage.*`), the public directory /
 *   matchmaking inputs (`profile.*`), who may read another owner's whole finance area
 *   (`finance.*`), and the seller's payout address and PSP secret (`commerce.*`). A granted app must
 *   never write these; the owner manages them via the dedicated owner-only routes
 *   (`/v1/openrouter/settings`, `/v1/ghii`, `/v1/finance/accountants`, `/v1/commerce/payout/*`), and
 *   an agent through the named commerce tools. Mirrors the ecosystem path's `ecoMayWriteKey`
 *   (services/ecosystem-record/access.ts). See
 *   docs/coding-guidelines/security-development-dna.md invariant #2.
 * @structure RESERVED_OWNER_KEY_PREFIXES · isReservedServerKey(key) ·
 *   SERVER_WRITTEN_KEYS · SERVER_WRITTEN_KEY_PREFIXES · SERVICE_OWNED_KEY_PREFIXES · SERVICE_OWNED_KEYS ·
 *   MARKET_KEY_PREFIXES · isMarketKey(key) · writtenKeyRefusal(key, caller) · reservedKeyRefusalText(key) ·
 *   isServiceOwnedKey(key) · isServerWrittenKey(key) · serverWrittenKeyRefusal(key) ·
 *   serverKeysReachedBy(pattern) · isAiJobRecordKey(key) · isReservedInEveryNamespace(key) · PACKAGE_LIST_REMOVAL ·
 *   appMayWriteKey(roles, key, delegatedOwnerWrite?, reservedAllowed?)
 * @usage import { appMayWriteKey } from '../utils/reserved-keys.js';
 * @version-history
 *   2026-12-27 -- An agent without `memory:write-reserved` writes no package record list in its own
 *     namespace either, and the refusal names what installs, updates and removes a package
 *     (security review portion 73; Jouni, 2026-12-27).
 *   2026-12-26 -- serverKeysReachedBy(): the question a pattern asks of all the lists, for a group share
 *     (security review portion 76, coherence C1).
 *   isDecisionRecordKey(key) · isServiceOwnedKey(key) · isServerWrittenKey(key) · serverWrittenKeyRefusal(key) ·
 *   isAiJobRecordKey(key) · isAppDataMapKey(key) · isPackageListKey(key) ·
 *   appMayWriteKey(roles, key, delegatedOwnerWrite?, reservedAllowed?)
 * @usage import { appMayWriteKey } from '../utils/reserved-keys.js';
 * @version-history
 *   2026-12-26 -- The way on for a company's public facts names the company permission (security review portion 79).
 *   2026-12-26 -- The list of the records a package brought (`_pkg:<registered name>`) is reserved
 *     (isPackageListKey; security review portion 72). The lists here are unchanged; the account holder in
 *     person and an agent holding `memory:write-reserved` write it as before.
 *   2026-12-26 -- The approval gate's decision rows and their archive in an organism are service-owned
 *     (isDecisionRecordKey; security review portion 72, F-b74534863d). The lists are unchanged.
 *   2026-12-26 -- An app's data map (`apps.<appId>.datamap`) is refused to a granted app and an incoming
 *     webhook (isAppDataMapKey; security review portion 72, F-e4e4d1d917): it decides who reads the app's
 *     space. The lists are unchanged; the account holder and their agents write it as before.
 *   2026-12-23 -- `commerce.possible.payout.` is service-owned: the seller could write another address into the
 *     record the operator confirms a payout by (security review portion 43, F-3193f2048f).
 *   2026-12-22 -- An AI job's record is refused to an agent, an ecosystem app and a visitor in their own
 *     namespace too (isAiJobRecordKey; security review portion 33, F-c71e16ab30). The lists are unchanged.
 *   2026-12-22 -- The comment of `publish.requests.` says where the records are now; the list is unchanged.
 *   2026-12-22 -- `exchange.offering.`, `exchange.need.` and `exchange.bid.` are reserved, in an agent's own
 *     namespace too (MARKET_KEY_PREFIXES, writtenKeyRefusal, reservedKeyRefusalText): a listing written
 *     past the EXCHANGE sold a product at a price nobody with exchange:write had set (security review
 *     portion 36, F-7e38adabc2). The account holder in person writes and everyone removes as before.
 *   2026-12-17 -- `apptool.iface.` is reserved: the frozen versions of a sold tool, which a contract and
 *     the paywall act on (security review portion 25, F-f3f1bab4ba, F-21bf3e0d18).
 *   2026-12-16 -- `commerce.agent-limits` and `commerce.agent-spend` are service-owned keys, removable by the
 *     account holder in person: an agent with memory:write-as-owner and memory:write-reserved wrote its own
 *     daily money limit past PUT /v1/agents/{name}/purchase-limit's in-person rule (security review portion
 *     18, remark 9). Reads stay open.
 *   2026-12-17 -- `ext.trial.` is reserved: the free-trial counts of a money-priced extension action (services/extension-access/
 *     trial.ts), which the paywall acts on.
 *   2026-12-15 -- `federation.work.` is reserved, for `federation.work.budget`: the person's own daily limit on work from other
 *     servers, which a granted app or agent must not raise (federation phase 5.4).
 *   2026-12-08 -- `workflows.` is service-owned: no memory route writes, restores or deletes a workflow
 *     record, for any principal, the account holder in person included (security review of workflow
 *     pipelines landing L2; a forged definition or run with a workspace scope made the engine act on it).
 *   2026-11-28 -- `commerce.session.` joins OWNER_REMOVABLE_SERVICE_PREFIXES: the account holder in person removes an unfinished checkout of their own; a completed or completing one stays (commerce/session-record.ts; secaudit2026nov26).
 *   2026-11-15 -- The two RESERVED_KEY messages say "No memory route or tool accepts it", not door.
 *   2026-11-04 -- SERVICE_OWNED_KEY_PREFIXES and SERVICE_OWNED_KEYS may only shrink: a new service record
 *     goes to serviceRecords() (codebase analysis 2026-11-03, item B6).
 *   2026-11-02 -- `mcp-capability-consents.` is service-owned: which capabilities of other accounts the
 *     account holder allowed to run a remote MCP tool with their own sign-in (services/mcp-client/
 *     capability-consent.ts; secaudit2026nov02d round 13). A new prefix, so nothing wrote it before.
 *   2026-11-01 -- `datapkg-exchange.` is service-owned: the EXCHANGE sale terms of a data package, written
 *     only by the data package service (services/datapackage-record/sale-terms-record.ts; WP9e). A new prefix.
 *   2026-11-01 -- `company-page-writers.` is service-owned: which writers without company:write the owner
 *     allowed to change a company's page through the file routes (services/company/company-page-key.ts;
 *     secaudit2026oct31w2 round 11). A new prefix, so nothing wrote it through the memory API before.
 *   2026-11-01 -- `dsp.` is service-owned: the Dataspace Protocol negotiations, transfers, archive and
 *     package settings of an owner (services/dataspace/; plan doc-mvwxcas3dom3, D8). An agreement there
 *     names the share it made, so a principal that could write it could forge an agreement. A new prefix.
 *   2026-11-01 -- `app-parties.` and `app-party-data.` are service-owned: the people who registered to an
 *     app, and what each keeps in it (services/app-parties/; plan doc-mvwxcas3dom3, D4).
 *   2026-11-01 -- `party-purchases.` is service-owned: the EXCHANGE purchases of outside parties, one
 *     record per provider per month (services/exchange-party-buy.ts; plan doc-mvwxcas3dom3, D5.4).
 *   2026-11-01 -- `datapkg-freshness-notices` is a service-owned key: the stale notices the owner was
 *     sent (plan doc-mvwxcas3dom3, D6.2).
 *   2026-11-01 -- SERVICE_OWNED_KEYS, exact service-owned keys: `parties`, the owner's outside parties and
 *     their key hashes, and the prefix `party-reads.`, their read log; only services/parties/ writes
 *     either (plan doc-mvwxcas3dom3, D2, D3.5). Both are new, so nothing wrote them through the memory API.
 *   2026-11-01 -- `dataproducts.` is reserved and service-owned: a data product definition, which a
 *     schedule acts on; only services/dataproduct/ writes it (plan doc-mvwxcas3dom3, D9).
 *   2026-10-31 -- `datapkg-audience.` is service-owned: who reads a data package, written only by the data
 *     package service (services/datapackage-record/audience-record.ts; secaudit2026oct31w2 round 10). A new
 *     prefix, so nothing wrote it through the memory API before.
 *   2026-10-31 -- `living-spend-hold.` is service-owned: whether a living document set up by a writer
 *     without ai:use may refresh itself with the owner's AI (services/living-pulse-spend.ts;
 *     secaudit2026oct31w2 round 10). A new prefix, so nothing wrote it through the memory API before.
 *   2026-10-27 -- `commerce.platform-fee.` is service-owned and owner-removable: the operator's fee on
 *     a money sale, which the admin dashboard totals (commerce/platform-fee.ts is its one writer, straight
 *     to storage). An account and its agents wrote one through the memory API and moved the operator's
 *     money figure (secaudit2026oct26, routes/admin.ts:dashboard:any-namespace-platform-fee-records).
 *   2026-10-31 -- `portfolio-read-hold.` is service-owned: whether the owner's welcome page may read
 *     their memory, by the digest of the page (services/portfolio-read-hold.ts; audit H-9). A new
 *     prefix, so nothing wrote it through the memory API before.
 *   v1.31.0 -- 2026-10-26 -- `mcp.tasks.` is service-owned: an MCP task and the tool result it hands
 *     back on tasks/get (services/mcp-tasks.ts; wish-mcp-tasks-laajennus-pitkille-ty-kalukutsuille).
 *   v1.30.0 -- 2026-10-25 -- `agent-device-return.` is service-owned: an existing agent's proven
 *     return on device authorization (services/sign-in/device-return-proof.ts; secaudit2026oct22, lead 2150).
 *   v1.29.0 -- 2026-10-25 -- `identity.verified-name.` is service-owned: the name an identity
 *     verification proved, which the wallet seal compares with (services/account-facts/verified-name.ts;
 *     secaudit2026oct22, lead 3924). A new prefix, so nothing wrote it through the memory API before.
 *   v1.28.0 — 2026-10-25 — `agent-goals.` is reserved and service-owned: the goals service is its one
 *     writer (services/goals/, session cc-jouni-goals).
 *   v1.27.0 — 2026-10-22 — `commerce.hold.`, `commerce.hold-in.` and `commerce.benefit.` are service-owned:
 *     the hold book and the beneficiary book are their writers and read them as fact, and an owner or
 *     agent writing them through a memory route made the hold book call another seller's rail and put a
 *     self-released share in a provider's payout (secaudit2026oct22). The refusal names each
 *     service-owned record and where to read it; it had called every one a classification policy.
 *   v1.26.0 — 2026-10-20 — `contentclass.` joins the list: the content class settings, ontology and
 *     facts, which decide what spends the owner's AI key and what extraction prompts say
 *     (wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   v1.25.0 — 2026-10-18 — `identity.adult.` is service-owned: the verified-adult record, written
 *     only by services/account-facts/adult-assurance.ts (Comicland v3 A-3). `commerce.subscription.` too: a paid
 *     subscription's end date and kept card, written only by commerce/subscriptions.ts (A-5).
 *   v1.24.0 — 2026-10-18 — `publish.requests.` joins the list: a publish request is an instruction the
 *     decision door performs as the owner (plan doc-mvcn6c7e4e5q, V4.3).
 *   v1.23.0 — 2026-10-14 — `commerce.session.` is service-owned: no memory route writes, restores
 *     or deletes an open checkout, for the buyer in person either. Completion charged from a record
 *     the buyer could write (QA audit 2026-10-14, K4).
 *   v1.22.0 — 2026-10-11 — `agent-workplace.` is reserved: where one agent's finished work is
 *     shared, which the node acts on when a task completes. A new key, so nothing wrote it through
 *     the memory API before this.
 *   v1.21.0 — 2026-10-10 — `agents.connectors.` is reserved: the owner's connectors and the orders
 *     that wait for one, which the node resolves a proposal's connector by. A new key, so nothing
 *     wrote it through the memory API before this.
 *   v1.20.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.20.0 — 2026-10-02 — `scope-use.` is a SERVICE-OWNED prefix: the record of the permissions an
 *     agent holding `*` used, which nobody but services/scope-use.ts may write, restore or delete.
 *   v1.19.0 — 2026-09-29 — `classification.policy.` is also a SERVICE-OWNED prefix: no memory route
 *     writes, patches, imports, copies, restores or deletes it for any principal, the account owner
 *     included, and appMayWriteKey refuses it to every role. Only services/classification/
 *     policy-admin.ts writes it, straight to storage (TARGET-082 review, finding 2).
 *   v1.18.0 — 2026-09-29 — `classification.policy.` joins the list: the owner's classification policy.
 *   v1.17.0 — 2026-09-28 — `ai.roles.` joins the list: the owner's AI roles and app role bindings.
 *   v1.16.0 — 2026-09-28 — `ai.providers.`, `ai.apikey.` and `ai.routing.` join the list: the owner's
 *     AI providers, their keys and the routing (System 2 plan, V3).
 *   v1.15.0 — 2026-09-28 — `ai.policy.` joins the list: the owner's model policy (System 2 plan, V2).
 *   v1.14.0 — 2026-09-25 — `workflows.` joins the list: a trigger runs a saved definition on the
 *     authority of the saver it names, and the engine advances a run from its record.
 *   v1.13.0 — 2026-09-25 — `packages.install-requests.` joins the list: an install request is an
 *     instruction the decision door performs as the owner.
 *   v1.12.0 — 2026-09-25 — `notif.` is written only by the node (SERVER_WRITTEN_KEY_PREFIXES). A
 *     notification carries buttons the owner's browser runs with the owner's own session, so a
 *     principal that could write one could make the owner's next click call any door in their name.
 *     Every memory door that refuses `__redirect__` refuses it now, to every principal; notify()
 *     writes it straight to storage. The refusal names the door that does send a notification.
 *   v1.11.0 — 2026-09-24 — A second, stricter kind of reserved key: one the node writes itself and
 *     no memory door accepts from ANY principal, the account owner included. `__redirect__` is the
 *     first: the public agent profile forwards every visitor to the address it names, and the
 *     porting route is its one writer. isReservedServerKey answers for both kinds.
 *   v1.10.0 — 2026-09-19 — `decide.` joins the list: the owner's TypeSafe key and the policy that says
 *     which personal data the decision scrubber may let through (TARGET-080).
 *   v1.9.1 — 2026-09-16 — The `crews.llm.` comment said the runtime publishes its catalogue past this
 *     gate. It did not; the catalogue now lives in the agent's own namespace.
 *   v1.9.0 — 2026-09-13 — `messages.organize.` joins the list: the owner's archive and rules for their
 *     Messages list, which decide what the server shows them.
 *   v1.8.0 — 2026-09-09 — `crews.llm.` joins the list: which model an agent thinks with, and the
 *     provider block behind it, which names the endpoint that agent's runtime will call.
 *   v1.7.0 — 2026-08-31 — `ai.jobs.` joins the list. A job record is an INSTRUCTION the server reads
 *     back: which model, whose key, what prompt, which key to write the answer to. Writing one is
 *     asking this node to spend the owner's money, so it is the same class as `ai-usage.` one step
 *     earlier in the same path. Cost of adding it, measured rather than assumed: nothing writes the
 *     prefix through the memory API, and the service writes it server-side without this gate.
 *   v1.6.0 — 2026-08-29 — `audit.` joins the list: the per-app audit log a granted app must not rewrite.
 *   v1.5.0 — 2026-08-24 — `signals.` joins the list. `signals.stream.*` is what an UNAUTHENTICATED
 *     public door reads before it agrees to write into this owner's namespace: it decides whether
 *     the stream exists, whether it is on, and whether per-recipient detail is kept. A granted app
 *     that could forge one could switch on collection the owner never asked for, or turn off the
 *     one they rely on. Cost of adding it, measured rather than assumed: nothing writes this prefix
 *     today (it is new), and the legitimate writer is the owner-side route in routes/signals.ts,
 *     which never passes through this gate — the shape this file already names as the safe one.
 *   v1.4.0 — 2026-08-16 — `chat.` joins the list. A conversation is what the person said and what
 *     the agent did on their behalf, and an app-grant token that could append to one could put
 *     words in either mouth — including instructions the next turn would read as the person's own.
 *   v1.3.0 — 2026-08-11 — `finance.` and `commerce.` join the list (August 2026 audit H-6, H-23).
 *     Both became server-trusted after the list was written and neither was added.
 *     `finance.accountants` is the CROSS-OWNER authorization list for the whole finance area:
 *     services/finance/accountant-access.ts hands another owner the invoices, vouchers, VAT report,
 *     P&L and the CSV / Finvoice exports on the strength of that record's contents alone, so an app
 *     that appended itself read the books. `commerce.psp` holds the seller's payout address, Stripe
 *     secret and webhook secret, read as fact by commerce/x402.ts and
 *     commerce/sellable-resolvers.ts.
 *     The prefixes are deliberately BROAD rather than the two exact keys: `commerce.order.*`,
 *     `commerce.hold.*`, `commerce.payable.*` and `commerce.benefit.*` are the money ledger the
 *     books read back as fact, and a forged entry there is the same class of lie as a forged payout
 *     address. Nothing legitimate writes either prefix through the memory API — the owner routes
 *     and the settlement code call storage directly, and the agent-facing door is the commerce MCP
 *     tools, which go through services/memory-write.ts and are gated on `commerce:psp` /
 *     `commerce:sell` instead.
 *   v1.1.0 — 2026-08-08 — The gate keys off the TARGET namespace, not only the role: an agent with
 *     `memory:write-as-owner` reaches the same keys an app grant does, and would otherwise have
 *     bypassed a guard written for that exact attack.
 *   v1.2.0 — 2026-08-08 — `reservedAllowed`: the owner may hand even the reserved keys to one named
 *     agent (`memory:write-reserved`), for an agent that administers the account. Deliberately NOT
 *     in the '*' bundle: '*' is one click in the UI and nobody picking it is deciding that an agent
 *     may redirect a decrypted AI key.
 *   v1.0.0 — 2026-07-10 — Created to close the app-grant reserved-key write hole (the C-2 class:
 *     OpenRouter key exfiltration via openrouter.settings.baseUrl, ai-usage budget-cap reset, and
 *     profile/directory poisoning — all via a granted app's memory:write into the owner namespace).
 */

import { isOwnerInPerson } from './gaii.js';
import { WRITE_RESERVED_SCOPE } from './scope-coverage.js';

/**
 * Owner-namespace key prefixes the server reads and trusts for behavior — never app-writable.
 *
 * The test for membership is not "is this sensitive" but **"does the server change what it DOES
 * because of what it finds here"**: the URL a decrypted AI key is posted to, the spend cap it
 * checks before billing, the directory entry it publishes, the list it consults before showing one
 * owner's books to another, the address it pays out to. User data the server only hands back
 * belongs nowhere near this list, because every prefix here costs a granted app a capability.
 *
 * Adding one is a behaviour change for principals that already exist. Measure it first: a prefix
 * refuses role 'app' and delegated owner writes on every memory door, so anything that legitimately
 * writes it through the memory API stops. The safe shapes are an owner-only route or a server-side
 * write that never passes through this gate, which is what the openrouter, finance and commerce
 * keys all use.
 */
export const RESERVED_OWNER_KEY_PREFIXES = [
  'openrouter.', 'ai-usage.', 'profile.', 'finance.', 'commerce.', 'chat.', 'signals.',
  // 2026-08-30: `notifications.settings` is what the owner decided about their own notifications
  // (services/notifications/settings.ts). notify() reads it to drop a muted sender's notification
  // before it is written, so an app that could write it could silence the security and budget
  // notifications about itself. The owner's route (PUT /v1/notifications/settings) is the one
  // legitimate writer. The prefix is broad on purpose: the extension bell list that used to live
  // under `notifications.<owner>` is gone (2026-08-30), so nothing legitimate writes this prefix
  // through the memory API any more.
  'notifications.',
  // `audit.apps.<filename>` is the per-app audit log (services/app-audit/audit.ts): what the owner shows
  // when asked what was in force on a given day. Only the service writes it, server-side; a
  // granted app or a delegated agent must not be able to erase or forge the record of its own
  // changes. Measured 2026-08-29: nothing wrote an `audit.*` key through the memory API.
  'audit.',
  // 2026-09-02: `agents.proposals.<id>` is a proposed AGENT waiting for the owner
  // (services/agent/proposals.ts), and the approve route ACTS on it: it reads the scopes, the mode
  // and the run mode out of that record and creates a principal carrying them. The proposer's
  // scope ceiling is checked when the proposal is WRITTEN, so a granted app that could write the
  // key directly would skip the ceiling entirely -- forge a proposal carrying any scopes it liked,
  // and the owner approving a name and a purpose would mint it. Only the propose route writes this
  // prefix; the owner reads and settles through the agent-proposals routes.
  'agents.proposals.',
  // 2026-10-10: `agents.connectors.registry` is the owner's connectors and the orders that wait for one
  // (services/connector/registry.ts). The node ACTS on it: a proposal's `connector` is resolved to
  // an install id by the names in this record, and an agent that is waiting is offered only to the
  // connector the record names for it. A granted app that could write the key could rename a
  // machine, or point an approved agent's order at another machine, so the agent's key would be
  // minted where the owner did not choose. Only the registry writes it, server-side; the owner
  // renames and forgets through /v1/agents/v2/connectors.
  'agents.connectors.',
  // 2026-10-11: `agent-workplace.<name>` says which workspace one agent's finished work is shared
  // with (services/agent/workplace.ts). The node ACTS on it: when a task of that agent completes,
  // the task's result records change from private to readable by that workspace's members. A
  // granted app that could write the key could point an agent's results at a workspace of its
  // choosing, and the owner's private results would be shared without the owner deciding it. Only
  // the workplace service writes it, server-side, after checking that the owner is a member of the
  // organism; the owner sets and clears it through /v1/agents/{name}/workplace. Also in
  // SERVICE_OWNED_KEY_PREFIXES below, so no memory route writes, restores or deletes it for anyone.
  'agent-workplace.',
  // 2026-10-25: `agent-goals.<id>` is an agent goal (services/goals/). The node ACTS on it: a work in it
  // becomes a task for whichever agent takes it, a reaction in it starts the next work, and its
  // coordinator is woken by it. A granted app or an agent that could write the key could hand itself
  // work, skip the chain limit or mark a person's approval given. Only the goals service writes it,
  // server-side; everyone reads and changes goals through /v1/goals and the aimeat_goal_* tools.
  'agent-goals.',
  // `ai.jobs.<id>` is a live AI job and `ai.jobs.log.<day>` is the record of what the finished ones
  // cost. Both are read by the server as fact: a job record says which model to call, whose key
  // pays, what prompt to send and which key to write the answer to. A granted app that could write
  // one could enqueue spending the owner never asked for, or rewrite the record of what it already
  // spent — the same reasoning that put `ai-usage.` on this list, one step earlier in the same path.
  // Measured 2026-08-31: nothing writes this prefix through the memory API. The legitimate writer is
  // services/ai-jobs/, server-side, which never passes through this gate.
  'ai.jobs.',
  // 2026-10-20: `contentclass.` holds the content class pipeline's records (services/content/):
  // `contentclass.settings` decides which steps call an AI model on the owner's key when content
  // arrives, `contentclass.ontology` holds the classes and properties the extraction prompts are
  // built from, and `contentclass.facts.<nn>` what was read. The `ai.jobs.` reasoning: a granted app
  // that could write the settings could start spending the owner never turned on, and one that
  // could write the ontology could approve its own class into every later extraction. The owner's
  // own routes (/v1/content/settings, /v1/content/classes) and the pipeline write it server-side.
  // A new prefix, so nothing wrote it through the memory API before this.
  'contentclass.',
  // 2026-09-09: `crews.llm.<agent>` and `crews.llm.default` say WHICH MODEL an agent thinks with,
  // and a `model` choice carries the provider block whole — including `base_url`, the endpoint the
  // agent's own runtime will then talk to, and `api_key_env`, the name of the variable it reads a
  // key from. A granted app that could write one could point every one of the owner's agents at an
  // endpoint of its choosing and have them read the key meant for somebody else's. That is the
  // `openrouter.` reasoning exactly, one layer out: the same class of record, on a machine this
  // node does not own. The legitimate writers are the owner's own routes
  // (PUT /v1/agents/:name/crew/llm, PUT /v1/agents/llm-default), which do not pass through this gate.
  // `crews.llm.catalog` is NOT written here: the runtime publishes it into the agent's OWN namespace
  // (services/crews/menu.ts), where this gate does not apply and no reserved grant is needed. An
  // agent writing into the owner's namespace does pass this gate, and memory:write-reserved would
  // hand it openrouter.settings and commerce.psp too. The prefix still covers the key here, so
  // nobody forges a catalogue in the owner's namespace; nothing reads it there. `crews.registry.` and
  // `crews.runtime.` stay OFF the list deliberately: a definition is checked by the runtime that
  // will run it, and misdirectedCrewKey already refuses one written into the wrong namespace.
  'crews.llm.',
  // 2026-09-13: `messages.organize.settings` is what the owner decided about their own Messages list
  // (services/inbox-organize/record.ts): which conversations are archived, the rules that archive or
  // fold, whether their agents' traffic archives itself. The server composes the list with it, so it
  // decides what the owner is SHOWN: an app that could write it could archive the message warning
  // the owner about that app. The owner's route and `messages:organize-as-owner` are the doors.
  // `messages.organize.` rather than `messages.`, because nothing else under that word is
  // server-trusted. Measured 2026-09-13: nothing wrote this prefix through the memory API; it is new.
  'messages.organize.',
  // 2026-09-19: `decide.apikey` is the owner's own TypeSafe key and `decide.policy` is which classes
  // of their personal data may leave the node unscrubbed for a decision (services/decide/). The
  // first is the `openrouter.apikey` case exactly: an app that could write it could swap in a key it
  // controls and read every state the owner sends. The second is worse, because it is the switch the
  // scrubber obeys: an app that could write it could turn off the cleaning of its own traffic. The
  // owner's routes (PUT /v1/ai/decide/settings) are the writers. New prefix, nothing wrote it before.
  'decide.',
  // 2026-09-25: `packages.install-requests.<id>` is an install an agent or an app asked for and could
  // not do alone (services/packages/install/internal/package-install-request-store.ts), and the decision door ACTS on it: it
  // reads the package, the version, the options and the requester out of that record and installs
  // them as the owner. The words the requester lacked are written into the record when it is filed,
  // so a principal that could write the key directly could forge a request naming any package, any
  // migration content and nothing missing, and an agent of the owner approving from a chat would be
  // judged against the forgery. Only the filing path writes this prefix, server-side; the owner and
  // their agents settle it through /v1/package-install-requests. New prefix, nothing wrote it before.
  'packages.install-requests.',
  // 2026-10-18: `publish.requests.<id>` is a request to make something public that an agent or an
  // app could not make alone (services/publish-requests/store.ts), and the decision door ACTS on it:
  // it reads the target and the change out of the record and makes the target public as the owner.
  // A principal that could write the key could forge a request naming any of the owner's records,
  // and an agent of the owner approving from a chat would be judged against the forgery. Only the
  // filing path writes this prefix, server-side (plan doc-mvcn6c7e4e5q, V4.3). New prefix.
  // 2026-12-22: the records are in the accounts' service namespaces (publish-requests/records.ts), where
  // the owner in person does not write either. The prefix stays reserved until that move has run.
  'publish.requests.',
  // 2026-09-25: `workflows.def.<id>` is a workflow definition and `workflows.run.<id>.<runId>` a run's
  // record. A trigger runs the saved definition on the authority of the principal it names as its
  // saver (`savedBy`, services/workflow-authority/trigger-authority.ts), and the engine advances a run in flight
  // from its record, pinned definition included. Written past the workflow doors, either would name
  // its own saver and its own steps. The writers are the workflow service and its routes, straight to
  // storage; nothing in the source, the browser libraries or the Python package writes this prefix
  // through the memory API (searched 2026-09-25). A step key under it is refused as well
  // (services/workflow/store.ts reservedStepKeys), so no step writes a definition either.
  // 2026-12-08: service-owned as well (SERVICE_OWNED_KEY_PREFIXES), the owner in person included.
  'workflows.',
  // 2026-09-28: `ai.policy.`, the owner's model policy (`ai.policy.models`) (System 2 AI layer,
  // docs/internal/llmproviderintegrations/05): which models every AI call of this owner may use. An
  // app that could write it could loosen the quality rule the owner set on it. The owner's route
  // (PUT /v1/ai/policy) and the propose-and-confirm tool are the writers. By name rather than `ai.`
  // as a whole: an app's own `ai.summary` is user data (the `ai.jobs.` entry above says why), so
  // each server-read record of the AI layer joins here by its own prefix, as it arrives. Searched
  // 2026-09-28: nothing writes `ai.policy.` through the memory API; it is new.
  'ai.policy.',
  // 2026-09-28: the provider layer of System 2 (plan 04 and 11), each by its own prefix for the same
  // reason. `ai.providers.` says where the owner's AI calls go and with which model: an app that
  // could write one could point the owner's key at its own address. `ai.apikey.` holds the keys
  // (also on the credential list, services/secret/records.ts). `ai.routing.` holds which provider
  // answers first and whether a fallback may send data off this machine. The owner's routes
  // (/v1/ai/providers, /v1/ai/routing) and the propose-and-confirm tool are the writers. Searched
  // 2026-09-28: nothing writes any of the three through the memory API; they are new.
  'ai.providers.',
  'ai.apikey.',
  'ai.routing.',
  // 2026-09-28: the AI roles (services/ai/roles.ts). `ai.roles.owner` says which providers a role
  // runs on and which app role is bound to it: an app that could write it could bind its own role, the
  // approval the owner gives. `ai.roles.used` and `ai.roles.requests` are the node's notes. The route
  // (/v1/ai/roles) and the propose-and-confirm tool are the writers. Searched 2026-09-28: new.
  'ai.roles.',
  // 2026-09-29: the owner's classification policy (TARGET-082, services/classification/).
  // `classification.policy.owner` says whether classification is on for this owner's content, and
  // (from V2) which labels and rules the owner adds. An app or agent that could write it could switch
  // the owner's classification off or loosen it, which only the owner in person may do. The
  // classification service is the writer. By this narrow prefix rather than `classification.` as a
  // whole, so an app's own `classification.*` data stays user data. Searched 2026-09-29: new.
  'classification.policy.',
  // 2026-11-01: `dataproducts.<name>` is a data product definition (services/dataproduct/). The node
  // ACTS on it: a schedule of kind dataproduct fires as its maker and reads every source the record
  // names, an extension action among them, and publishes the result at the audience it names. A
  // granted app or an agent that could write the record could point the owner's schedule at an
  // extension it may not invoke. Only the data product service writes it, after reading every source
  // as the caller; everyone reads and changes it through /v1/dataproducts and aimeat_dataproduct.
  'dataproducts.',
  // 2026-12-15: `federation.work.budget` (the prefix `federation.work.`) is the most morsels a person lets their agents spend on work
  // from other servers in one day (services/federation/work/requester.ts). The node ACTS on it: a
  // request past it is refused. An app or agent that could write it could raise the limit set on its
  // own spending. The person writes it in person, or an agent they granted memory:write-reserved.
  // Searched 2026-12-15: new.
  'federation.work.',
  // 2026-12-17: `ext.trial.<extension>.<action>` counts the free trial calls of a money-priced action
  // (services/extension-access/trial.ts), kept in its holder's memory so it goes with the account. The
  // paywall ACTS on it: a call is free while the count allows. An app or agent the holder granted
  // memory:write could otherwise reset it and hand out more free calls than the manifest promises.
  // Searched 2026-12-17: new.
  'ext.trial.',
  // 2026-12-17: `apptool.iface.<hash>.v<n>` is a frozen version of a tool an owner sells, and `.latest`
  // its pointer (services/app-record/tool-interfaces.ts). The node ACTS on it: a contract that pins a version
  // runs that version's binding, and the paywall accepts an internal pass whose action a frozen version
  // binds. An app or agent the owner granted memory:write could otherwise rewrite a version a contract
  // pinned, or plant one that binds a dearer action (security review portion 25, F-f3f1bab4ba,
  // F-21bf3e0d18). Only ensureInterfaceVersion writes it, straight to storage. Searched 2026-12-17:
  // nothing writes it through the memory API.
  'apptool.iface.',
  // 2026-12-22: the EXCHANGE market records (services/exchange/market.ts): a listing, a need, a bid. The
  // node ACTS on them: accepting a listing makes a contract at the price it states, and accepting a bid
  // makes one for the need. A principal that wrote one through a memory route listed the owner's product
  // at a price of its own without exchange:write (security review portion 36, F-7e38adabc2). The EXCHANGE
  // routes and tools are the writers. Stricter than the rest of this list and looser at one point: an
  // agent does not write one in its own namespace either (MARKET_KEY_PREFIXES below), and removing one
  // stays with whoever may remove a memory record, which is how a listing leaves the public list.
  'exchange.offering.',
  'exchange.need.',
  'exchange.bid.',
] as const;

/**
 * The market records again, for the one rule the other reserved prefixes do not have: a listing in an
 * AGENT's own namespace sells in its owner's name too, so no namespace is free of the rule. Written by the
 * EXCHANGE service, by the account holder in person, and by an agent the owner gave
 * `memory:write-reserved`.
 */
export const MARKET_KEY_PREFIXES: readonly string[] = ['exchange.offering.', 'exchange.need.', 'exchange.bid.'];

/** True iff `key` is an EXCHANGE listing, need or bid. */
export function isMarketKey(key: unknown): boolean {
  return typeof key === 'string' && MARKET_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Keys the node writes itself and no memory door accepts from any principal: not an app, not an
 * agent in its own namespace, and not the account owner either.
 *
 * The reserved prefixes above stop a DELEGATED write, because what they hold is the owner's to set:
 * the owner writing their own AI settings is the point of those keys. A key here is different in
 * both halves. The server reads it in every namespace, so an agent writing into its own is as
 * dangerous as an app writing into the owner's; and nobody sets it by hand, because it records an
 * act the node performed. The door that performs the act writes it, and every memory door refuses it.
 *
 * `__redirect__` (2026-09-24) is where a ported agent went. The unauthenticated GET /v1/agents/:gaii
 * reads it when no agent lives at that address and forwards the visitor there, so it is an
 * instruction to everyone who looks the address up. Its one writer is the porting route
 * (routes/agents/management.ts), straight to storage. An exact key, not a prefix, which is why it is
 * not in the list above, whose every entry ends in a dot.
 */
export const SERVER_WRITTEN_KEYS: readonly string[] = ['__redirect__'];

/**
 * Key prefixes the node writes itself, under the same rule as SERVER_WRITTEN_KEYS: no memory door
 * accepts a key under one of them, from any principal, the account owner included.
 *
 * `notif.` (2026-09-25) is the owner's notification inbox (services/notify.ts). A notification can
 * carry buttons, and the owner's browser runs an `api` button with the owner's own session: the bell,
 * the Notifications page and a push click all do. So whoever writes the record chooses which door the
 * owner's next click calls, and in their name. notify() is the one writer, straight to storage; POST
 * /v1/notifications is how an app, an agent or the owner sends one, and it takes no buttons. The
 * owner still reads, marks and clears the inbox through /v1/notifications, and still deletes a record.
 */
export const SERVER_WRITTEN_KEY_PREFIXES: readonly string[] = ['notif.'];

/**
 * Key prefixes one named service owns outright: no memory route writes them, and no memory route
 * DELETES or RESTORES them either, for any principal, the account owner and an operator included.
 * A `notif.` record is the owner's to clear; a key here is not, because removing it is as much a
 * change of what the server does as writing it.
 *
 * `classification.policy.` (2026-09-29, TARGET-082 review finding 2) holds the owner's, an
 * organism's and the node's classification policy: the switch, the labels, the rules, the history
 * and the AI's waiting proposal. Written past the service, an owner PAT, an agent or a granted app
 * could turn classification off or loosen it without the proposal a person must accept, and a
 * delete through the bin did the same by removing the record. services/classification/policy-admin.ts
 * is the one writer, straight to storage. It stays in RESERVED_OWNER_KEY_PREFIXES as well, so every
 * list that asks "is this reserved" still answers yes.
 *
 * `scope-use.` (2026-10-02) is the record of which permissions each of the owner's agents holding `*`
 * actually used (services/scope/use.ts). The narrowing the owner accepts with one press is built
 * from it, and it decides when `*` starts to hold an agent's tasks. An agent that could write it could
 * forge its own history: claim it used everything, or nothing. services/scope/use.ts is the one
 * writer, straight to storage.
 *
 * `agent-workplace.` (2026-10-11) says which workspace one agent's finished work is shared with
 * (services/agent/workplace.ts). The node acts on it when a task completes, by making the task's
 * private result readable to that workspace's members. Its one writer checks that the owner is an
 * active member of the organism and that the workspace exists; a record written past it, by an
 * owner PAT, an agent or a granted app, would skip both. The owner sets and clears it through
 * /v1/agents/{name}/workplace.
 *
 * `commerce.session.` (2026-10-14, QA audit K4) is an open checkout: its line items, quoted prices
 * and status. Completion charges the buyer from it. The buyer's own session wrote it through the
 * memory routes, because an owner in person passes the reserved-prefix rule, so a buyer could change
 * what completion charged. The checkout services (commerce/session-service.ts and
 * commerce/ucp-guest-checkout.ts) are its writers, straight to storage, and the buyer reads and
 * changes a session through /v1/commerce/checkout-sessions.
 *
 * `identity.adult.` (2026-10-18, Comicland v3 A-3) says the account holder is a verified adult, by
 * which method and when. Apps and extensions decide what adult content to show from it, so a
 * principal that could write it could unlock that content for a child. services/account-facts/adult-assurance.ts is
 * its one writer, straight to storage, after an EUDI wallet, a bank identification or a credit card.
 *
 * `identity.verified-name.` (2026-10-25, secaudit2026oct22 lead 3924) is the name an identity
 * verification proved. A wallet signature is sealed as the account holder only when the certificate
 * names this name, so a principal that could write it could have the node vouch that another
 * person's signature is theirs. services/account-facts/verified-name.ts is its one writer, straight to storage,
 * from the verification routes. A new prefix: nothing wrote it through the memory API before this.
 *
 * `agent-device-return.` (2026-10-25, secaudit2026oct22 lead 2150) marks a device-authorization
 * request as an existing agent's proven return (a signature by its current key). The consent card
 * offers the plain "keep its access" from it, so a principal that could write it could pass a
 * stranger's takeover off as the agent coming back. services/sign-in/device-return-proof.ts is its one
 * writer. A new prefix: nothing wrote it through the memory API before this.
 *
 * `mcp.tasks.` (2026-10-26) is an MCP task: a tool call that answered with a handle, and the result
 * the node hands back on tasks/get as that call's own result. A principal that could write it, such as
 * an app granted the owner's memory, could put words into the owner's AI as a tool result.
 * services/mcp/tasks.ts is its one writer, straight to storage. A new prefix: nothing wrote it
 * through the memory API before this.
 *
 * `commerce.subscription.` (2026-10-18, Comicland v3 A-5) is a subscription the buyer paid for: its end
 * date, which an extension reads as the right to the subscribed content, and the kept card a renewal
 * charges. A principal that could write it could give itself any period for free.
 * commerce/subscriptions.ts is its one writer; the buyer cancels through /v1/commerce/subscriptions.
 *
 * `commerce.hold.`, `commerce.hold-in.` and `commerce.benefit.` (2026-10-22, secaudit2026oct22) are the
 * payment holds and the beneficiary shares. commerce/hold-book.ts reads a hold as fact about which
 * seller's rail to call and which two namespaces to write, and commerce/beneficiary-book.ts and
 * beneficiary-payout.ts read a share's status and amount as what a provider owes. A record written
 * through a memory route made the hold book call another seller's rail and put a self-released share
 * into a provider's payout. The two books are their writers, straight to storage; people read them
 * through /v1/commerce/holds and /v1/commerce/beneficiary.
 *
 * `commerce.possible.payout.` (2026-12-23, security review portion 43, F-3193f2048f, an exception to the
 * rule below by the lead's instruction) is a payout to a beneficiary whose settlement did not answer. The
 * operator reads the recorded address and transfer in it and marks the payout as arrived, which pays the
 * seller's debt, so a seller who could write it confirmed their own debt with a transfer to any address.
 * commerce/beneficiary-payout-hold.ts is its one writer. It stays under the seller's own name, where the
 * open ones are; the seller reads it, and still removes one of their own.
 *
 * `commerce.platform-fee.` (2026-10-27, secaudit2026oct26) is the operator's fee on a money sale, a
 * receivable the admin dashboard totals per currency. commerce/platform-fee.ts is its one writer,
 * straight to storage; a record any account or agent wrote through a memory route raised, lowered or
 * broke the operator's figure. The account holder in person still removes one of their own.
 *
 * `datapkg-audience.` (2026-10-31, secaudit2026oct31w2 round 10) is who reads a data package and each
 * of its versions (services/datapackage-record/audience-record.ts). The package reads decide on it, in place
 * of the `latest.json` pointer and the descriptor tag, which the generic storage routes write. The
 * service's writeLatest is its one writer, straight to storage. A new prefix: nothing wrote it through
 * the memory API before this.
 *
 * `datapkg-exchange.` (2026-11-01, WP9e) is the EXCHANGE sale terms of a data package
 * (services/datapackage-record/sale-terms-record.ts): the price, the model and the usage terms a buyer signs
 * under. They lived on the `latest.json` pointer, which an app with storage:write rewrites. The
 * service's setPackageExchange is its one writer, straight to storage; a new prefix, so nothing wrote it
 * through the memory API before this.
 *
 * `workflows.` (2026-12-08, security review of workflow pipelines landing L2) is every record of the
 * workflow service: a definition (`workflows.def.<id>`), a run not yet moved to the run table
 * (`workflows.run.<id>.<runId>`), the run summaries, consents, indexes and refusals. It was reserved
 * (RESERVED_OWNER_KEY_PREFIXES) since 2026-09-25, which stops an app grant and a delegated agent and
 * lets the account holder in person and an agent with memory:write-reserved through. A definition or a
 * run written that way names its own workspace scope, saver and steps, and the engine acted on it: it
 * dispatched steps to the members who had allowed the published step, and wrote the run's row into the
 * workspace, under the writer's name. The workflow service and its routes are the writers, straight to
 * storage; people save, publish, run, restore and delete through /v1/workflows and the aimeat_workflow_*
 * tools. Searched 2026-12-08: no route, MCP tool, browser library, the Python package or an import path
 * writes the prefix through the memory API. An exception to the rule below, by the lead's instruction of
 * 2026-12-08: the records cannot move to the service namespace in this landing, because the engine and
 * the move of runs to their table (services/workflow/run-table-move.ts) read them where they are.
 *
 * THE LIST MAY ONLY SHRINK (2026-11-04, codebase analysis 2026-11-03 item B6). A new record that one
 * service keeps for an account goes into that account's service namespace through serviceRecords()
 * (services/service-records.ts), where no memory route reaches it, so it needs no entry here.
 * check:trusted-keys refuses a new entry against security/service-owned-records.json. None of the
 * entries above moved there: the account holder reads each of them today through GET /v1/memory,
 * GET /v1/memory/:key and the exports, and no memory route reads the service namespace.
 */
export const SERVICE_OWNED_KEY_PREFIXES: readonly string[] = ['classification.policy.', 'scope-use.', 'agent-workplace.', 'agent-goals.', 'commerce.session.', 'identity.adult.', 'commerce.subscription.', 'commerce.hold.', 'commerce.hold-in.', 'commerce.benefit.', 'commerce.possible.payout.', 'identity.verified-name.', 'agent-device-return.', 'mcp.tasks.', 'commerce.platform-fee.', 'portfolio-read-hold.', 'datapkg-audience.', 'datapkg-exchange.', 'living-spend-hold.', 'company-page-writers.', 'mcp-capability-consents.', 'dataproducts.', 'party-reads.', 'party-purchases.', 'app-parties.', 'app-party-data.', 'dsp.', 'workflows.'];

/**
 * Exact keys one named service owns, under the same rule as SERVICE_OWNED_KEY_PREFIXES: no memory route
 * writes, deletes or restores them, for any principal.
 *
 * `parties` (2026-11-01, plan doc-mvwxcas3dom3 D2) is the owner's outside parties and the SHA-256 of
 * each party's keys (services/parties/). Every party read compares a presented key with it, so a
 * principal that could write it could give itself a key to every share the owner made. The party
 * service writes it, on its version; people read and change it through /v1/parties and aimeat_party.
 * Its sibling `party-reads.<yyyy-mm>`, the read log, is a prefix above: a principal that could write it
 * could erase the record of who read the owner's data. An exact key rather than a prefix because the
 * collection is one record (lead decision L3), and `parties.x` is an ordinary key.
 *
 * `datapkg-freshness-notices` (2026-11-01, plan doc-mvwxcas3dom3 D6.2) is which stale data packages the
 * owner was told about (services/datapackage/freshness-sweep.ts). A principal that could write it could
 * keep the owner from hearing that a package went stale. A new key: nothing wrote it before.
 *
 * `commerce.agent-limits` and `commerce.agent-spend` (2026-12-16, security review portion 18, remark 9)
 * are each agent's daily money limit and what it spent today (commerce/agent-purchase-limit.ts), which
 * the checkout and the hold read before money moves. The limit is the owner's to set in person (PUT
 * /v1/agents/{name}/purchase-limit), and both sat under the reserved `commerce.` prefix only, so an
 * agent holding memory:write-as-owner and memory:write-reserved raised its own limit, or reset today's
 * spending, through a memory route. The service writes them straight to storage; every principal still
 * reads them through the memory routes (the commerce handbook sends an agent there), and the account
 * holder in person may still delete them (OWNER_REMOVABLE_SERVICE_PREFIXES), as before.
 */
export const SERVICE_OWNED_KEYS: readonly string[] = ['parties', 'datapkg-freshness-notices', 'commerce.agent-limits', 'commerce.agent-spend'];

/** Where each service-owned record is read and changed instead of a memory route. */
const SERVICE_OWNED_WAY: ReadonlyArray<readonly [string, string]> = [
  ['classification.policy.', 'a classification policy, and only the classification service writes or removes it. Read and change it with GET and PUT /v1/classification/policy or the aimeat_classification MCP tool.'],
  ['commerce.hold.', 'a payment hold, and only the hold service writes it. Read holds with GET /v1/commerce/holds.'],
  ['commerce.hold-in.', 'a payment hold, and only the hold service writes it. Read holds with GET /v1/commerce/holds?side=seller.'],
  ['commerce.benefit.', 'a beneficiary share, and only the beneficiary service writes it. Read shares with GET /v1/commerce/beneficiary/obligations or /v1/commerce/beneficiary/earnings.'],
  ['commerce.possible.payout.', 'a payout to a beneficiary whose settlement did not answer, and only the beneficiary service writes it. When the transfer did not arrive, send possible_payment_not_arrived to POST /v1/commerce/beneficiary/payout or the aimeat_commerce_beneficiary_payout MCP tool.'],
  ['commerce.session.', 'an open checkout, and only the checkout service writes it. Use /v1/commerce/checkout-sessions.'],
  ['commerce.subscription.', 'a subscription, and only the subscription service writes it. Use /v1/commerce/subscriptions.'],
  ['identity.adult.', 'an adult verification, and only the verification service writes it.'],
  ['identity.verified-name.', 'the name an identity verification proved, and only the verification service writes it.'],
  ['agent-workplace.', 'an agent\'s workplace, set through /v1/agents/{name}/workplace.'],
  ['agent-goals.', 'an agent goal, and only the goals service writes it. Read and change goals with /v1/goals or the aimeat_goal_set, aimeat_goal_get, aimeat_goal_work and aimeat_goal_answer MCP tools.'],
  ['scope-use.', 'a record of permission use, and only the node writes it.'],
  ['agent-device-return.', 'the mark that an agent proved it is coming back, and only the device authorization writes it.'],
  ['mcp.tasks.', 'an MCP task, and only the MCP server writes it. Read it with tasks/get over MCP 2026-07-28.'],
  ['commerce.platform-fee.', 'the operator\'s fee on a money sale, and only the checkout writes it. The operator reads the totals on GET /v1/admin/dashboard.'],
  ['dataproducts.', 'a data product definition, and only the data product service writes it. Read and change it with /v1/dataproducts/{name} or the aimeat_dataproduct MCP tool.'],
  ['app-parties.', 'the people who registered to one of your apps and its signup setting, and only the app party service writes it. Read them with GET /v1/apps/{owner}/{app}/parties.'],
  ['app-party-data.', 'what a person registered to one of your apps keeps in it, and only the app party service writes it. The app reads and writes it with /v1/apps/{owner}/{app}/party-data/{key}.'],
  ['dsp.', 'a Dataspace Protocol negotiation, transfer or setting of your data packages, and only the dataspace service writes it. Read them with GET /v1/dataspace/negotiations or the aimeat_dataspace MCP tool.'],
  ['party-purchases.','the EXCHANGE purchases outside parties made of your data packages, and only the purchase service writes it. Read them with GET /v1/exchange/offerings/{id}/consumers.'],
  ['party-reads.', 'the read log of your outside parties, and only the party service writes it. Read it with GET /v1/parties/{name}/reads or the aimeat_party MCP tool (action reads).'],
  ['parties', 'your outside parties and their keys, and only the party service writes it. Read and change them with /v1/parties or the aimeat_party MCP tool.'],
  ['datapkg-freshness-notices', 'which of your data packages you were told are out of date, and only the node writes it. Read a package\'s freshness with GET /v1/datapackages/{owner}/{name}.'],
  ['commerce.agent-limits', 'the daily money limits of your agents, and only the purchase limit service writes it. The owner sets a limit, signed in themselves, with PUT /v1/agents/{name}/purchase-limit; read it with GET /v1/agents/{name}/purchase-limit.'],
  ['commerce.agent-spend', 'what your agents spent today, and only the checkout and the hold write it. Read it with GET /v1/agents/{name}/purchase-limit.'],
  ['portfolio-read-hold.', 'whether your welcome page may read your memory, and only the node writes it. You allow a page with the request it files, on GET /v1/publish-requests or the aimeat_publish_requests MCP tool.'],
  ['datapkg-audience.', 'who reads a data package, and only the data package service writes it. Publish with POST /v1/datapackages or the aimeat_datapackage_publish MCP tool, which takes the visibility.'],
  ['datapkg-exchange.', 'the EXCHANGE sale terms of a data package, and only the data package service writes it. Set them with PUT /v1/datapackages/{owner}/{name}/exchange or the aimeat_datapackage_sell MCP tool.'],
  ['living-spend-hold.', 'whether a living document may refresh itself with your AI, and only the node writes it. You allow it with the request it files, on GET /v1/publish-requests or the aimeat_publish_requests MCP tool.'],
  ['company-page-writers.', 'which apps and agents may change your company\'s page and its public facts through the file and memory routes, and only the node writes it. You allow one with the request it files, on GET /v1/publish-requests or the aimeat_publish_requests MCP tool.'],
  ['mcp-capability-consents.', 'which capabilities of other accounts may run a tool with your own sign-in at a shared MCP server, and only the node writes it. You allow one with the request it files, on GET /v1/publish-requests or the aimeat_publish_requests MCP tool.'],
  ['workflows.', 'a record of the workflow service (a definition, a run, its history or a consent), and only the workflow service writes it. Save, publish, run, restore and delete a workflow with /v1/workflows or the aimeat_workflow_* MCP tools.'],
];

/**
 * Service-owned ledgers the account holder in person may still DELETE from their own namespace, as
 * they could before these prefixes were service-owned (secaudit2026oct22): the books never remove a
 * finished hold or share, and every one counts toward the key limit. Removing one's own record harms
 * nobody else; writing and restoring one stays refused to everyone, which is what closed the hole.
 *
 * `commerce.session.` (2026-11-28, secaudit2026nov26) is removable only while the checkout is
 * unfinished (open, cancelled, expired): the delete code paths ask the stored status through
 * commerce/session-record.ts prepareSessionRemoval, which refuses a completed session (the buyer's
 * purchase record) and one being completed, and cancels an open one before it is removed.
 *
 * `commerce.agent-limits` and `commerce.agent-spend` (2026-12-16) the account holder in person deleted
 * before they were service-owned, so they still may: without the limits record no agent spends money.
 *
 * `commerce.possible.payout.` (2026-12-23) the account holder may delete as before: the entries it covers
 * carry the payout's claim, so a deleted record pays nothing a second time (commerce/beneficiary-payout.ts).
 */
export const OWNER_REMOVABLE_SERVICE_PREFIXES: readonly string[] = ['commerce.hold.', 'commerce.hold-in.', 'commerce.benefit.', 'commerce.possible.payout.', 'commerce.platform-fee.', 'commerce.session.', 'commerce.agent-limits', 'commerce.agent-spend'];

/** True iff the account holder in person may delete `key` although no memory route writes or restores it. */
export function isOwnerRemovableServiceKey(key: unknown): boolean {
  return typeof key === 'string' && OWNER_REMOVABLE_SERVICE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * A record of the approval gate in an organism: a row of its decision log (`organism.<id>.meta.decisions.gate-<uuid>`)
 * or a month of the archive (`organism.<id>.meta.decisions-archive.<month>`); services/workspace/operations/decision-archive.ts.
 * The approvals export, which the node signs, states these rows as what the gate decided, so no memory
 * route writes one. A pattern and no prefix, because the organism's id stands before the part it names: the
 * rest of `meta.decisions` is a space people and agents write their own decisions into, and stays that.
 */
export function isDecisionRecordKey(key: unknown): boolean {
  return typeof key === 'string' && /^organism\.[^.]+\.meta\.(?:decisions\.gate-|decisions-archive\.)/.test(key);
}

/** True iff `key` is owned by one service and no memory route writes, restores or deletes it. */
export function isServiceOwnedKey(key: unknown): boolean {
  return typeof key === 'string'
    && (SERVICE_OWNED_KEYS.includes(key) || SERVICE_OWNED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)) || isDecisionRecordKey(key));
}

/**
 * True iff `key` is written only by the node itself: one of SERVER_WRITTEN_KEYS exactly (a key is an
 * address, so `__redirect__.old` is ordinary data), a key under one of SERVER_WRITTEN_KEY_PREFIXES,
 * or a key under one of SERVICE_OWNED_KEY_PREFIXES.
 */
export function isServerWrittenKey(key: unknown): boolean {
  if (typeof key !== 'string') return false;
  return SERVER_WRITTEN_KEYS.includes(key) || SERVER_WRITTEN_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
    || isServiceOwnedKey(key);
}

/**
 * The list of the memory records an installed package brought (`_pkg:<registered name>`, private, under the
 * account holder). The removal of the package deletes the records it names and an update rewrites them, so
 * it is reserved. Its name ends in a colon and no dot, so it is a pattern of its own beside the prefixes.
 * The installer writes it straight to storage (services/component/registrar.ts).
 */
export function isPackageListKey(key: unknown): boolean {
  return typeof key === 'string' && key.startsWith('_pkg:');
}

/**
 * True iff the server reads `key` and acts on it: a reserved owner-namespace prefix, a package's record
 * list, or a key only the node itself writes. What every internal path that writes a key it was handed,
 * or sends a record out of the node, asks before it does.
 */
export function isReservedServerKey(key: string): boolean {
  return RESERVED_OWNER_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)) || isPackageListKey(key) || isServerWrittenKey(key);
}

/**
 * The keys and key prefixes of isReservedServerKey that a key or a `*` pattern can reach, for a caller
 * that is given a pattern and not a finished key: the pattern lies inside one (`openrouter.key`), or
 * the text before its first star is short enough to grow into one (`open*`, `identity.**`). Read from
 * the same lists as isReservedServerKey, so a prefix added to one of them is seen here too.
 */
export function serverKeysReachedBy(pattern: string): string[] {
  const star = pattern.indexOf('*');
  const head = star < 0 ? pattern : pattern.slice(0, star);
  const inside = (prefix: string): boolean => pattern.startsWith(prefix) || (star >= 0 && prefix.startsWith(head));
  const names = (key: string): boolean => (star < 0 ? key === pattern : key.startsWith(head));
  return [...new Set([
    ...[...RESERVED_OWNER_KEY_PREFIXES, ...SERVER_WRITTEN_KEY_PREFIXES, ...SERVICE_OWNED_KEY_PREFIXES].filter(inside),
    ...[...SERVER_WRITTEN_KEYS, ...SERVICE_OWNED_KEYS].filter(names),
  ])];
}

/** What a memory door answers when asked to write one of them, and which act writes it instead. */
export function serverWrittenKeyRefusal(key: string): { code: 'RESERVED_KEY'; message: string } {
  if (isDecisionRecordKey(key)) {
    return {
      code: 'RESERVED_KEY',
      message: `"${key}" is what the approval gate of this organism recorded, and only this node writes it. `
        + 'Read it with GET /v1/memory. Write a decision of your own under another id: organism.<id>.meta.decisions.<your id>.',
    };
  }
  if (isServiceOwnedKey(key)) {
    const way = SERVICE_OWNED_WAY.find(([prefix]) => key.startsWith(prefix))?.[1]
      ?? 'kept by one service of this node, and no memory route writes it.';
    return { code: 'RESERVED_KEY', message: `"${key}" is ${way}` };
  }
  if (key.startsWith('notif.')) {
    return {
      code: 'RESERVED_KEY',
      message: `"${key}" is a notification, and only this node writes those. No memory route or tool accepts it. `
        + 'To tell the account owner something, send a notification with POST /v1/notifications.',
    };
  }
  return {
    code: 'RESERVED_KEY',
    message: `"${key}" is written only by this node, when an agent moves to another node. No memory route or tool accepts it.`,
  };
}

/**
 * An app's data map (`apps.<appId>.datamap`). Its `space` field decides who reads the app's own space
 * (services/app-space/access.ts), so a granted app and an incoming webhook do not write one: the account
 * holder and their agents state it. It is no reserved prefix, because `apps.` holds the app's own data too.
 */
export function isAppDataMapKey(key: unknown): boolean {
  return typeof key === 'string' && key.startsWith('apps.') && key.endsWith('.datamap');
}

/** What removes a package's record list: the removal of the package, never a delete of the list alone. */
export const PACKAGE_LIST_REMOVAL = 'It goes with the package: DELETE /v1/instances/{id} or aimeat_package_instance_set with remove.';

/** What a memory route answers a principal that may not write a reserved key, and what writes it instead. */
export function reservedKeyRefusalText(key: string): string {
  if (isAppDataMapKey(key)) {
    return `"${key}" is an app's data map, and it says who reads the app's own space, so no app writes it. `
      + 'The app\'s owner or their agent states it with PUT /v1/datamap/apps/{owner}/{filename} or aimeat_datamap_set.';
  }
  if (isAiJobRecordKey(key)) {
    return `"${key}" is the record of an AI job, and the node runs the job from it, so no app or agent writes it. `
      + 'Start, read and stop a job with /v1/ai/jobs or the aimeat_ai_job_* tools.';
  }
  if (isPackageListKey(key)) {
    return `"${key}" is the list of the records a package brought, and removing the package deletes the records it names, so no app or agent writes it. `
      + 'The node writes it when installing or updating the package: POST /v1/packages/{groupId}/install, aimeat_package_install or aimeat_package_update. '
      + PACKAGE_LIST_REMOVAL;
  }
  return isMarketKey(key)
    ? `"${key}" is an EXCHANGE listing, need or bid, and the EXCHANGE writes those, so that each sells what its account holds. `
      + 'List with POST /v1/exchange/offerings, post a need with aimeat_exchange_need_post (POST /v1/exchange/needs), and bid with aimeat_exchange_bid (POST /v1/exchange/needs/{id}/bids).'
    : `The key "${key}" is managed by the account owner and cannot be written by an app.`;
}

/**
 * The key rules the one memory writer (services/memory/write.ts) asks whatever the route or tool: a key
 * only the node writes, for everyone; an app's data map, for a granted app and an incoming webhook; and a
 * market record, for everyone but the account holder in person and an agent holding
 * `memory:write-reserved`. Null when the key may be written.
 */
export function writtenKeyRefusal(
  key: string, caller: { roles: string[]; scopes?: readonly string[] | null },
): { code: 'RESERVED_KEY'; message: string } | null {
  if (isServerWrittenKey(key)) return serverWrittenKeyRefusal(key);
  if (isAppDataMapKey(key) && caller.roles.some(role => role === 'app' || role === 'receiver')) {
    return { code: 'RESERVED_KEY', message: reservedKeyRefusalText(key) };
  }
  if (!isMarketKey(key) || appMayWriteKey(caller.roles, key, false, !!caller.scopes?.includes(WRITE_RESERVED_SCOPE))) return null;
  return { code: 'RESERVED_KEY', message: reservedKeyRefusalText(key) };
}

/**
 * An AI job's record (`ai.jobs.<id>`) or a day log of finished ones (`ai.jobs.log.<day>`). A job an agent
 * or an ecosystem app starts is kept in its OWN namespace, and the record says who started it, what it
 * may read and which action runs when it is done. So no agent, app or visitor writes one anywhere: the
 * job service writes it straight to storage (services/ai-jobs/internal/store.ts). The account holder in person
 * and an agent given `memory:write-reserved` for the owner's space write one as before.
 */
export function isAiJobRecordKey(key: unknown): boolean {
  return typeof key === 'string' && key.startsWith('ai.jobs.');
}

/**
 * A key an agent, an app and a visitor are refused in their OWN namespace too, not only in the account
 * holder's: an AI job's record and a package's record list. What a write path that resolves no target
 * (the shared writer, the copy) asks before appMayWriteKey.
 */
export function isReservedInEveryNamespace(key: unknown): boolean {
  return isAiJobRecordKey(key) || isPackageListKey(key);
}

/**
 * May a principal with these `roles` write `key`?
 *
 * The real question is NOT "which role is this" but **"does this write land in the owner's GHII
 * namespace"** — that is where the server reads the keys it trusts. Role 'app' always does, which is
 * why the original gate could key off the role alone.
 *
 * `delegatedOwnerWrite` exists because role 'app' stopped being the only way in: an agent holding
 * `memory:write-as-owner` and asking for it explicitly also writes there. Without this parameter that
 * agent would walk straight through a gate built for exactly this attack — writing
 * `openrouter.settings.baseUrl` to redirect a decrypted AI key, resetting `ai-usage.*` to clear the
 * spend cap, poisoning `profile.*`, adding itself to `finance.accountants` to read another owner's
 * books, or pointing `commerce.psp` at its own payout address. Same namespace, same danger, so the
 * same refusal.
 *
 * **It means DELEGATED, not "the namespace happens to be the owner's".** The account holder writing
 * their own keys is the whole point of those keys; passing `true` for an owner session locks the
 * owner out of their own record, which is what happened the first time this parameter was added and
 * what test/e2e-app-grants.ts ("guard is app-scoped") exists to catch.
 *
 * A service-owned key (SERVICE_OWNED_KEY_PREFIXES) is the one exception: it is refused to every
 * role, the owner session and `memory:write-reserved` included, because its one writer is a service
 * that writes straight to storage and never asks this gate.
 */
export function appMayWriteKey(
  roles: string[], key: string, delegatedOwnerWrite = false, reservedAllowed = false,
): boolean {
  if (isServiceOwnedKey(key)) return false;
  if (isOwnerInPerson({ roles })) return true;
  // The node runs a job from its record wherever it is kept, an agent's own namespace included.
  // A package's record list is the installer's, and is refused the same way.
  if (isReservedInEveryNamespace(key)) return delegatedOwnerWrite && reservedAllowed;
  if (isAppDataMapKey(key) && roles.includes('app')) return false;
  if (!roles.includes('app') && !delegatedOwnerWrite && !isMarketKey(key)) return true;
  // The owner can hand even these over, deliberately and per agent — see WRITE_RESERVED_SCOPE in
  // services/record/write-target.ts for why that grant is NOT part of the '*' bundle.
  if (reservedAllowed) return true;
  return !isReservedServerKey(key);
}
