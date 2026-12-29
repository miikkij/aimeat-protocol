/**
 * @file public/js/scope-model.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent's scope set IS and how the checkbox editor converts to and from it —
 *   the pure half of scope-config.js, with no imports, so it can be executed by a unit test.
 *
 *   It is separate for one reason: the editor's expand/collapse pair is a round trip, and a round
 *   trip that silently loses a member is invisible in every screenshot. `*` used to expand into
 *   every checkbox and a fully-ticked editor used to collapse back to `['*']`, so
 *   `memory:write-reserved` — which the server grants on the exact string only — always LOOKED
 *   granted and could never be SAVED. Both halves have to agree about what the wildcard carries,
 *   and now they agree here, once, under test/unit/agent-scope-model.test.ts.
 * @structure NOT_IN_WILDCARD · SCOPE_DOMAINS · WORK_EXCLUDED · SCOPE_TEMPLATES · wildcardScopes · expandScopes ·
 *   collapseScopes · bulkScopes · detectTemplate · holdsFullAccess · fullAccessFor · workAccessFor · defaultPresetFor
 * @usage
 *   import { expandScopes, collapseScopes } from './scope-model.js';
 *   const checked = expandScopes(agent.default_scopes ?? ['*']);
 *   await save(collapseScopes(checked));
 * @version-history
 *   2026-12-29 — storage:write-as-owner, outside every wildcard: an agent stores a file under the owner's name.
 *   2026-12-27 — Moved from views/profile/agents/ (folder boundaries).
 *   2026-12-27 — operator:moderate, outside every wildcard: an agent moderates content.
 *   2026-12-24 — classification:decide and help:decide, outside every wildcard (security review, items
 *     50.5d and 50.5f).
 *   2026-12-23 — rules:write, and rules:approve outside every wildcard: the rules every AI follows.
 *   2026-12-23 — matters:write and matters:agree, outside every wildcard: shared matters.
 *   2026-12-05 — packages:publish, split out of packages:write: publishing packages without installing them.
 *   2026-12-04 — skills:write, split out of memory:write: publishing skills without all of memory.
 *   2026-12-23 — packages:install-code has a row; WORK_EXCLUDED keeps it out of the preselected level.
 *   2026-12-02 — SCOPE_TEMPLATES.work ("Full, without payments"): the wildcard less WORK_EXCLUDED (moving
 *     money, making or re-permitting or deleting agents); workAccessFor() and defaultPresetFor(): the
 *     consent screens preselect it, and Full only for an agent that already holds it (Jouni,
 *     2026-12-02, decision-the-mcp-consent-page-preselects-full-access-without-payments).
 *   2026-12-01 — holdsFullAccess() and fullAccessFor(): the consent screens preselect Full access, and
 *     choosing it for an agent keeps the permissions outside the wildcard that the agent already holds.
 *     SCOPE_TEMPLATES.full alone is ['*'], so choosing Full for an agent with share:manage removed it.
 *   2026-11-26 — operator:service-provision, outside every wildcard: an operator service's credential.
 *     Its checkbox in the operator row of SCOPE_DOMAINS, with its sentence in the locales
 *     (profile.agents.scopeUi.scopeText.operator.service-provision).
 *   2026-11-14 — help:ask and help:answer, outside every wildcard: asking and answering other members.
 *   2026-11-14 — secrets:share, outside every wildcard: making, filling and picking up secret shares.
 *   2026-11-14 — consent:read-as-owner, outside every wildcard: seeing the account's consents, the
 *     owner's and the other agents', as the owner does.
 *   2026-11-07 — csm:write, inside the wildcard: make, change and delete the account's data
 *     descriptions (CSM) and choose who reads each one.
 *   2026-11-02 — exchange:invoke, split out of exchange:write: calling an app tool.
 *   2026-11-07 — receivers:read and receivers:manage; the second outside every wildcard: a receiver key
 *     an outside program writes into the owner's data with.
 *   2026-11-01 — party:manage, outside every wildcard: outside parties and the named shares to them
 *     (plan doc-mvwxcas3dom3, D2.7).
 *   2026-10-29 — agent:permissions-add, outside every wildcard: adding permissions it holds to another
 *     of the owner's agents (wish-omistajan-ai-voi-lis-t-agenttien-oikeuksia-kun-omistaja-niin).
 *   2026-10-18 — publish:public, outside every wildcard: making something public without a request to
 *     the owner (plan doc-mvcn6c7e4e5q, V4.1).
 *   2026-10-17 — The standard preset holds messages:send (Jouni).
 *   2026-10-15 — memory:read-as-owner, outside every wildcard: reading the owner's and the sibling
 *     agents' private records with owner_scope (feature-list audit #42).
 *   v1.15.0 — 2026-10-15 — connections:read-as-owner, outside every wildcard: reading what is in the
 *     owner's connected accounts (feature-list audit 128).
 *   v1.19.0 — 2026-10-13 — organism:direct, inside the wildcard and in neither preset: writing a
 *     record space directly that an app closed to agents, and changing which extensions such a space
 *     names. No permission let an agent through that rule before (Jouni, 2026-10-13).
 *   v1.18.0 — 2026-10-12 — agent:read, inside the wildcard: seeing the owner's agents, the word the agent
 *     list asks from 4.0.0; the standard preset carries it.
 *   v1.17.0 — 2026-10-12 — packages:read, inside the wildcard: seeing the packages installed for the owner,
 *     the word the install reads ask from 4.0.0 (auth/rest-scope-gate.ts).
 *   v1.16.1 — 2026-10-06 — The standard preset carries organism:read and organism:write, the words the
 *     workspace tools ask (secaudit 2026-10 last items, D4).
 *   v1.16.0 — 2026-10-02 — memory:purge, inside the wildcard: deleting shared workspace records for good.
 *   v1.15.0 — 2026-10-01 — contacts:read, inside the wildcard: listing the owner's address book. It
 *     rode messages:read on the node's MCP tool while the REST endpoint refused every agent.
 *   v1.14.0 — 2026-09-24 — connections:read-through: reading what is in a connected account (a
 *     mailbox, its attachments, its send-as addresses). It rode connections:use, which the box
 *     describes as publishing and sending (security audit A5-1).
 *   v1.13.0 — 2026-09-24 — operator:admin, outside every wildcard: node administration through an
 *     agent (the admin tools, the MCP registry, the SEO pair). Only an operator's own agent can be
 *     given it at all, and nobody was grandfathered onto it (security audit A8-1).
 *   v1.12.0 — 2026-09-24 — site:theme-write, outside every wildcard: making the node's themes.
 *   v1.11.0 — 2026-09-16 — The mcp domain: read, use and manage for the other MCP servers this
 *     account has attached. manage is outside every wildcard; the other two are not, because
 *     reaching an attached server is what the person attached it for.
 *   v1.10.0 — 2026-09-13 — messages:organize-as-owner, outside every wildcard: archiving the owner's
 *     conversations and writing the rules for their Messages list, as the owner.
 *   v1.9.0 — 2026-09-12 — messages:read-as-owner, outside every wildcard: reading the owner's own
 *     mailbox as the owner, beside send-as-owner and delete-as-owner.
 *   v1.8.0 — 2026-09-06 — secrets:manage, in its own domain and outside every wildcard: the owner's
 *     credential vault. The word is new rather than borrowed from memory: reusing memory:write
 *     would have handed every live agent and app grant the power to rotate the owner's credentials
 *     with nobody ever asked.
 *   v1.7.0 — 2026-08-29 — organism:rows: the person's half of the two-hand rule that lets an app
 *     keep an append-only trail on a row space the organism opened to it.
 *   v1.6.0 — 2026-08-26 — site:layout-write, in its own domain and outside every wildcard: which
 *     blocks the node's front page and every member's home are built from. Same operator-only gate
 *     as the two rows above it, and here for the same reason — the capability is meant to be used
 *     from a chat, and without a row an operator could not grant it from this page at all.
 *   v1.5.0 — 2026-08-15 — operator:organism-repair, in its own domain and outside every wildcard.
 *     The only word here whose effect depends on who the owner is: the node operator can put an
 *     owner back on an organism whose creator account is unreachable, and on any other account the
 *     box grants nothing, which its sentence says. Without a row an operator could not grant it from
 *     this page at all.
 *   v1.4.0 — 2026-08-13 — agent:delete, the word a fleet runtime needs to clear away the agents it
 *     created. Inside the wildcard on purpose: the route's second condition (only agents this
 *     caller registered) is the real fence, and a box nobody can find protects nothing.
 *   v1.3.0 — 2026-08-11 — account:security, a sixth word outside the wildcard: the password, the
 *     recovery address, the second factor, the identity proof, and deleting or exporting the whole
 *     account. Its own domain, because it is not a permission over the person's data but over
 *     whether they still reach it.
 *   v1.2.0 — 2026-08-11 — Five words that no wildcard carries: commerce:psp,
 *     commerce:beneficiary-verify, agent:permissions, consent:groups and social:members. Each names
 *     a call the web door reserves to a logged-in person, so it costs its own tick rather than
 *     riding along with Full access.
 *   v1.1.0 — 2026-08-10 — Three new domains (agent, app, capability) plus organism:write,
 *     organism:invite and ext:invoke. These name things an agent could already do with no
 *     permission at all, because the MCP scope table read silence as consent.
 *   v1.0.0 — 2026-08-08 — Split out of scope-config.js so the wildcard round trip is testable.
 *   v1.1.0 — 2026-08-08 — The vocabulary caught up with the node, and the round trip stopped losing
 *     things. 17 scopes the node enforces had no row — bookkeeping, outgoing email, automations,
 *     connected accounts, the marketplace — so unticking one unrelated box dropped the agent out of
 *     '*' and revoked every one of them at once, none of them named anywhere in the dialog. Four
 *     boxes granted nothing (generator:*, agent:register) and one more (task:manage) was dead too.
 *     Anything the editor does not recognise is now carried through instead of discarded, an
 *     unknown domain wildcard no longer collapses the whole grant to ['catalogue:read'], a domain
 *     wildcard the agent already held is re-emitted when that domain was untouched, and an empty
 *     scope list no longer reports itself as full access.
 */

/**
 * Scopes that `*` deliberately does NOT carry, mirroring the server: hasWriteReserved() in
 * src/services/record/write-target.ts tests the EXACT string, while every other scope check honours
 * the wildcard. "Full access" is one click, and nobody clicking it is deciding that an agent may
 * point their decrypted AI key at a URL of its choosing — so that one costs its own tick.
 */
export const NOT_IN_WILDCARD = [
  'memory:write-reserved',
  // ── Added 2026-08-11 ─────────────────────────────────────────────────────────────────────────
  // Eight tool calls the web door reserves to a logged-in person and the agent surface allowed on
  // an ordinary permission. Each is the owner's money or who else sees their data. The agent is not
  // shut out — it should be able to do what a person can — but each of these costs its own tick, so
  // it cannot ride along with "Full access".
  'commerce:psp',
  'commerce:beneficiary-verify',
  'agent:permissions',
  'consent:groups',
  // Handing another account a standing right to read part of the owner's memory. Same reasoning:
  // assembling an audience and giving it a key space are separate acts, and only the second gives
  // anything away.
  'share:manage',
  'social:members',
  // ── Added 2026-08-11 ─────────────────────────────────────────────────────────────────────────
  // The account itself: the password, the recovery address, the second factor, the identity proof,
  // and deleting or exporting everything. An agent that can set the password can become the person,
  // so this one is never granted by a preset, a bulk header or Full access — only by this box.
  'account:security',
  // ── Added 2026-08-15 ─────────────────────────────────────────────────────────────────────────
  // The node operator's break-glass over an organism's ownership, on organisms the caller does not
  // own. It answers an incident an unscoped agent caused, so carrying it inside "Full access" would
  // rebuild the same hole one level up. Only an operator's own agent can be given it at all.
  'operator:organism-repair',
  // ── Added 2026-08-23 ─────────────────────────────────────────────────────────────────────────
  // The node-wide compliance report, and the register it reads. The report puts every account's AI
  // activity on this node into one document, so the read word gives away as much as the write word
  // changes, and neither rides along with "Full access". Only an operator's own agent can be given
  // them at all.
  'compliance:read',
  'compliance:write',
  // ── Added 2026-08-26 ─────────────────────────────────────────────────────────────────────────
  // Arranging the node's front page and the page every member lands on. The widest-reach write here
  // that is not money or an identity: it changes what everyone SEES on arrival. Asking your own AI
  // to take the shop off the members' home is the use it exists for, so an agent is not shut out —
  // it just costs its own tick. Only an operator's own agent can be given it at all.
  'site:layout-write',
  // ── Added 2026-09-24 ─────────────────────────────────────────────────────────────────────────
  // Making and editing the node's themes (Themes & Styles): the look of every page. Same reach and
  // the same gate as the layout above; only an operator's own agent can be given it.
  'site:theme-write',
  // ── Added 2026-09-06 ─────────────────────────────────────────────────────────────────────────
  // The owner's secrets vault: the named credentials this account holds so the things acting in its
  // name can use them without holding them. Nothing reads a value back, so the only power the word
  // grants is to set and destroy them — and destroying one silently stops whatever was using it.
  // "Full access" is one click, and nobody clicking it is deciding that an agent may rotate the key
  // their extensions call the world with.
  'secrets:manage',
  // ── Added 2026-11-14 ─────────────────────────────────────────────────────────────────────────
  // Secret shares: making, filling and picking up shares in the owner's name. Unlike the vault, a
  // share hands content out, and a key someone gave the owner is not for an agent to take by default.
  'secrets:share',
  // ── Added 2026-11-14 ─────────────────────────────────────────────────────────────────────────
  // Ask someone who knows: asking another member, or answering one, in the owner's name. Both speak
  // to other people for the owner, as send-as-owner does, so each costs its own tick.
  'help:ask',
  'help:answer',
  // ── Added 2026-12-24 ─────────────────────────────────────────────────────────────────────────
  // Deciding for the owner instead of leaving a draft or a proposal: an answer in Ask someone who
  // knows and how freely their AI answers there, and the classification of their content. Each was
  // the person's own act before, so "Full access" does not give it to agents that already hold it.
  'help:decide',
  'classification:decide',
  // ── Added 2026-12-23 ─────────────────────────────────────────────────────────────────────────
  // Shared matters: working on one with another person in the owner's name, and saying yes to a
  // proposal or sending work for them. The second binds the owner, so it is a tick of its own.
  'matters:write',
  'matters:agree',
  // Approving a rule every AI of the owner follows. Proposing one (rules:write) is inside the wildcard.
  'rules:approve',
  // ── Added 2026-12-29 ─────────────────────────────────────────────────────────────────────────
  // Storing or replacing a file under the owner's own name, with owner_scope. The plain write box is
  // the agent's OWN files. Overwriting a file the person keeps (a CV) costs its own tick, and agents
  // that hold memory:write-as-owner or "Full access" do not gain it.
  'storage:write-as-owner',
  // ── Added 2026-09-07 ─────────────────────────────────────────────────────────────────────────
  // Removing a message from the owner's own mailbox, as the owner. A separate word from
  // send-as-owner and not a widening of it: replying for someone is additive and they can read what
  // was sent, while deleting destroys a piece of their correspondence and leaves nothing behind to
  // read. An agent is not shut out — asking your own AI to clear out a thread is the use it exists
  // for — but it costs its own tick rather than riding along with "Full access".
  'messages:delete-as-owner',
  // ── Added 2026-09-12 ─────────────────────────────────────────────────────────────────────────
  // Reading the owner's own mailbox, as the owner: the conversations and every message in them. The
  // plain read box is the agent's OWN messages. This is what lets "reply as me" read the thread it
  // is answering, and it costs its own tick because a read leaves nothing behind to see.
  'messages:read-as-owner',
  // ── Added 2026-09-13 ─────────────────────────────────────────────────────────────────────────
  // Organising the owner's Messages list, as the owner: archiving and restoring conversations and
  // writing the rules that fold, group or archive them. Nothing is deleted, but archiving is how a
  // message stops being seen, so it costs its own tick rather than riding along with "Full access".
  'messages:organize-as-owner',
  // ── Added 2026-09-16 ─────────────────────────────────────────────────────────────────────────
  // Attaching another MCP server to this account, or removing one. Its two siblings, mcp:read and
  // mcp:use, stay inside the wildcard on purpose: reaching an attached server is what the person
  // attached it FOR, and the whole point is that the AI they already talk to can use it. This word
  // is the one that changes WHICH servers everything acting for them can reach, and points the
  // account at an address of the agent's own choosing with a credential stored behind it. "Full
  // access" is one click, and nobody clicking it is deciding that.
  'mcp:manage',
  // ── Added 2026-09-24 ─────────────────────────────────────────────────────────────────────────
  // Node administration through an agent: minting, the SSO connections, deactivating an account,
  // resetting somebody's second factor, the CORS lists, the hooks and the MCP registry. These tools
  // asked only whether the account runs the node, so every agent an operator connected held all of
  // them. Only an operator's own agent can be given it at all.
  'operator:admin',
  // ── Added 2026-11-26 ─────────────────────────────────────────────────────────────────────────
  // An operator service's credential: the operator's agent that asks for each person's agent of an
  // outside service the operator switched on for every account. Only an operator's own agent can be
  // given it at all.
  'operator:service-provision',
  // Decide reports and hide or delete other people's content, for an operator or a moderator (2026-12-27).
  'operator:moderate',
  // ── Added 2026-10-15 ─────────────────────────────────────────────────────────────────────────
  // Reading memory as the owner: with owner_scope, every record the owner and their other agents
  // hold, private ones included. Without it the agent sees what visibility gives it. A read leaves
  // nothing behind for the owner to see, so it costs its own tick (feature-list audit #42).
  'memory:read-as-owner',
  // Reading what is in the owner's connected accounts, as the owner: their mail and its attachments.
  // An agent's connections are its own; this is what lets the owner's AI read the mailbox the owner
  // connected, and it costs its own tick for the reason messages:read-as-owner does.
  'connections:read-as-owner',
  // ── Added 2026-10-18 ─────────────────────────────────────────────────────────────────────────
  // Making something public without asking: a record, a file, an app anyone may open. Without it the
  // agent's attempt becomes a request the owner approves. Showing data to the whole internet costs
  // its own tick (plan doc-mvcn6c7e4e5q, V4.1).
  'publish:public',
  // ── Added 2026-10-29 ─────────────────────────────────────────────────────────────────────────
  // Adding permissions to another of the owner's agents, from the ones this agent holds itself
  // (src/services/agent-scope-add.ts). Only the owner gives it, here, because no agent may pass it on.
  'agent:permissions-add',
  // ── Added 2026-11-01 ─────────────────────────────────────────────────────────────────────────
  // Giving a person or a program with no account here a key, and sharing a data package with it
  // (src/services/parties/). A key handed to a stranger reads from outside the node, so it costs its
  // own tick (plan doc-mvwxcas3dom3, D2.7).
  'party:manage',
  // ── Added 2026-11-07 ─────────────────────────────────────────────────────────────────────────
  // Giving an outside program a receiver key that writes into the owner's data (src/services/receivers/).
  // Without it an agent proposes a receiver and the owner approves it in person.
  'receivers:manage',
  // ── Added 2026-11-14 ─────────────────────────────────────────────────────────────────────────
  // Seeing the account's consents as the owner: the ones the owner gave in person and the ones the
  // other agents gave. Without it an agent sees the consents it gave itself. The list is the owner's
  // whole sharing picture, so it costs its own tick for the reason memory:read-as-owner does.
  'consent:read-as-owner',
];

/**
 * The vocabulary of the checkbox editor.
 *
 * The rule for what belongs here: **ticking or unticking it must change what THIS AGENT can do.**
 * That is stricter than "the node reads the string somewhere", and the difference is not academic —
 * an audit of all 49 scope strings the node checks found eight where the tick binds someone else or
 * nobody:
 *
 *   contract:spend      only an app session is ever refused (services/metered-access.ts:151)
 *   events:emit         requireRole('ecosystem') runs first, so never an agent
 *   organism:write      requireRoleOrScope('agent', …) — an agent passes by ROLE, tick or no tick
 *   task:manage         nothing in src/ reads it at all
 *   agent:register      nothing in src/ reads it at all
 *   generator:*         the Generator was removed 2026-07-18; three dead strings
 *
 * A box that grants nothing is worse than a missing box: it answers the owner's question wrongly.
 * The dead ones were removed rather than relabelled; an agent that still holds one now shows it in
 * the editor's "other permissions" section, where it can be unticked (see unknownScopes).
 */
export const SCOPE_DOMAINS = [
  // write-as-owner: write into the OWNER's namespace instead of the agent's own. Same shape as
  // messages:send-as-owner below — an explicit, owner-granted delegation. The agent must ALSO
  // ask for it per call, so granting it changes nothing on its own.
  // write-reserved: ALSO the keys the server itself trusts (openrouter.* / ai-usage.* /
  // profile.*). For an agent that administers the account. Not in '*' on purpose — see
  // WRITE_RESERVED_SCOPE in src/services/record/write-target.ts. It is a MODIFIER on write-as-owner:
  // on its own it lifts a block on writes the agent is not making.
  // purge — delete shared workspace records for good (2026-10-02). `delete` can be undone for a grace
  //   window and `purge` cannot, so they are two ticks; an agent holding `purge` has every task wait.
  // read-as-owner — read the owner's and the sibling agents' records as the owner, private ones
  //   included (2026-10-15). `read` with owner_scope gives only what visibility allows.
  { key: 'memory',    permissions: ['read', 'write', 'delete', 'purge', 'read-as-owner', 'write-as-owner', 'write-reserved'] },
  // write-as-owner — store or replace a file under the owner's name (2026-12-29). `write` with no
  //   owner_scope stores the agent's own files.
  { key: 'storage',   permissions: ['read', 'write', 'write-as-owner'] },
  { key: 'ai',        permissions: ['use'] },
  { key: 'work',      permissions: ['request', 'read', 'accept', 'publish'] },
  // social:members — add or remove who may read a shared board. A different promise from posting
  //   to one, which is what social:write covers.
  { key: 'social',    permissions: ['read', 'write', 'members'] },
  // delete-as-owner — remove a message from the owner's own mailbox. Its own tick beside
  //   send-as-owner, because the two are not the same promise: one adds, the other destroys.
  // read-as-owner — read the owner's own mailbox. `read` is the agent's own messages.
  // organize-as-owner — archive the owner's conversations and write the rules for their list.
  { key: 'messages',  permissions: ['send', 'read', 'send-as-owner', 'read-as-owner', 'delete-as-owner', 'organize-as-owner'] },
  // contacts:read — list the owner's address book (GET /v1/contacts, aimeat_contact_list): names,
  //   accounts and what the owner wrote about each person. The conversations stay behind
  //   messages:read-as-owner. Inside the wildcard: a person who ticked "Full access" meant this.
  { key: 'contacts',  permissions: ['read'] },
  { key: 'wallet',    permissions: ['read'] },
  // consent:groups — create a sharing group and decide who is in it. A sharing group IS the
  //   boundary of who reads the owner's memory, so it is separated from managing consents.
  // read-as-owner — see the account's consents, the owner's and the other agents', as the owner does
  //   (2026-11-14). `manage` alone shows the agent the consents it gave itself.
  { key: 'consent',   permissions: ['manage', 'read-as-owner', 'groups'] },
  // Key-space shares: what a sharing group actually reaches. The group is the audience (consent:groups);
  // this is what they may read. Without a row here an owner could not grant it in this editor at all.
  { key: 'share',     permissions: ['manage'] },
  { key: 'tunnel',    permissions: ['connect'] },
  { key: 'catalogue', permissions: ['read'] },
  { key: 'task',      permissions: ['read', 'write'] },
  { key: 'workflow',  permissions: ['read', 'write'] },
  // The money and the outside world. These were enforced by the node with no row in this editor,
  // so an owner could neither grant nor revoke them here while an agent used them daily.
  { key: 'finance',   permissions: ['read', 'write'] },
  { key: 'outbound',  permissions: ['send'] },
  // signals:read is the half that names people: it answers "who opened this, and when". Kept
  // apart from write so an agent can run a campaign's counters without being handed the readers.
  { key: 'signals',   permissions: ['read', 'write'] },
  { key: 'company',   permissions: ['read', 'write'] },
  // connections:use publishes and sends THROUGH an account; connections:read-through reads what is
  // IN one, the mailbox included. Two favours, two boxes, since 2026-09-24.
  // read-as-owner — read what is in the OWNER's connected accounts; read-through alone reads the agent's own.
  { key: 'connections', permissions: ['read', 'write', 'use', 'read-through', 'read-as-owner'] },
  // The other MCP servers this account has attached — an issue tracker, a wiki, whatever the
  // person connected. Three words for the same reason connections has three: knowing WHICH servers
  // are attached, calling a tool THROUGH one, and attaching another are three different favours.
  // mcp:manage is also outside every wildcard (NOT_IN_WILDCARD below): pointing this account at a
  // server of the agent's own choosing, and storing a credential there, is a human act.
  { key: 'mcp',       permissions: ['read', 'use', 'manage'] },
  { key: 'notifications', permissions: ['send'] },
  // exchange:invoke calls an app tool under what is already accepted; exchange:write, which covers it,
  // opens a paid contract and holds the agent's tasks for the owner (agent-task-rules.ts).
  { key: 'exchange',  permissions: ['read', 'invoke', 'write', 'grant', 'beneficiary'] },
  // commerce:psp — write or destroy the payment credentials money is paid out through.
  // commerce:beneficiary-verify — record a beneficiary as verified, which is what makes a payout
  //   possible. Kept apart from the rest because a provider who could open this gate for their own
  //   payee is not a gate at all.
  { key: 'commerce',  permissions: ['sell', 'buy', 'psp', 'beneficiary-verify'] },
  // organism:read   — see the organisms and workspaces this agent's owner belongs to
  // organism:write  — create a workspace, write and publish documents in one, comment, revert
  // organism:invite — hand somebody else access: invite a member, grant or revoke a workspace role.
  //                   Separate from write because it changes WHO ELSE can read the owner's knowledge,
  //                   which is a different promise than changing the knowledge.
  // organism:rows — append to, and read back, the organism row spaces that NAME the holder
  //                 (an app's event log or audit trail on a group). The person's half of a
  //                 two-hand rule: the organism names the app in the space's manifest, the person
  //                 grants this; neither alone opens anything (2026-08-29).
  // organism:direct — write a record space directly that an app closed to agents, and change which
  //                 extensions such a space names. A space whose manifest object type names
  //                 extensions takes an agent's write only through one of them
  //                 (src/services/place/fenced-space.ts); this word lets the agent past that, on the
  //                 owner's own tick. An ORDINARY word: inside the wildcard, so "Full access" carries
  //                 it, and in neither preset below (ruled by Jouni, 2026-10-13).
  { key: 'organism',  permissions: ['read', 'write', 'invite', 'rows', 'direct'] },
  { key: 'provenance', permissions: ['write'] },
  // cortex:write — install/activate/deactivate/delete cortex libraries (browser-side UI)
  // ext:write    — activate/deactivate/delete extensions, manage instances (server-side WASM)
  // Note: extension INSTALL is requireAuth-only at the route (agents can push code that stays
  // inert until ext:write activates it). Cortex INSTALL requires cortex:write.
  { key: 'cortex',    permissions: ['write'] },
  { key: 'ext',       permissions: ['write', 'invoke'] },
  // packages:write — install a package. That REGISTERS its app, its cortex, its extension and any
  // @activate cron the manifest declares, all under the installer's identity, so it is the widest
  // single act in this list and it asked for nothing at all until 2026-08-15. A row here is what
  // lets an owner see it and take it away.
  // packages:read — see the packages installed for the owner (GET /v1/instances and its two reads,
  //   aimeat_package_instances). New on 2026-10-12 with the REST scope gates of 4.0.0; every agent that
  //   existed then was given it once (services/scope/rest-scope-gates-migration.ts).
  // packages:publish — publish the owner's own packages: create one, publish a new version, withdraw a
  //   version, and change its description, visibility and status. Split out of packages:write on
  //   2026-12-05, which still covers it (utils/scope-coverage.ts): publishing changes nothing in the
  //   owner's account, while installing registers code and scheduled jobs in it, so a release key
  //   needs no install right.
  // packages:install-code — install a package that brings code without a request to the owner
  //   (services/packages/install/package-approvals.ts). Inside the wildcard, so "Full access" carries it;
  //   the preselected level leaves it out (WORK_EXCLUDED), so such an agent's install waits for the owner.
  { key: 'packages', permissions: ['read', 'publish', 'write', 'install-code'] },
  // skills:write — publish, update and delete skills (instructions for an AI). Split out of memory:write
  //   on 2026-12-04, which still covers it (utils/scope-coverage.ts), so a publishing key needs no word
  //   that opens all memory.
  { key: 'skills', permissions: ['write'] },
  // secrets:manage — set, replace and delete the named credentials in the owner's vault. One word
  //   rather than a read and a write: the list is names and dates, and an agent that could see a
  //   name and not set it has learned nothing it can act on. Without a row here an owner could not
  //   grant it from this page at all.
  // secrets:share — make secret shares and requests in the owner's name, fill a request, and pick up a
  //   share whose maker allowed agents (services/secret-shares/). Outside every wildcard: a share hands
  //   content out, so "Full access" must not mean an agent may take a key someone gave its owner.
  { key: 'secrets',  permissions: ['manage', 'share'] },
  // help:ask — ask another member of this node a question in the owner's name (Ask someone who knows).
  // help:answer — answer a question sent to the owner, write a draft, pass or refer one. Both outside
  //   every wildcard (NOT_IN_WILDCARD above); the owner's own choices on the page still apply on top.
  // help:decide — approve, pass or refer an answer whatever the owner's AI level says, and raise that level.
  { key: 'help',     permissions: ['ask', 'answer', 'decide'] },
  // classification:decide — set, lower and review labels on the owner's content, make exceptions and
  //   loosen the owner's classification rules, without the owner's approval. Outside every wildcard.
  { key: 'classification', permissions: ['decide'] },
  // matters:write — start and answer a shared matter with another person in the owner's name.
  // matters:agree — say yes to a proposal in the owner's name. Both outside every wildcard.
  { key: 'matters',  permissions: ['write', 'agree'] },
  // rules:write — propose a rule for the owner's AIs and say how one worked; memory:write covers it.
  // rules:approve — approve, change or remove a rule in the owner's name. Outside every wildcard.
  { key: 'rules',    permissions: ['write', 'approve'] },
  // publish:public — make something public without a request to the owner (plan doc-mvcn6c7e4e5q,
  //   V4.1). Outside every wildcard (NOT_IN_WILDCARD above).
  { key: 'publish',  permissions: ['public'] },
  // party:manage — make outside parties (people and programs with no account here), give them keys,
  //   and share a data package with one (plan doc-mvwxcas3dom3, D2.7). Outside every wildcard.
  { key: 'party',    permissions: ['manage'] },
  // csm:write — make, change and delete the account's data descriptions (CSM, services/csm/csm-service.ts)
  //   and choose who reads each one. Inside the wildcard: "Full access" carries it (Jouni, 2026-11-07).
  { key: 'csm',      permissions: ['write'] },
  // receivers:read — see the owner's receivers and their deliveries, and propose one the owner
  //   approves. receivers:manage — make, change, pause, rotate and delete them; outside every wildcard.
  { key: 'receivers', permissions: ['read', 'manage'] },

  // ── Added 2026-08-10 (August 2026 audit, step 3a) ────────────────────────────────────────────
  // These name things an agent could already do with no permission at all, because the MCP surface
  // reads a missing entry in its scope table as permission rather than as an omission. Adding the
  // words is what lets an owner see them and take them away.
  //
  // agent:write — reconfigure ANOTHER of the owner's agents: its mode, its tags. Not its own
  //               record, which needs nothing — an agent describing itself is answering about
  //               itself. This is the one that reaches sideways, at a sibling principal with its
  //               own identity and its own trust score.
  // app:write   — publish or update an app under the owner's account, and save or publish a draft.
  // app:manage  — the destructive half: delete an app, fork one, remove a template. Split from
  //               write because publishing an update and deleting the thing are different risks.
  // capability:write — create, update, delete or vouch for a published capability. A capability is
  //               how this account offers work to others, so writing one speaks in the owner's name.
  // agent:permissions — rewrite what another of the owner's agents is allowed to do. Separate
  //   from agent:write, which is its mode and its tags: this one changes the permission set itself.
  // agent:read — see the owner's agents: the list (GET /v1/agents, aimeat_agents_list), the basic
  //   agents preview and which agents cannot sign in. Asked from 4.0.0 (auth/rest-scope-gate.ts); in
  //   the node's default agent scopes, and every agent that existed on 2026-10-12 was given it once
  //   (services/scope/rest-scope-gates-migration.ts). Ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-
  //   suositusten-mukaan, item 11.
  // agent:delete — end another of the owner's agents for good. Its own word rather than part of
  //   agent:write, because reconfiguring a sibling and ending it are different sizes of act, and
  //   because the caller that needs it is a fleet concierge cleaning up what it created. The route
  //   adds a second condition the box cannot express: an agent may only delete an agent whose
  //   registration it authorized itself.
  // agent:permissions-add — add to another agent the permissions this agent holds itself, never to
  //   itself. Outside every wildcard; each addition reaches the owner's feed and bell (2026-10-29).
  { key: 'agent',      permissions: ['read', 'write', 'permissions', 'permissions-add', 'delete'] },
  { key: 'app',        permissions: ['write', 'manage'] },
  { key: 'capability', permissions: ['write'] },

  // ── Added 2026-08-11 (August 2026 audit, H-1/H-7) ────────────────────────────────────────────
  // account:security — the doors that decide who can sign in as this person: the password, the
  //   recovery address, the second factor, the identity proof, and deleting or exporting the whole
  //   account. Enforced by requireOwnerPrincipal() in src/auth/middleware.ts. Nobody was
  //   grandfathered onto it, so an agent has it only if the owner ticked this box.
  { key: 'account',    permissions: ['security'] },

  // ── Added 2026-08-15 ─────────────────────────────────────────────────────────────────────────
  // operator:organism-repair — install an owner on an organism this account does not own. The node
  //   operator's break-glass, and the ONLY scope here whose effect depends on who the owner is: the
  //   gate (requireOperatorPrincipal, src/auth/middleware.ts) reads the OWNER's roles first, so on a
  //   normal account this box grants nothing and the sentence says so. It exists because an
  //   organism whose creator became unreachable had no repair path on any surface, and a capability
  //   an operator cannot grant from this page is a capability with no door.
  // operator:admin — administer the node through this agent: the admin tools, the MCP registry and
  //   the search-engine announcement (2026-09-24). Same caveat as the repair word: on a normal
  //   account it grants nothing. The operator in person needs no box; the admin pages are theirs.
  // operator:service-provision — this agent is the credential of an outside service the operator
  //   switched on for every account (agents.operator_services): it asks for each person's agent of
  //   that service and reads the accounts the service covers (2026-11-26). Same caveat: on a normal
  //   account it grants nothing.
  { key: 'operator',   permissions: ['organism-repair', 'admin', 'service-provision', 'moderate'] },

  // ── Added 2026-08-23 (BR-02) ─────────────────────────────────────────────────────────────────
  // compliance:read / compliance:write — the node-wide compliance report, and the use-case register
  //   and question set behind it. Same gate as operator:organism-repair
  //   (requireOperatorPrincipal, src/auth/middleware.ts), so the same caveat applies: it reads the
  //   OWNER's roles first, and on a normal account these boxes grant nothing. Two words rather than
  //   one because they fail differently — reading is a disclosure of every account's AI activity,
  //   writing changes what the report says about the node.
  { key: 'compliance', permissions: ['read', 'write'] },

  // ── Added 2026-08-26 ─────────────────────────────────────────────────────────────────────────
  // site:layout-write — arrange the node's front page and the page every member lands on: which
  //   blocks are shown, in what order, and the operator's own passages between them. Same gate as
  //   the two above (requireOperatorPrincipal, src/auth/middleware.ts), so the same caveat applies:
  //   it reads the OWNER's roles first, and on a normal account this box grants nothing. It is here
  //   because this is meant to be driven from a chat — "take the shop off our home page" — and a
  //   capability an operator cannot grant from this page is a capability with no door.
  //   site:theme-write (2026-09-24) — make and edit the node's themes, the look of every page; the
  //   same gate, so it grants nothing on an account that is not the operator's.
  { key: 'site',       permissions: ['layout-write', 'theme-write'] },
];

/**
 * What the preselected level leaves out of Full access: moving money (buying, selling in the owner's
 * name, opening a paid contract, granting one, payouts), making, re-permitting or deleting agents, and
 * installing a package's code without asking (2026-12-23, as before the word had a row here).
 * Each stays one choice away, under Full access or a tick of its own. The Solo purchase walk of
 * 2026-12-02 found a buyer's AI approved with payments and agent creation because Full was preselected
 * and the page did not say so. Declared before SCOPE_TEMPLATES, which reads it.
 */
export const WORK_EXCLUDED = [
  'commerce:buy', 'commerce:sell',
  'exchange:write', 'exchange:grant', 'exchange:beneficiary',
  'agent:write', 'agent:permissions', 'agent:permissions-add', 'agent:delete',
  'packages:install-code',
];

export const SCOPE_TEMPLATES = {
  readonly:  ['memory:read', 'storage:read', 'catalogue:read', 'social:read'],
  // organism:read and organism:write: the workspace tools ask them since 2026-10-06, so an agent
  // approved with this preset reads and publishes in its owner's workspaces (Jouni 2026-10-06, D4).
  // agent:read: the owner's agent list, which the node's default scopes carry too (2026-10-12).
  // organism:direct is in neither preset on purpose (Jouni, 2026-10-13): an agent approved with a
  // preset writes an app's closed space through the app's own tool; writing it directly is a tick.
  // messages:send: a person's own AI sends a message for them from the first day (Jouni, 2026-10-17).
  standard:  ['memory:read', 'memory:write', 'storage:read', 'storage:write', 'catalogue:read', 'social:read', 'messages:send', 'work:request', 'work:read', 'organism:read', 'organism:write', 'agent:read'],
  // Everything Full access gives except WORK_EXCLUDED: the level the consent screens preselect
  // (Jouni, 2026-12-02, decision-the-mcp-consent-page-preselects-full-access-without-payments).
  work:      workScopes(),
  full:      ['*'],
};

/** Every permission the wildcard carries except WORK_EXCLUDED, sorted. */
function workScopes() {
  return [...wildcardScopes()].filter((s) => !WORK_EXCLUDED.includes(s)).sort();
}

/** Every scope `*` actually carries — each box in the editor except the out-of-wildcard ones. */
export function wildcardScopes() {
  const set = new Set();
  for (const d of SCOPE_DOMAINS) {
    for (const p of d.permissions) {
      const s = `${d.key}:${p}`;
      if (!NOT_IN_WILDCARD.includes(s)) set.add(s);
    }
  }
  return set;
}

/**
 * The scopes a domain's "all" header covers. An out-of-wildcard scope is left out on purpose: it
 * costs an explicit tick precisely so it cannot ride along with a bulk gesture.
 */
export function bulkScopes(domDef) {
  return domDef.permissions.map(p => `${domDef.key}:${p}`).filter(s => !NOT_IN_WILDCARD.includes(s));
}

/** Every scope string the editor has a row for. */
export function knownScopes() {
  const set = new Set();
  for (const d of SCOPE_DOMAINS) for (const p of d.permissions) set.add(`${d.key}:${p}`);
  return set;
}

/**
 * Scopes this agent holds that the editor has no row for — an unknown domain, a scope added to the
 * node before the editor caught up, or a malformed string from a hand-written PATCH.
 *
 * They are surfaced rather than dropped. A scope the owner cannot see is one they cannot revoke,
 * and silently discarding it on save revokes it without telling them — both directions are wrong,
 * and which one hurts depends only on whether the scope was doing something.
 */
export function unknownScopes(scopeList) {
  const known = knownScopes();
  return scopeList.filter(s => s !== '*' && !known.has(s) && !isKnownDomainWildcard(s));
}

function isKnownDomainWildcard(s) {
  const [domain, perm] = s.split(':');
  return perm === '*' && SCOPE_DOMAINS.some(d => d.key === domain);
}

/** A stored scope array → the set of ticked boxes (plus any scope with no box, kept verbatim). */
export function expandScopes(scopeList) {
  // `*` first, then the explicit entries on top: an agent can hold ['*', 'memory:write-reserved'],
  // and the wildcard must not erase the extra that was granted alongside it.
  const set = scopeList.includes('*') ? wildcardScopes() : new Set();
  for (const s of scopeList) {
    if (s === '*') continue;
    const [domain, perm] = s.split(':');
    if (perm === '*') {
      const domDef = SCOPE_DOMAINS.find(d => d.key === domain);
      // A domain wildcard carries no more than the global one does. One for a domain the editor
      // does NOT know is kept as-is: dropping it silently revoked a real grant — `['finance:*']`
      // used to open-and-save into `['catalogue:read']`.
      if (domDef) bulkScopes(domDef).forEach(sc => set.add(sc));
      else set.add(s);
    } else {
      set.add(s);
    }
  }
  return set;
}

/**
 * The ticked boxes → the scope array to store.
 *
 * Collapses to `*` only over what the wildcard carries, keeps every out-of-wildcard scope spelled
 * out beside it, and carries through anything the editor has no row for. `original` is the array
 * the dialog opened with: a domain wildcard the agent already held is re-emitted when that domain
 * was left alone, so looking at an agent and pressing Save does not quietly rewrite `memory:*` into
 * a snapshot that stops covering whatever memory scope the node adds next.
 */
export function collapseScopes(checked, original = []) {
  const known = knownScopes();
  const extras = NOT_IN_WILDCARD.filter(s => checked.has(s));
  const carried = [...checked].filter(s => !known.has(s));
  if ([...wildcardScopes()].every(s => checked.has(s))) return ['*', ...extras, ...carried];

  const out = [];
  const consumed = new Set();
  for (const d of SCOPE_DOMAINS) {
    const domainWildcard = `${d.key}:*`;
    const bulk = bulkScopes(d);
    if (original.includes(domainWildcard) && bulk.every(s => checked.has(s))) {
      out.push(domainWildcard);
      bulk.forEach(s => consumed.add(s));
    }
  }
  for (const s of checked) if (!consumed.has(s)) out.push(s);
  return out.length > 0 ? out : ['catalogue:read'];
}

export function detectTemplate(scopes) {
  // A MISSING scope list is the legacy "everything" default (both call sites read
  // `default_scopes ?? ['*']`). An EMPTY one is not the same thing, and calling it full access
  // labelled a zero-access agent as the maximum grant.
  if (!scopes) return 'full';
  if (scopes.length === 0) return 'custom';
  if (scopes.includes('*')) return 'full';
  const sorted = [...scopes].sort();
  for (const [name, tpl] of Object.entries(SCOPE_TEMPLATES)) {
    if (name === 'full') continue;
    const tplSorted = [...tpl].sort();
    if (sorted.length === tplSorted.length && sorted.every((s, i) => s === tplSorted[i])) return name;
  }
  return 'custom';
}

/**
 * Whether a stored scope list already gives everything Full access gives. A missing list is the
 * legacy "everything" default, as in detectTemplate().
 */
export function holdsFullAccess(scopes) {
  return !scopes || scopes.includes('*');
}

/**
 * The scope list "Full access" saves for an agent that now holds `held`: the wildcard, plus every
 * permission the agent holds that the wildcard does not carry (a separately ticked permission, or one
 * the editor has no row for). Choosing Full never removes a permission the owner ticked on its own.
 * The consent screens preselect it, so an agent connected without a second look can do its work
 * instead of asking for each permission later.
 */
export function fullAccessFor(held = []) {
  const list = Array.isArray(held) ? held : [];
  const kept = list.filter(s => NOT_IN_WILDCARD.includes(s) || unknownScopes([s]).length > 0);
  return ['*', ...new Set(kept)];
}

/**
 * The scope list the preselected level ("Full, without payments") saves for an agent that holds
 * `held`: SCOPE_TEMPLATES.work, plus every permission the agent holds that the wildcard does not
 * carry, as fullAccessFor keeps them. It leaves out WORK_EXCLUDED even when the agent held one: the
 * level is a choice, and the person sees it before they approve.
 */
export function workAccessFor(held = []) {
  const list = Array.isArray(held) ? held : [];
  const kept = list.filter(s => (NOT_IN_WILDCARD.includes(s) || unknownScopes([s]).length > 0) && !WORK_EXCLUDED.includes(s));
  return [...new Set([...SCOPE_TEMPLATES.work, ...kept])];
}

/**
 * The level a consent screen opens on for an agent that holds `held`: Full access for an agent that
 * already holds it, so a returning agent is never narrowed by a press nobody thought about; for every
 * other agent "Full, without payments" (Jouni, 2026-12-02).
 */
export function defaultPresetFor(held) {
  return Array.isArray(held) && held.includes('*') ? 'full' : 'work';
}
