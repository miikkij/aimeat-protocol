/**
 * @file src/utils/scope-coverage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Does this principal already hold that scope?" — the one place that answers it,
 *   including the scopes a wildcard deliberately does NOT carry.
 *
 *   `requireScope` treats `*` and `{domain}:*` as covering everything beneath them, and for almost
 *   every scope that is right. `memory:write-reserved` is the exception: it hands over the keys the
 *   server itself trusts (the AI-provider URL a decrypted key is sent to, the spend cap, the public
 *   profile), so `hasWriteReserved` tests the EXACT string — "Full access" is one click and nobody
 *   clicking it is deciding that.
 *
 *   That exception only holds if every gate agrees about it. Two did not, and both were reachable
 *   by an agent with no owner involved at all:
 *
 *   - `aimeat_operator_agent_configure` skipped its narrow-only check entirely when the TARGET held
 *     `*` (`added.length > 0 && !granted.has('*')`), on the reasoning that a `*` agent cannot gain
 *     anything. That reasoning was true until exactly one scope stopped being covered by `*`. An
 *     agent proposed `['*','memory:write-reserved']` for itself, minted the confirm token and
 *     consumed it in the next call — the token binds to the caller, so the "show this to the owner"
 *     step is instruction text, not a gate.
 *   - the device-auth same-owner auto-approve skipped its escalation filter for a `*` approver, and
 *     its coverage test read `memory:*` as covering `memory:write-reserved`.
 *
 *   Neither was an escalation before this scope existed. Both were, the moment it did.
 * @structure SCOPES_OUTSIDE_WILDCARD · scopeIsCovered(held, scope) · uncoveredScopes(held, wanted) ·
 *   exceedsCeiling(ceiling, requested)
 * @usage
 *   import { uncoveredScopes } from '../utils/scope-coverage.js';
 *   const added = uncoveredScopes(agent.defaultScopes ?? [], proposed.scopes);
 *   if (added.length > 0) return err(`…${added.join(', ')}`);
 * @version-history
 *   2027-01-02 — COVERED_BY_WIDER_WORD is exported: openapi.yaml publishes it (Core AUTHZ-03).
 *   2026-12-29 — storage:write-as-owner (STORAGE_WRITE_AS_OWNER_SCOPE) joins the own-tick family: an agent
 *     stores a file under its owner's name (owner_scope on POST /v1/storage and aimeat_storage_upload).
 *   2026-12-27 — operator:moderate (OPERATOR_MODERATE_SCOPE), outside the wildcard: an agent moderates content
 *     for an operator or a moderator (consumer accounts phase 5).
 *   2026-12-24 — classification:decide and help:decide, outside the wildcard: an agent decides on
 *     classifications, or on its owner's help questions, alone. agent:permissions-add may be passed on
 *     by an agent that holds it (security review, items 50.5d, 50.5e and 50.5f; Jouni, 2026-12-24).
 *   2026-12-23 — rules:write (covered by memory:write) and rules:approve (outside the wildcard): learned rules.
 *   2026-12-23 — matters:write and matters:agree (MATTERS_WRITE_SCOPE, MATTERS_AGREE_SCOPE), outside the
 *     wildcard: an agent works on a shared matter, or agrees to a proposal, in its owner's name.
 *   2026-12-22 — datapackage:read:<name>, the word for one data package, is covered by storage:read.
 *   2026-12-05 — packages:publish is covered by packages:write (COVERED_BY_WIDER_WORD): publishing the
 *     owner's packages, split out of the install word, so a release key installs nothing.
 *   2026-12-04 — skills:write is covered by memory:write and memory:* (COVERED_BY_WIDER_WORD): writing skills,
 *     split out of memory:write, so a publishing key does not open all memory.
 *   2026-11-26 — READ_AS_OWNER_SCOPE's comment names its one exception: an operator service entry with
 *     private_read_reason (ruling 2026-11-26). Nothing executable changed here.
 *   2026-11-26 — operator:service-provision (OPERATOR_SERVICE_PROVISION_SCOPE), outside the wildcard: an
 *     operator service's credential asks for each person's agent of that service.
 *   2026-11-14 — help:ask and help:answer (HELP_ASK_SCOPE, HELP_ANSWER_SCOPE), outside the wildcard: an
 *     agent asks or answers other members in its owner's name (Ask someone who knows).
 *   2026-11-14 — secrets:share (SECRETS_SHARE_SCOPE), outside the wildcard: secret shares hand content out.
 *   2026-11-14 — consent:read-as-owner (CONSENT_READ_AS_OWNER_SCOPE) joins the own-tick family: an agent
 *     seeing the account's consents, the owner's and its siblings', as the owner does.
 *   2026-11-07 — receivers:manage (RECEIVERS_MANAGE_SCOPE) joins the own-tick family: a receiver key
 *     an outside program writes into the owner's data with.
 *   2026-11-02 — exchange:invoke is covered by exchange:write (COVERED_BY_WIDER_WORD), the split of the app tool call.
 *   2026-11-01 — party:manage (PARTY_MANAGE_SCOPE) joins the own-tick family: outside parties and the
 *     named shares to them (plan doc-mvwxcas3dom3, D2.7).
 *   2026-10-29 — agent:permissions-add (PERMISSIONS_ADD_SCOPE) joins the own-tick family: an agent adding
 *     permissions it holds to another of the owner's agents
 *     (wish-omistajan-ai-voi-lis-t-agenttien-oikeuksia-kun-omistaja-niin).
 *   2026-10-18 — publish:public (PUBLISH_PUBLIC_SCOPE) joins the own-tick family: making something
 *     public without a request to the owner (plan doc-mvcn6c7e4e5q, V4.1).
 *   2026-10-15 — memory:read-as-owner (READ_AS_OWNER_SCOPE) joins the own-tick family: an agent reading
 *     the owner's and its siblings' private records with owner_scope (feature-list audit #42).
 *   v1.8.0 — 2026-10-15 — connections:read-as-owner joins the own-tick family: an agent reading what is in
 *     the owner's connected accounts (feature-list audit 128).
 *   v1.13.0 — 2026-10-05 — ownerBypassesScopes is gone: its callers ask isOwnerInPerson (utils/gaii.ts),
 *     the one test for the account holder in person (secaudit 2026-10, C4).
 *   v1.12.0 — 2026-10-05 — exceedsCeiling(ceiling, requested): the node's scope ceiling, which five
 *     grant paths wrote out by hand (secaudit 2026-10, C3).
 *   v1.11.1 — 2026-09-25 — The OPERATOR_ADMIN_SCOPE note says the operator's full-access agents got
 *     the word once per node (services/operator-admin-migration.ts). Nothing executable changed.
 *   v1.11.0 — 2026-09-24 — OPERATOR_ADMIN_SCOPE, node administration through an agent (security audit
 *     A8-1). The administration tools asked only whether the ACCOUNT runs the node, so every agent
 *     an operator connected could administer it, whatever the operator had granted that agent.
 *   v1.10.0 — 2026-09-24 — ownerBypassesScopes(caller): requireScope's owner bypass as a value, for a
 *     service that answers the same question without a request (the workflow steps, the package
 *     memory components).
 *   v1.9.0 — 2026-09-24 — THEME_WRITE_SCOPE (site:theme-write): making and editing the node's themes,
 *     outside every wildcard like site:layout-write.
 *   v1.8.0 — 2026-09-16 — MCP_MANAGE_SCOPE, attaching another MCP server to this account. Outside
 *     the wildcard from the day it exists; its two siblings mcp:read and mcp:use stay inside it,
 *     because reaching an attached server is what the person attached it for.
 *   v1.7.0 — 2026-09-13 — messages:organize-as-owner joins the own-tick family: archiving the owner's
 *     conversations and writing the rules for their Messages list, as the owner.
 *   v1.6.0 — 2026-09-12 — messages:read-as-owner joins the own-tick family: an agent reading the
 *     owner's own mailbox, as the owner.
 *   v1.5.0 — 2026-09-06 — SECRETS_MANAGE_SCOPE, the owner's credential vault. Outside the wildcard
 *     from the day it exists, and a NEW word rather than memory:write-as-owner precisely because
 *     that one is already held: reusing it would have handed every live agent and app grant the
 *     power to rotate the owner's credentials, with nobody ever asked.
 *   v1.4.0 — 2026-08-26 — SURFACE_LAYOUT_WRITE_SCOPE, the word that arranges the node's front page
 *     and every member's home. Outside the wildcard from the day it exists: it is the widest-reach
 *     write here that is not money or an identity, because what it changes is what everyone sees on
 *     arrival, and "Full access" must not carry the node's front door.
 *   v1.3.0 — 2026-08-23 — COMPLIANCE_READ_SCOPE / COMPLIANCE_WRITE_SCOPE (BR-02). The read word is
 *     outside the wildcard as firmly as the write one: the report assembles every account's AI
 *     activity into one document, and that is a disclosure nobody but the operator consented to.
 *   v1.2.0 — 2026-08-15 — OPERATOR_ORGANISM_REPAIR_SCOPE, the operator's break-glass over an
 *     organism's ownership. Outside the wildcard from the day it exists: the incident it answers was
 *     an unscoped agent handing away an organism, so a repair word that "Full access" carries would
 *     rebuild the same hole with a wider blast radius.
 *   v1.1.0 — 2026-08-11 — ACCOUNT_SECURITY_SCOPE. Out of the wildcard from the day it exists,
 *     because the narrow-only check on the agent-configure surface asks THIS file whether a scope
 *     is already covered: a '*' agent would have been told yes and could have written the word
 *     onto itself, which is the exact path the two cases above describe.
 *   v1.0.0 — 2026-08-08 — Initial, closing the two paths that let an agent grant itself
 *     memory:write-reserved without the owner's tick.
 */
import { packageOfReadScope } from './package-read-scope.js';

/** The scope an owner grants an agent to write into the owner's own namespace. */
export const WRITE_AS_OWNER_SCOPE = 'memory:write-as-owner';

/**
 * The scope an owner grants an agent to read the owner's and its siblings' records as the owner.
 * Outside every wildcard, on its own tick. ONE NAMED EXCEPTION (ruling 2026-11-26): an operator
 * service entry (agents.operator_services) may name it, only with `private_read_reason`, which every
 * covered person is told; the approval grants it from the entry and the entry's ledger records it as
 * given, so a narrowed entry or a re-approval takes it back (config/operator-services.ts
 * OPERATOR_SERVICE_OUTSIDE_WILDCARD_ALLOWED, services/operator-services-record/entries.ts privateReadGranted).
 */
export const READ_AS_OWNER_SCOPE = 'memory:read-as-owner';

/**
 * The scope an owner grants an agent to see the account's consents as the owner: the ones the owner
 * gave in person and the ones the other agents gave (services/consent/consent-read.ts consentHolderOf).
 */
export const CONSENT_READ_AS_OWNER_SCOPE = 'consent:read-as-owner';

/**
 * The stronger grant on top of it: also the RESERVED, server-trusted keys — `openrouter.*` (the URL
 * a decrypted AI key is sent to), `ai-usage.*` (the spend cap) and `profile.*` (the public
 * directory). For an agent that administers the account on the owner's behalf.
 */
export const WRITE_RESERVED_SCOPE = 'memory:write-reserved';

/**
 * The doors that decide who can get back INTO the account: the password, the recovery address, the
 * second factor, the identity proof, and deleting or exporting everything. Enforced by
 * requireOwnerPrincipal() in auth/middleware.ts, which admits an owner principal outright and any
 * other principal only on this exact word.
 *
 * It is out of every wildcard for the same reason the reserved-write scope is, only sharper: an
 * agent that can set the password can become the person. Nobody was grandfathered onto it either
 * (services/scope/vocabulary-migration.ts), so an agent holding it was ticked by hand.
 */
export const ACCOUNT_SECURITY_SCOPE = 'account:security';

/**
 * The node operator's break-glass over an organism nobody else can reach: install an owner on an
 * organism the caller does not own. It exists because ownership had no repair path at all — an admin
 * cannot remove, demote or replace a creator, and the operator running the node could not either, so
 * a handover to an account that later went unreachable was permanent.
 *
 * Enforced by requireOperatorPrincipal() in auth/middleware.ts, which admits an operator session
 * outright and any other principal only when its OWNER holds the operator role AND the token carries
 * this exact word. Out of every wildcard, and for the sharpest reason on this list: the incident that
 * produced this scope was an unscoped agent calling POST /v1/organisms/:id/transfer in a test run and
 * handing away the node's own development organism. A break-glass that "Full access" carries by
 * default is the same hole one level up.
 *
 * Nobody is grandfathered onto it (services/scope/vocabulary-migration.ts has no entry): this names
 * a capability that did not exist before, so no agent can lose one it had.
 */
export const OPERATOR_ORGANISM_REPAIR_SCOPE = 'operator:organism-repair';

/**
 * Node administration through an agent: the tools behind the admin pages, from minting morsels and
 * resetting somebody's second factor to the CORS lists, the hooks, the SSO connections and the MCP
 * registry. The operator in person needs no word; the HTTP admin doors are theirs and stay theirs.
 *
 * WHY IT EXISTS. Those tools asked one question, whether the ACCOUNT behind the session runs this
 * node, so every agent an operator had ever connected was handed node administration: an agent
 * granted nothing but memory:read reset another person's two-step sign-in and rewrote a CORS list
 * (security audit A8-1). The account test stays the outer gate and is asked first; this word is the
 * operator's tick per agent, the same shape OPERATOR_ORGANISM_REPAIR_SCOPE already had for its two
 * tools. services/owner/lifecycle.ts resolveOperatorAgentName() asks both, for every such tool.
 *
 * One word for the block rather than one per page: every tool in it acts on the node rather than on
 * one account's data, and an operator deciding which of their agents helps run the node is deciding
 * one thing. The two words that already had a door of their own keep it, and this one does not
 * stand in for them.
 *
 * Out of every wildcard for the reason the repair word is: "Full access" is one click, and nobody
 * clicking it is deciding that an agent may administer the node. The boot-time grandfathering in
 * services/scope/vocabulary-migration.ts has no entry for it. Once per node,
 * services/operator/admin-migration.ts gave it to the operator's agents that held `*` on the day it
 * ran (the developer's ruling of 2026-09-25), because until the day before every agent of an
 * operator reached these tools; every other agent, and every agent made later, needs the tick in the
 * agent editor.
 */
export const OPERATOR_ADMIN_SCOPE = 'operator:admin';

/**
 * An operator service's credential (config/operator-services.ts, agents.operator_services): the
 * operator's agent that asks for each person's agent of an outside service the operator switched on
 * for every account, and reads which accounts the service covers. An approval on this word creates
 * an agent in another person's account without that person's press, so it is an operator word:
 * askOperator() reads the account's operator role first, and on any other account the word grants
 * nothing. Outside every wildcard for the reason operator:admin is, and nobody is grandfathered onto
 * it: the capability did not exist before, so no agent can lose one it had.
 */
export const OPERATOR_SERVICE_PROVISION_SCOPE = 'operator:service-provision';

/**
 * The agent of an operator or of a moderator reads reported content, decides reports and appeals, and
 * hides or deletes one piece of content (services/moderation/staff.ts). The account's role is asked
 * first, so on any other account the word grants nothing. Narrower than operator:admin, which covers
 * the same acts for an operator's agent. Outside every wildcard for the same reason.
 */
export const OPERATOR_MODERATE_SCOPE = 'operator:moderate';

/**
 * The node-wide compliance report and the register behind it: read, and write.
 *
 * The report is every account's AI activity on this node in one document — which models ran, whose
 * agents published without a label, how many grants are live. Nobody consented to that being
 * assembled for anyone but the operator, so the read word is as load-bearing as the write one, and
 * both are out of every wildcard. "Full access" is one click, and nobody clicking it is deciding
 * that an agent may pull the node's whole compliance picture.
 *
 * Split in two because they fail differently. Reading is a disclosure; writing changes what the
 * report SAYS about the node, and a register somebody else edited is a record of nothing. An agent
 * that keeps the register current is exactly the use this is built for, and it needs the write word
 * on its own tick rather than as a side effect of being allowed to read.
 *
 * Enforced by requireOperatorPrincipal(storage, scope) in auth/middleware.ts on the HTTP door and by
 * the same resolution on the MCP tools, so the two doors answer alike. Nobody is grandfathered onto
 * either (services/scope/vocabulary-migration.ts has no entry): they name a capability that did not
 * exist before, so no agent can lose one it had.
 */
export const COMPLIANCE_READ_SCOPE = 'compliance:read';
export const COMPLIANCE_WRITE_SCOPE = 'compliance:write';

/**
 * Arranging the node's front page and the page every member of it lands on.
 *
 * This is the widest-reach write on the node that is not about money or an identity: what it changes
 * is what every visitor and every member SEES when they arrive. An operator asking their own AI to
 * take the shop off the members' home is exactly the use this exists for — this platform's answer is
 * a chat, not a form — so shutting agents out would be the wrong fix. The right one is that it costs
 * its own tick. "Full access" is one click, and nobody clicking it is deciding that an agent may
 * rewrite the node's front door.
 *
 * One word rather than read and write, because reading a layout gives nothing away: it is a list of
 * block names, and on the portal it describes a page anyone can already look at.
 *
 * Enforced by requireOperatorPrincipal(storage, scope) in auth/middleware.ts on the HTTP door and by
 * the same resolution on the MCP tools, so the two doors answer alike. requireRole('operator'), which
 * every older site route uses, would have been the wrong gate here: it reads the TOKEN's roles, so it
 * admits the operator's browser and refuses the operator's agent — correct for a browser-only tab,
 * and the opposite of what a capability meant to be driven from a chat needs.
 *
 * Nobody is grandfathered onto it (services/scope/vocabulary-migration.ts has no entry): it names a
 * capability that did not exist before, so no agent can lose one it had.
 */
export const SURFACE_LAYOUT_WRITE_SCOPE = 'site:layout-write';

/**
 * Making and editing the node's themes (Themes & Styles): the look every page of the node wears.
 * The same gate and the same reasons as site:layout-write above: only the operator edits themes
 * (Jouni, 2026-09-24), an operator's own agent may be given the word so a theme can be made from a
 * chat, and nobody is grandfathered onto it because the capability did not exist before.
 */
export const THEME_WRITE_SCOPE = 'site:theme-write';

/**
 * The owner's secrets vault: the named credentials this account holds so the things acting in its
 * name can use them without holding them.
 *
 * WHY A NEW WORD RATHER THAN memory:write-as-owner AND memory:read. Two reasons, and either alone
 * would decide it. The first is that a secret is not a memory record and never becomes one: memory
 * can be read back by whoever holds the right to read that namespace, and this cannot be read back
 * by anyone, so a word whose sentence is "write your memories as you" would be describing a
 * different power than the one it grants. The second is worse: `memory:write` is the second most
 * commonly granted word on this node, held by live agents and by every app grant that saves
 * anything. Putting the vault behind it would hand every one of those, retroactively and with no
 * owner ever asked, the ability to replace the token an extension uses to call the owner's bank —
 * which is the escalation-through-an-existing-grant shape invariant 12 is about.
 *
 * ONE WORD RATHER THAN A READ AND A WRITE. Every door here is the owner administering the vault,
 * and the list carries no value: it is names and dates. An app that could see STRIPE_KEY exists and
 * could not set it has learned nothing it can act on, and no caller has asked for that half. If one
 * ever does, `secrets:read` can be added beneath this without moving what this word means.
 *
 * OUT OF EVERY WILDCARD, for the same reason `commerce:psp` is: "Full access" is one click, and
 * nobody clicking it is deciding that an agent may rotate or destroy the credentials their
 * extensions call the world with. Nobody is grandfathered onto it
 * (services/scope/vocabulary-migration.ts has no entry), because it names a capability that did not
 * exist before — no agent can lose one it had.
 *
 * Enforced by requireScope on the three REST doors and by the same word in the MCP scope table, so
 * the tool surface and the HTTP door answer alike (invariant 15).
 */
export const SECRETS_MANAGE_SCOPE = 'secrets:manage';

/**
 * Secret shares (services/secret-shares/): make a share or a request in the owner's name, fill a
 * request, and pick up a share whose maker allowed agents. Unlike the vault, a share hands content
 * out, so the word is outside the wildcard for the same reason secrets:manage is: "Full access"
 * must not mean an agent may take a key someone gave its owner. Nobody is grandfathered onto it,
 * because the capability did not exist before (2026-11-14).
 */
export const SECRETS_SHARE_SCOPE = 'secrets:share';

/**
 * Ask someone who knows (services/help/): an agent asks another member a question in its owner's
 * name (help:ask), or answers a question sent to its owner, writes a draft, passes or refers one
 * (help:answer). Both act toward OTHER people in the owner's name, as send-as-owner does, so neither
 * rides along with "Full access": the owner ticks each. The member's own choices (may their AI send,
 * may it answer on its own and in which topics) still decide on top of the word (2026-11-14).
 */
export const HELP_ASK_SCOPE = 'help:ask';
export const HELP_ANSWER_SCOPE = 'help:answer';

/**
 * Decide on the owner's help questions as the owner does: approve a drafted answer, pass or refer
 * whatever the owner's AI level says, and widen that level (services/help/). Beside help:answer, whose
 * reach the level sets; so an owner who chose drafts keeps drafts until they tick this one. Outside every
 * wildcard and not grandfathered: until 2026-12-24 only the person in person did these (Jouni, 2026-12-24).
 */
export const HELP_DECIDE_SCOPE = 'help:decide';

/**
 * Decide on classifications as the owner does (services/classification/): lower one, accept or reject a
 * suggestion, make or withdraw an exception, and loosen a policy or answer a proposal to. memory:write
 * sets one at least as strict and suggests the rest. The node's policy asks operator:admin as well. A
 * lowered classification lets content reach readers it was kept from, so "Full access" does not carry
 * the word, and nobody is grandfathered onto it (Jouni, 2026-12-24).
 */
export const CLASSIFICATION_DECIDE_SCOPE = 'classification:decide';

/**
 * A shared matter (services/matters/): one thing two people settle together, each through their own AI.
 * matters:write starts and answers one in the owner's name; matters:agree says yes to a proposal, or
 * sends work, in their name, which binds them, so it is a word apart. Both act toward another person,
 * so neither rides along with "Full access" (2026-12-23).
 */
export const MATTERS_WRITE_SCOPE = 'matters:write';
export const MATTERS_AGREE_SCOPE = 'matters:agree';

/**
 * Learned rules (services/learned-rules/): one sentence every AI of the owner follows. rules:write reads
 * them, proposes one and records how one worked; memory:write covers it, because a proposal changes
 * nothing until the owner approves it. rules:approve puts one in force: words one AI wrote then
 * instruct every other AI of the owner, so it is a tick of its own and outside the wildcard (2026-12-23).
 */
export const RULES_WRITE_SCOPE = 'rules:write';
export const RULES_APPROVE_SCOPE = 'rules:approve';

/**
 * Attaching another MCP server to this account, or removing one.
 *
 * THREE WORDS, AND ONLY THIS ONE IS OUT. `mcp:read` (what is attached) and `mcp:use` (call a tool
 * through it) sit inside the wildcard, because they are what the person attached the server FOR:
 * the whole point is that the AI they already talk to can reach their issue tracker. `mcp:manage`
 * is the one that changes what every agent, app and chat acting for them can reach, and doing that
 * is a human act. "Full access" is one click, and nobody clicking it is deciding that an agent may
 * point their account at a server of its own choosing and store a credential there.
 *
 * Nobody is grandfathered onto it (services/scope/vocabulary-migration.ts has no entry), because it
 * names a capability that did not exist before — no agent can lose one it had.
 *
 * Enforced by requireScope on the REST doors and by the same word deciding whether the attach and
 * detach tools are registered at all, so the tool surface and the HTTP door answer alike
 * (invariant 15).
 */
export const MCP_MANAGE_SCOPE = 'mcp:manage';

/**
 * Make content public without a request to the owner: a memory record, a file, a workspace share
 * open to anyone with the link, an app anyone may open, a board, a skill, a package (plan
 * doc-mvcn6c7e4e5q, V4). Only asked while the node's publish gate is on (services/publishing/publish-gate.ts).
 * Its own tick, outside every wildcard.
 */
export const PUBLISH_PUBLIC_SCOPE = 'publish:public';

/**
 * Add permissions to another of the owner's agents: from the words this agent holds itself, this word
 * among them, and never to itself (services/agent/scope-add.ts). Without it an agent holding
 * agent:permissions only narrows a sibling's list. The owner gives it on the agent's page; every
 * addition made with it is written to the
 * owner's account feed and bell (wish-omistajan-ai-voi-lis-t-agenttien-oikeuksia-kun-omistaja-niin,
 * 2026-10-29). Outside every wildcard and not grandfathered: the capability did not exist before.
 */
export const PERMISSIONS_ADD_SCOPE = 'agent:permissions-add';

/**
 * Make, change, stop and delete the owner's outside parties (people and programs with no account on
 * this node), give them keys, and share a data package with one (services/parties/; plan
 * doc-mvwxcas3dom3, D2.7). A key handed to a stranger reads the owner's data from outside the node, so
 * "Full access" does not carry it. Outside every wildcard and not grandfathered: the capability did not
 * exist before.
 */
export const PARTY_MANAGE_SCOPE = 'party:manage';

/**
 * Make, change, pause, rotate and delete the owner's receivers (services/receivers/): an address and a
 * key through which an outside program writes into one place of the owner's data. Handing a program
 * such a key is the owner's decision, so "Full access" does not carry it; without it an agent proposes
 * a receiver and the owner approves it in person. Outside every wildcard and not grandfathered: the
 * capability did not exist before (wish-vastaanottimet-receivers-ulkopuolinen-ohjelma-kirjoittaa-yht).
 */
export const RECEIVERS_MANAGE_SCOPE = 'receivers:manage';

/**
 * Store a file under the OWNER's own name: with owner_scope, POST /v1/storage and aimeat_storage_upload
 * write into the owner's file namespace, so the owner's own file (a CV the person uploaded) can be
 * replaced from a chat (services/stored-files/owner-target.ts). Without owner_scope the file is the
 * agent's own, as before.
 *
 * A NEW WORD RATHER THAN memory:write-as-owner. That word is held by agents the owner approved to save
 * records as them, and "Full access" carries it; reusing it would hand every one of those grants the
 * power to overwrite the owner's files, retroactively and with nobody asked. Outside every wildcard and
 * not grandfathered: the capability did not exist before, so no agent can lose one it had.
 */
export const STORAGE_WRITE_AS_OWNER_SCOPE = 'storage:write-as-owner';

/**
 * Scopes no wildcard carries — neither `*` nor `{domain}:*`. Only the exact string counts, anywhere
 * a scope is checked, proposed, or approved.
 *
 * The frontend mirror is NOT_IN_WILDCARD in public/js/scope-model.js; the two are
 * asserted to agree in test/unit/agent-scope-model.test.ts. Adding an entry here without adding it
 * there produces a checkbox that lies about what it granted.
 */
/**
 * Eight tool calls the HTTP door reserves to an owner session and the tool surface let an agent
 * make on an ordinary permission. Each is either the owner's money or who else sees the owner's
 * data: the seller's Stripe credentials, the AI budget and the models it routes to, rewriting an
 * agent's own permissions, the sharing groups that decide who reads memory, the roster of a shared
 * board, and recording a beneficiary as payable.
 *
 * The answer is not to shut the agent out — an agent should be able to do what a person can. It is
 * that each of these costs its own tick, and no wildcard carries it. "Full access" is one click,
 * and nobody clicking it is deciding that an agent may repoint their payouts.
 *
 * Every agent that could already reach one of these tools was handed the new word at boot, once, by
 * services/scope/vocabulary-migration.ts, so nothing lost a capability it had.
 */
const OWN_TICK_SCOPES = [
    'commerce:psp',            // write or destroy the seller's payment credentials
    'commerce:beneficiary-verify', // record a beneficiary as verified, i.e. as payable
    'agent:permissions',       // rewrite an agent's granted permissions
    'consent:groups',          // create a sharing group, add or remove who is in it
    'share:manage',            // hand another account a standing right to read part of the owner's memory
    'social:members',          // change who may read a shared board
    // Remove a message from the OWNER's own mailbox, as the owner. A new word rather than
    // `messages:send-as-owner`, for the reason SECRETS_MANAGE_SCOPE is a new word: that one is
    // already granted, it is what "Reply with AI" runs on, and reusing it would hand every agent
    // holding it the power to destroy the owner's correspondence, retroactively and with nobody
    // asked. Sending is additive and a person can see what was sent; deleting is neither.
    // Nobody is grandfathered onto it (scope-vocabulary-migration.ts has no entry) because the
    // capability did not exist before -- no agent can lose one it had.
    'messages:delete-as-owner',
    // Read the OWNER's own mailbox, as the owner: every conversation and every message in it. On an
    // agent `messages:read` means the agent's own messages, so this is a delegation of its own beside
    // send-as-owner and delete-as-owner. Outside the wildcard because a read leaves nothing behind
    // for the owner to see: a send at least leaves the message. Not grandfathered, for the same
    // reason as the word above. (An APP needs none of this: an app grant already acts as the owner,
    // and `messages:read` is its word for the same mailbox — services/owner/mailbox-reads.ts.)
    'messages:read-as-owner',
    // Organise the OWNER's Messages list, as the owner: archive and restore conversations, and write
    // the rules that fold, group or archive them. Nothing is destroyed, but archiving is how a message
    // stops being seen, so an agent able to do it on "Full access" could put away the one message
    // about itself. Its own tick; not grandfathered, because the capability did not exist before.
    'messages:organize-as-owner',
    // Read memory AS the owner: with owner_scope (and with ?agent= naming a sibling) every record the
    // owner and their other agents hold, private ones included, the way the owner in person reads
    // them. Without it an agent reading with owner_scope gets what the ordinary visibility rules give
    // it (its own records and those marked owner, members or public), because an agent reading its
    // owner's private data must not ride the human's ownership (security.md). Modelled on
    // messages:read-as-owner and memory:write-as-owner. An app grant needs none of this: it already
    // acts as the owner. Not grandfathered: holding memory:read was the hole (feature-list audit #42,
    // Jouni 2026-10-15).
    READ_AS_OWNER_SCOPE,
    // Read what is in the OWNER's connected accounts (their mail, its attachments), as the owner
    // (services/connections/access.ts CONNECTIONS_READ_AS_OWNER_SCOPE). On an agent a connection is
    // its own; reading the owner's mailbox is a delegation the owner grants on its own tick, for the
    // reason messages:read-as-owner is. Not grandfathered: the capability did not exist before.
    'connections:read-as-owner',
    // See the account's consents AS the owner: every consent the owner gave in person and every one
    // their other agents gave, on GET /v1/consent, aimeat_consent_list and the consent-record
    // resource. Without it an agent sees the consents it gave itself (services/consent/consent-read.ts).
    // A consent says who may read the owner's data, so the list is the owner's sharing picture, and it
    // costs its own tick for the reason memory:read-as-owner does. Not grandfathered: until 2026-11-14
    // aimeat_consent_list gave every agent holding consent:manage the account's list, which the route
    // and the resource did not.
    CONSENT_READ_AS_OWNER_SCOPE,
    // Make something public, to anyone, without the owner answering a request first
    // (services/publishing/publish-gate.ts). Outside the wildcard because "Full access" is one click, and
    // nobody clicking it is deciding that an agent may show their data to the whole internet.
    // Not grandfathered (decision 11.3 of plan doc-mvcn6c7e4e5q): an agent without it files a
    // request the owner approves, so no agent loses a capability, it only gains a question.
    PUBLISH_PUBLIC_SCOPE,
    // Add permissions to another of the owner's agents (PERMISSIONS_ADD_SCOPE above).
    PERMISSIONS_ADD_SCOPE,
    // Give an outside party a key and share data with it (PARTY_MANAGE_SCOPE above).
    PARTY_MANAGE_SCOPE,
    // Give an outside program a receiver key that writes into the owner's data (RECEIVERS_MANAGE_SCOPE above).
    RECEIVERS_MANAGE_SCOPE,
    // Store and replace a file under the owner's own name (STORAGE_WRITE_AS_OWNER_SCOPE above).
    STORAGE_WRITE_AS_OWNER_SCOPE,
] as const;

export const SCOPES_OUTSIDE_WILDCARD: readonly string[] = [
    WRITE_RESERVED_SCOPE, ACCOUNT_SECURITY_SCOPE, OPERATOR_ORGANISM_REPAIR_SCOPE, OPERATOR_ADMIN_SCOPE,
    OPERATOR_SERVICE_PROVISION_SCOPE, COMPLIANCE_READ_SCOPE, COMPLIANCE_WRITE_SCOPE, SURFACE_LAYOUT_WRITE_SCOPE, THEME_WRITE_SCOPE, SECRETS_MANAGE_SCOPE,
    SECRETS_SHARE_SCOPE, MCP_MANAGE_SCOPE, HELP_ASK_SCOPE, HELP_ANSWER_SCOPE, MATTERS_WRITE_SCOPE, MATTERS_AGREE_SCOPE, RULES_APPROVE_SCOPE,
    HELP_DECIDE_SCOPE, CLASSIFICATION_DECIDE_SCOPE, OPERATOR_MODERATE_SCOPE,
    ...OWN_TICK_SCOPES,
];

/** True when `scope` is one of the scopes only an exact grant can confer. */
export function isOutsideWildcard(scope: string): boolean {
    return SCOPES_OUTSIDE_WILDCARD.includes(scope);
}

/**
 * A word split out of a wider one: holding the wider word still covers it, one way only.
 * exchange:invoke calls an app tool under what the owner already accepted, and was part of
 * exchange:write until 2026-11-02 (Jouni, 10.25); exchange:write still accepts paid contracts. So an
 * agent holding exchange:write loses nothing, and exchange:invoke opens no contract.
 *
 * Core AUTHZ-03 lets a wider word cover a narrower one only when the node publishes it: openapi.yaml
 * `x-aimeat-scopes.covered_by` says the same, and test/unit/scope-vocabulary-published.test.ts holds the two.
 */
export const COVERED_BY_WIDER_WORD: Readonly<Record<string, readonly string[]>> = {
    'exchange:invoke': ['exchange:write'],
    // Managing receivers includes seeing them: an agent ticked only receivers:manage reads the list too.
    'receivers:read': ['receivers:manage'],
    // Writing skills was part of memory:write until 2026-12-04 (Jouni, 4.12.2026): a key that publishes
    // packages, apps and their AI instructions no longer needs a word that opens all memory. Whoever held
    // memory:write, or memory:*, writes skills as before.
    'skills:write': ['memory:write', 'memory:*'],
    // Proposing a rule writes a wish the owner approves or not, which is less than writing their memory.
    'rules:write': ['memory:write', 'memory:*'],
    // Publishing packages was part of packages:write until 2026-12-05: a release key publishes the
    // owner's packages and installs nothing. Whoever held packages:write publishes as before.
    'packages:publish': ['packages:write'],
    // An operator's agent that administers the node moderates it too, as it did before the narrower word.
    [OPERATOR_MODERATE_SCOPE]: [OPERATOR_ADMIN_SCOPE],
};

/**
 * Does a principal holding `held` already have `scope`?
 *
 * Same rules as requireScope — the global wildcard, the domain wildcard, or the exact string — with
 * the one deliberate exception above, where only the exact string counts, and a word split out of a
 * wider one (COVERED_BY_WIDER_WORD).
 */
export function scopeIsCovered(held: readonly string[], scope: string): boolean {
    if (held.includes(scope)) return true;
    // A wider word covers by its exact string, so this also holds for a word outside every wildcard.
    if (COVERED_BY_WIDER_WORD[scope]?.some((w) => held.includes(w))) return true;
    if (isOutsideWildcard(scope)) return false;
    if (held.includes('*')) return true;
    // The word for one data package (utils/package-read-scope.ts): storage:read opens every package.
    if (packageOfReadScope(scope)) return held.includes('storage:read') || held.includes('storage:*');
    const domain = scope.split(':')[0];
    return !!domain && held.includes(`${domain}:*`);
}

/**
 * Which of `wanted` this principal does NOT already hold. Empty means the request grants nothing
 * new, which is what a narrow-only surface requires before it applies anything.
 */
export function uncoveredScopes(held: readonly string[], wanted: readonly string[]): string[] {
    return wanted.filter(s => !scopeIsCovered(held, s));
}

/**
 * The requested words the node's ceiling (config.maxAgentScopes) does not allow: none when the
 * ceiling holds `*`; otherwise `*` itself, and every word the ceiling holds neither exactly nor by
 * its domain wildcard. Five places that grant an agent or a token its words wrote this out by hand
 * (secaudit 2026-10, C3); this is their one copy, with the rule they had.
 */
export function exceedsCeiling(ceiling: readonly string[], requested: readonly string[]): string[] {
    if (ceiling.includes('*')) return [];
    return requested.filter((s) => {
        if (s === '*') return true;
        const [domain] = s.split(':');
        return !ceiling.includes(s) && !ceiling.includes(`${domain}:*`);
    });
}
