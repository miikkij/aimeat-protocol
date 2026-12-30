/**
 * @file src/data/builtin-skills.runbooks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two built-in runbooks: `aimeat-node-operations` (an operator inspecting the node)
 *   and `manage-my-agents` (an owner looking after their own agents).
 *
 *   Moved out of builtin-skills.ts unchanged on 2026-09-25, when one added line put that file past
 *   the 800-line limit. The two sit together because they answer the same kind of question from
 *   the two sides of the account: what does the node hold, and what do my agents hold.
 * @structure RUNBOOK_SKILL_ENTRIES (two skills, in the order builtin-skills.ts listed them)
 * @usage
 *   import { RUNBOOK_SKILL_ENTRIES } from './builtin-skills.runbooks.js';
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-30 -- metadata.mcp_list "false": off the MCP list, still in the handbook.
 *   2026-12-26 -- A feature turned off is off at once, and on at the next start (security review portion U8).
 *   2026-12-25 -- manage-my-agents: steering another agent's task, its directives, its capability test and
 *     the permissions its work may start with (security review, items E1.2 to E1.5).
 *   2026-12-24 -- manage-my-agents: what a service read of the owner's entries is in aimeat_home_feed
 *     (security review, item 49.5).
 *   2026-12-29 -- manage-my-agents: aimeat_connector_remove when a computer was sold or lost.
 *   2026-12-22 -- node-operations: aimeat_admin_stats names the accounts over a quota (Jouni, 2026-12-22).
 *   2026-12-20 -- manage-my-agents: a connected crew runtime counts what a proposal's tools need (scope_check).
 *   2026-12-20 -- manage-my-agents: a computer for agents with a crew definition gets crewaimeat by
 *     its README instead of the two commands.
 *   2026-12-20 -- manage-my-agents names `npx aimeat connect serve --http` for a worker's computer;
 *     without --http the computer never connects. A proposed agent is ordered to a computer that runs
 *     crewaimeat (`crew_def` in its features, `crew_runtime.present` on the agent).
 *   2026-12-24 -- node-operations: an operator's agent changes the sign-in settings either way;
 *     manage-my-agents: aimeat_agent_start with a reach, and drill_minutes (security review, items 50.5a
 *     and 50.5c).
 *   2026-12-17 -- manage-my-agents: agents that report one program hash share one decision, so
 *     the person is told every agent and command under it (decision 2026-12-17, F-9a22ea9dc4).
 *   2026-12-16 -- node-operations: aimeat_admin_agents answers the permissions each agent's owner approved,
 *     and an agent's own morsel balance is 0 (portion 17, coherence C7).
 *   2026-12-15 -- manage-my-agents: a private record read without memory:read-as-owner answers
 *     READ_AS_OWNER_REQUIRED, and a list says `omitted` (seventh chat walk).
 *   2026-12-15 -- manage-my-agents: a dispute of work between two servers is ruled on the requester's server (federation phase 5.3).
 *   2026-12-13 -- manage-my-agents: an agent's identities in other systems and its capability map.
 *   2026-12-13 -- manage-my-agents: a change to a public record or file waits in one grouped request (public-update).
 *   2026-12-06 -- node-operations: the inventory's import, invite and ask actions and the approved-programs settings; manage-my-agents: stop with reach and dry_run, a managed agent's scopes_now and left-out refusals, and agent mandates (aimeat_mandate, mandate on aimeat_dm_send).
 *   2026-12-05 -- manage-my-agents: an agent the owner's organisation manages (managed_by).
 *   2026-12-05 -- node-operations: aimeat_admin_agents with view "inventory", and what that inventory cannot say.
 *   2026-12-03 -- Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-12-03 -- The EU security classes join TL and NATO among the classes an outside model never reads.
 *   2026-12-02 -- manage-my-agents: an agent made from an approved proposal starts by itself, and a
 *     task that waits for the owner is in aimeat_home_waiting as kind agent_task.
 *   2026-11-27 -- node-operations: an operator service's id is reserved for it while the entry exists.
 *   2026-11-27 -- manage-my-agents: an operator service is switched on for the owner's account, not "for everyone".
 *   2026-11-26 -- Phase 2 of the operator services: node-operations names audience, required, the private read
 *     and the per-account switch; manage-my-agents says a required agent is the operator's, and the private read.
 *   2026-11-26 -- manage-my-agents: set_by_operator carries the operator's description, the answer to "what
 *     is this agent"; node-operations: an entry's description is required.
 *   2026-11-26 -- node-operations: an outside service for every account (agents.operator_services,
 *     aimeat_admin_service_access); manage-my-agents: an agent the operator set up (set_by_operator), and
 *     what removing it does.
 *   2026-11-19 -- manage-my-agents: an app's start of a waiting task, and task_start_app_waits on
 *     aimeat_agent_task_start_set.
 *   2026-11-15 -- node-operations: a dispute that waits for a ruling, with aimeat_admin_disputes and
 *     aimeat_admin_dispute_rule.
 *   2026-11-15 -- node-operations: aimeat_admin_teams, every team as counts only (team setup T16).
 *   2026-11-15 -- manage-my-agents: a new agent has two ways in. aimeat_agent_propose for an agent this
 *     node makes and runs, device authorization for an AI the owner already runs elsewhere; the
 *     closing line had named device authorization alone, against the skill's own first section.
 *   2026-11-12 -- manage-my-agents: another agent's waiting tasks (aimeat_task_list target_agent_name,
 *     aimeat_task_delete), removing an agent the AI registered (aimeat_agent_delete), and which
 *     permissions make a proposed agent's tasks wait for the owner
 *     (wish-the-owner-s-ai-can-remove-an-agent-end-its-task-and-delete-a).
 *   2026-11-05 -- aimeat-node-operations: replacing the data key, with aimeat_admin_key_reencrypt
 *     (codebase analysis 2026-11-03, decision 4a of 2026-11-05).
 *   2026-11-02 -- aimeat-node-operations: the go-live walk names auth.sign_in_lockout, off by default.
 *   2026-11-02 -- aimeat-node-operations: the go-live walk reads the two sign-in policy settings
 *     (auth.two_step_required, auth.password_sign_in), and says an AI may tighten them, not loosen them.
 *   2026-11-01 -- aimeat-node-operations: "Before the node goes online", the go-live walk an operator's
 *     AI makes with the admin tools (wish-it-adoption-package-and-go-live-checklist-for-an-aimeat-node).
 *   2026-10-31 — manage-my-agents: approval_url is the proposal's own page, and a proposal may carry
 *     its clock (`schedule`), which the approval starts it on (v31 K47, K51).
 *   2026-10-31 — manage-my-agents: each computer's `programs` in aimeat_connector_list, and
 *     aimeat_connector_program_set only on the owner's answer
 *     (wish-koneen-ohjelmaluettelo-nodeen-sallitut-ja-hyv-ksynt-odottava).
 *   2026-10-28 — manage-my-agents: an agent holding all permissions keeps them; the node never narrows
 *     it by itself, and the AI narrows it only on the owner's word, saying what it takes away.
 *   2026-10-25 — aimeat-node-operations: aimeat_admin_config lists every node setting (section, q), and
 *     aimeat_admin_config_set changes them; a setting that applies at restart is said so.
 *   2026-10-23 — manage-my-agents: content whose classification refuses an outside model reaches only
 *     an agent whose runtime report says llm "local" (plan doc-mvlftkh9zmc9 C3.4).
 *   2026-10-21 — manage-my-agents: an `owner_scope` read or list leaves out an organism's records when
 *     that organism does not let the agent in, as a read of the key does (secaudit 2026-10, v57).
 *   2026-10-19 — manage-my-agents: an agent's picture (`avatar` on aimeat_agents_list and
 *     aimeat_agent_profile, agent.avatar, the owner's PUT/DELETE .../avatar).
 *   2026-10-18 — manage-my-agents: the node narrows an agent holding all permissions by itself after two
 *     weeks of record, instead of holding its tasks, and the owner hears of every new refusal in the
 *     bell and by email (services/scope-auto-narrow.ts, services/permission/permission-ask-notice.ts).
 *   2026-10-18 — manage-my-agents: a change with no level gets the node's starting level, and a new agent may start unlisted (plan doc-mvcn6c7e4e5q, V5).
 *   2026-10-18 — manage-my-agents: a stored file made public, and a bulk write or an import, wait for
 *     the owner the same way (publish_requests per record; plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-18 — manage-my-agents: `invites_people` on an agent row, and that the owner is told
 *     (wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien).
 *   2026-10-18 — manage-my-agents: publish:public, and what a write that makes a record public answers
 *     without it (plan doc-mvcn6c7e4e5q, V4.6).
 *   2026-10-17 — manage-my-agents: a refusal is answered with the one-press allow address
 *     (/v1/allow?agent=&need=), a powerful permission with the agent's page.
 *   2026-10-15 — manage-my-agents: an owner_scope read of a private record takes memory:read-as-owner
 *     (feature-list audit #42).
 *   2026-10-15 — manage-my-agents: `refusals_unreadable: true` on an agent row means the refusals
 *     could not be read, not that there are none (feature-list audit #30).
 *   v1.13.0 — 2026-10-14 — manage-my-agents: `tunnel_enabled: false` from aimeat_connector_list means
 *     this node takes no computers; the agent says the operators must turn it on and restart.
 *   v1.12.0 — 2026-10-12 — manage-my-agents: listing agents needs agent:read from node 4.0.0.
 *   v1.11.0 — 2026-10-11 — manage-my-agents: stop an agent and start it again (aimeat_agent_stop,
 *     aimeat_agent_start), and what a stop does, in the words to say to the owner.
 *   2026-10-11 — The word a person reads for a connector is "computer" (laptop, server, cloud, AIMEAT instance), never "machine" (Jouni, 2026-10-11).
 *   v1.10.0 — 2026-10-10 — manage-my-agents: with more than one connector, aimeat_connector_list names
 *     the machines and the proposal's `connector` says which one runs the worker.
 *   v1.9.2 — 2026-10-05 — aimeat-node-operations: operator:admin also opens the REST admin routes, and
 *     an operator act in another person's account shows in that person's account feed (secaudit
 *     2026-10, C2).
 *   v1.9.1 — 2026-10-02 — manage-my-agents: a memory:read refusal of a crew agent is given, not
 *     declined; without it the agent never starts.
 *   v1.9.0 — 2026-10-02 — manage-my-agents: a worker on the owner's computer uses their settings and
 *     their own key only when its model choice is this node; otherwise the computer's key. Its own
 *     runtime report needs no agent:write, like its own tags.
 *   v1.8.0 — 2026-10-02 — manage-my-agents: an agent with all permissions waits after two weeks of record,
 *     and aimeat_agent_scope_narrow narrows it to what it used.
 *   v1.7.1 — 2026-10-02 — manage-my-agents: an agent's own tags need no agent:write, and an older
 *     refusal of it for its own tags is declined, not granted.
 *   v1.7.0 — 2026-10-02 — manage-my-agents: "starts work by itself" is aimeat_agent_task_start_set, and
 *     a waiting task is started on the owner's word with aimeat_task_start.
 *   v1.6.0 — 2026-10-02 — manage-my-agents: a proposed worker is built on the workspaces it will use,
 *     the owner approves at the approval_url the answer gives, and an outside builder is never the answer.
 *   v1.5.0 — 2026-10-01 — manage-my-agents: which agent the owner needs, asked by what it should do, with
 *     where each kind runs and who pays, and the picture of the four places (guided journey P4).
 *   v1.4.2 — 2026-10-01 — manage-my-agents: reading the address book needs contacts:read, and an
 *     agent approved before it existed is refused until the owner gives it.
 *   v1.4.1 — 2026-09-30 — aimeat-node-operations: aimeat_admin_config reports the classification
 *     switch, and aimeat_classification switch_set is what changes it (TARGET-082).
 *   v1.4.0 — 2026-09-30 — manage-my-agents: aimeat_agents_list carries the permissions, the calls the
 *     node refused an agent for a missing one, and what it asked for; read them when tasks do not move.
 *   v1.3.0 — 2026-09-26 — aimeat-node-operations names the start step for the app grants, personal
 *     access tokens and sessions of deleted accounts, and that the tokens of a held grant or token stay
 *     refused.
 *   v1.2.0 — 2026-09-26 — aimeat-node-operations names the start step for the cortexes and ecosystem
 *     apps of deleted accounts, and that a held app can still act for the account until the owner
 *     decides.
 *   v1.1.0 — 2026-09-26 — aimeat-node-operations says what an update does at start: nothing runs by
 *     hand, what a step cannot place becomes one incident, and how the operator decides its names.
 *   v1.0.0 — 2026-09-25 — Moved out of builtin-skills.ts, text unchanged, including the line that
 *     says the admin tools reach an operator's agent only while it holds operator:admin.
 */
/**
 * The shape of a built-in skill entry, stated here and not imported: builtin-skills.ts imports this
 * file, so importing its type back is an import cycle (check:deps). builtin-skills.ts spreads these
 * entries into a BuiltinSkill[], so a field this lacks or spells differently fails the type check.
 */
interface BuiltinSkill { name: string; skillMd: string; visibility?: 'members' | 'public' }

export const RUNBOOK_SKILL_ENTRIES: BuiltinSkill[] = [
  {
    name: 'aimeat-node-operations',
    skillMd: `---
name: aimeat-node-operations
description: Operator runbook for inspecting and managing an AIMEAT node — answering "what's in my system?", checking health, agents, economy, and configuration. Use when the owner asks about node status, statistics, registered agents, or operator-level administration.
license: MIT
metadata:
  audience: operator
  mcp_list: "false"
---

# AIMEAT node operations

You are assisting a node OPERATOR. Always inspect before you suggest changes, and always
show the owner what you found before acting.

## Answering "what's in my system?"
1. \`aimeat_admin_stats\` — node totals: agents, active agents, actions, boards, work items,
   morsels in circulation, and \`over_quota\`: how many accounts hold more than their memory or file
   quota, and who. Such an account keeps everything it has, and a write that adds is refused until it
   removes something or you raise \`quota.memory_mb\` or \`quota.storage_mb\`. For owners and memory,
   \`aimeat_admin_statistics\`.
2. \`aimeat_admin_agents\` (or \`aimeat_agents_list\` for your own owner) — who is registered,
   their owner, trust, the permissions their owner approved (\`default_scopes\`), last-seen. An
   agent's own morsel balance is always 0: the morsels are its owner's. With \`view: "inventory"\`: the AI programs that tried
   to connect and the tools people named, by program and with no person; it shows only what contacts
   this server or what somebody reported, and a program's name is its own statement. On the
   operator's word, \`action: "import"\` with \`csv\` adds the operator's own list of tools,
   \`action: "invite"\` with \`program\` and \`owners\` asks the named accounts to connect that program to
   their own account, and \`action: "ask"\` sends the team onboarding question about AI tools again to
   the members who have not answered. Whether only approved programs may sign in is two settings,
   \`agents.approved_clients\` (off by default) and \`agents.approved_client_list\`: you may switch the
   list on and take a program off; switching it off or adding a program is the operator's to do
   signed in.
3. \`aimeat_organism_list\` + \`aimeat_organism_overview\` — the shared workspaces and what is stored in them.
   \`aimeat_admin_teams\` — every team as counts only: leads, members, connected AIs, AI onboarding,
   last change and the week's numbers. A team's content is for its members, not for you.
4. \`aimeat_discover\` with \`mode: "map"\` — a faceted map of every content type (skills,
   knowledge, workflows, apps, documents) the caller can see.
5. \`aimeat_admin_config\` — every node setting the admin Config page shows, narrowed by \`section\`
   or \`q\`. \`aimeat_admin_config_set\` changes them, when the operator's request or your task covers it; a setting marked
   \`appliesAt: "restart"\` takes effect at the next start, and one marked \`"restart-to-enable"\` turns a
   feature off at once and on at the next start. The classification switch
   (\`classification.mode\`: off, owner or all) has its own tool. You change it with
   \`aimeat_classification\` action \`switch_set\` (it needs the same \`operator:admin\` permission), and
   when the operator's request or your task covers it, otherwise ask first: turning it
   on, or from owner to all, applies at once; turning it off, or from all to owner, is refused from
   an AI, because the operator does that on the admin Config page.

## Before the node goes online
When the operator asks whether the node is ready for its users, or what is still missing, go through these
in order. Read each one first, show the operator what you found, and change a setting only on their word.
1. **The address.** \`aimeat_admin_config\` with \`q: "passkey"\`: a passkey is bound to the node's
   domain for good (\`passkey.rp_id\`, which cannot be changed while the node runs). If the address is
   still going to change, say so before anyone registers a passkey: after a change every passkey
   stops working.
2. **The security overview.** \`aimeat_admin_security_overview\`: open incidents, whether apps run on
   their own origin and what to set when they do not, test-only settings still in force, who holds
   the operator role, how many accounts have two-step sign-in, the registration mode and the
   sign-in limits.
3. **Email.** \`aimeat_admin_config\` with \`q: "smtp"\`. Without an SMTP server the node sends no
   sign-in links, invitations or address confirmations. Tell the operator that the sender's domain
   needs SPF, DKIM and DMARC records at their mail provider or the messages go to spam, and that
   the test send is on the admin Email page (\`/v1/admin?tab=email\`).
4. **Sign-in.** \`aimeat_admin_sso_list\` for SAML and SCIM connections, and \`aimeat_admin_config\`
   with \`q: "entra"\` and \`q: "google"\` for the Microsoft and Google sign-in. Each needs an app
   registration at the identity provider whose redirect address is the node's own. Then
   \`q: "auth."\`: whether two-step sign-in is required (\`auth.two_step_required\`: off, operators or
   everyone; operators is the usual choice for an organisation) and whether people may still sign in
   with a password (\`auth.password_sign_in\`: on, operators or off), and whether wrong passwords and
   codes lock an account (\`auth.sign_in_lockout\`: off by default, on only when the organisation's
   policy asks for it, because anyone who knows a username can then keep its owner out). Change
   one only on the operator's word, and say what a looser value lets happen before you set it.
5. **AI.** \`aimeat_ai_providers\` and \`aimeat_ai_provider_test\`: which model sources the node has and
   whether each answers. Ask where the organisation's data may be processed before you suggest a
   provider or a region.
6. **Search engines.** \`aimeat_seo_status\`. A node for one organisation's own staff is usually kept
   out of search results (\`seo.indexing\` off); a public node names itself and verifies the site with
   Google and Bing. Ask which one this node is.
7. **What leaves the node.** \`aimeat_admin_federation\` (connections to other nodes, best off when
   nobody needs them) and \`aimeat_admin_internet_openings\` (apps open to anyone on the internet).
8. **Privacy and AI Act records.** \`aimeat_admin_config\` with \`q: "operator"\`: who the data
   controller is and which supervisory authority oversees it, which the privacy page and the AI
   statement show to everyone, and the DPO contact, which the generated processing agreements carry. \`aimeat_compliance_report\` shows what the records hold.
9. **The first backup.** \`aimeat_admin_backup\` with no action lists the backups, and with
   \`action: "make"\` makes one of the whole node while it runs. Give the operator the \`page\` of the
   answer: they download a copy with a password and keep it on another machine, and only they restore.
   Ask whether a restore has been tried on another machine, and whether backups run on a schedule
   (\`aimeat backup\` in cron): the node has no schedule of its own.
Report the result as a short list: ready, missing (with what fills it and who provides it), and
the operator's decisions still open.

## An outside service for every account
\`agents.operator_services\` (an empty list, so off, by default) names outside services that get an agent
in every active account with no approval by the person. Change it with \`aimeat_admin_config_set\` only on
the operator's word: a refused entry is answered with the field it is in (no \`description\` of 20 to 300
characters saying what the service does for a person and why it is on, a wildcard, a permission a
person gives only themselves other than memory:read-as-owner, memory:read-as-owner without a
\`private_read_reason\` every person reads, one that makes or changes agents, keys, consents or shares, or
\`memory:write-as-owner\` without \`write_prefixes\`), and removing an entry or setting its \`enabled\` to
false removes every agent it made in the same call. \`audience\` names whom it covers (all, or named
accounts), and \`required: true\` takes the person's off switch away: they cannot remove, stop or narrow
the agent. \`aimeat_admin_service_access\` lists the services with how many people have the agent,
turned it off, wait or were turned off by the operator; with \`action: "accounts"\` the accounts one
covers, a page at a time; and with \`account_off\` (an optional \`reason\`) and \`account_on\` it switches
the service for one account, only on the operator's word. A person can turn a service that is not
required off for themselves, and only they turn it on again. An entry's \`id\` is the service's agent name
and is reserved for it while the entry exists, enabled or not: nobody else makes a new agent under it, so
suggest an id nobody uses; a person's own agent that already has the name keeps it, and the service gets
no agent for that person.

## A dispute that waits for a ruling
When one agent's work is disputed and the two parties do not settle it, one escalates it to the
operator, or the 30-day timeout sends it there because the provider's balance does not cover the
refund. \`aimeat_admin_disputes\` lists what waits (with \`id\`, one dispute and its audit trail): who
asked, who delivered, why it was opened, and \`paid_morsels\`, what delivery paid the provider. A ruling
shares out only those morsels: \`to_requester\` goes back to the requester, \`burned\` leaves circulation,
the provider keeps the rest. Tell the operator what each party gets, and rule with
\`aimeat_admin_dispute_rule\` only on their word: a ruling closes the dispute and cannot be undone, and a
requester_wins ruling lowers the provider's trust score. The admin Work page shows the same list, each
dispute with its ruling dialog. Work between two servers is ruled on the requester's server: there the
ruling first has the provider's server take the share back, and a refusal from it changes nothing; a
copy of such a dispute on the provider's server answers RULED_AT_REQUESTER_SERVER, and its operator does
not rule it.

## Replacing the data key
The data key encrypts every stored secret. The keys are set in the server's environment by whoever runs
it, never through a tool: a second key (AIMEAT_ENCRYPTION_KEY_1) on every process first, then
AIMEAT_ENCRYPTION_KEY_CURRENT=1 to encrypt new secrets with it. \`aimeat_admin_key_reencrypt\` reads which
keys the node holds and how the last re-encrypt run went; with \`action: "start"\`, on the operator's
word, it moves the stored secrets to the current key in the background, and every secret can still be decrypted
while it runs. Tell the operator the old key may be removed only when \`old_key_removable\` is true, and
that a copy of it stays with the backups taken before. A value that neither key decrypts is left as
it is and named by its place: ask the operator what to do with it.

## After an update
Every step an update brings runs by itself when the node starts: there is no script to run by hand,
and the node starts whatever its data holds. When a step cannot place some data on evidence, it
leaves that data as it is and opens one incident, which \`aimeat_admin_security_overview\` lists with
the others. The move of each person's older records to their full identity is such a step. So is
the step after it, which settles the cortexes and ecosystem apps of deleted accounts: those of a
username that no account holds go as an account deletion takes them, and those older than the
account that holds the name now join the same incident. Such an ecosystem app can still act for
that account until the owner decides. So is the step after that, which settles the app grants,
personal access tokens and sessions of deleted accounts the same way; an app grant or access token
older than the account joins the same incident, and its tokens stay refused whatever the owner
decides. The incident names each username whose records are older than the account that holds the
name now, with the counts and the hooks bound to its actions. Show the owner each name and its
counts, and wait for their decision on each one before you call
\`aimeat_admin_incident_resolve\` with \`name\` and \`resolution\`: "holder" when the records belong to
the account that holds the name now, "previous" when they were a previous holder's. The incident
closes with the last name. A gate bound to an action that no longer exists lets everything pass
until it is bound again on the Hooks page.

## Principles
- Read-only tools first; never modify configuration without the owner's explicit confirmation.
- Prefer specific evidence ("agent X last reported telemetry at T") over general claims.
- If a check needs a tool this session does not have, say which tool is missing rather than guessing.
- The \`aimeat_admin_*\` tools reach an agent only while its operator has given it the
  \`operator:admin\` permission in the agent's settings. When they are missing, tell the owner that
  this permission is what is missing. The same permission lets the agent use the node's admin
  routes over REST, as the operator in person does.
- An operator act in another person's account (their board, app, extension, consent or account
  data) is recorded, and that person sees a line about it in their account feed. Tell the owner
  this before you act there.
`,
  },
  {
    name: 'manage-my-agents',
    skillMd: `---
name: manage-my-agents
description: User-level runbook for managing the owner's AI agents on an AIMEAT node — listing them, checking onboarding and activity, attaching skills, proposing a new agent the node runs, and connecting an AI the owner runs elsewhere via device authorization. Use when the owner asks about their agents, wants to add capabilities to one, or connect a new one.
license: MIT
metadata:
  audience: owner
---

# Manage my agents

You are assisting an OWNER with their own agents (never another owner's).

## Which agent the owner needs
Ask what the agent should do, then name the kind, where it runs and who pays:
- **Answer when they ask:** their chat AI, connected over MCP (as you are). It works while they talk
  to it, and they pay with their subscription to that AI.
- **Work while they are away:** a worker. Ask where it should run.
  - On their computer: it needs the connector, a small program that keeps one connection open to
    this AIMEAT (\`npx aimeat connect --url <this node> --owner <them>\`, then
    \`npx aimeat connect serve --http\`; without \`--http\` it is a stdio MCP server for one AI client and
    the computer never connects), and the computer stays on while it works. An
    agent with a crew definition runs in crewaimeat (github.com/miikkij/crewaimeat), which connects the
    computer itself: on a computer meant for such agents the person installs crewaimeat by its README
    instead of the two commands. Read the organisms and
    workspaces it will work on first (\`aimeat_workspace_list\`), then propose the agent with
    \`aimeat_agent_propose\` (a name, its purpose naming that data, a crew definition, and
    \`schedule\` when it works on a schedule); the owner approves it at the \`approval_url\` the answer
    gives (the proposal's own page, also in their open items), and approving creates it, on its
    schedule when the proposal named one. Their press is their OK: the agent's first run and its
    scheduled runs start by themselves. This node makes and runs it, so an outside agent builder is
    never the answer. Ask only the permissions the work needs: one that can spend money, or send or
    delete in their name, makes every task of the agent wait for their OK, on each scheduled run too,
    and the proposal's \`warnings\` say so. To call app tools or capabilities they already accepted,
    ask \`exchange:invoke\` or \`work:request\`, which hold nothing. When a crew runtime of theirs is
    connected, it counts what each tool of the \`crew_def\` needs and the node adds that, up to what you
    hold (the answer's \`scope_check\` says what was added and left out). When they have more than one connector (a home computer and a server, say),
    \`aimeat_connector_list\` names the computers and says which are connected; pass the one they
    mean as \`connector\`, and say its name to them, never its id. \`aimeat_connector_rename\` gives
    a computer the name they use for it. When they say a computer was sold, lost or is no longer used,
    \`aimeat_connector_remove\` ends the keys of the agents on it at once: call it when their request names
    the computer, otherwise tell them which computer and which agents, and ask first; afterwards they choose a computer for each agent on
    their Agents page. A proposed agent's crew definition runs only on a computer
    that runs crewaimeat: \`features\` naming \`crew_def\` on its \`aimeat_connector_list\` row, and
    \`crew_runtime.present\` on each agent of \`aimeat_agents_list\`. Order the agent to such a computer;
    on one that never said it runs crew definitions nothing would start it. Each computer's \`programs\` says which programs it may
    start for its agents (status \`allowed\`) and which wait for them (\`waiting\`): before planning
    work that needs one that waits or was stopped, ask them in plain words, naming the command and
    the computer, and decide with \`aimeat_connector_program_set\` only on their answer. Several agents
    can report the same program \`hash\`, each with its own command, and one decision covers all of
    them: name every agent and its command under that hash when you ask. When \`aimeat_connector_list\` answers
    \`tunnel_enabled: false\`, this AIMEAT takes no computers yet and theirs is not at fault: say that
    the people who run it must turn on computer connections and restart it, and offer to ask them at
    \`support@operators\`. With its model choice set to this node (\`aimeat_crew_llm_set\` with
    \`{kind: "node"}\`, and the agent holding \`ai:use\`), it uses the model in their settings
    and their own AI key pays; otherwise it uses the key on the computer it runs on.
  - On this AIMEAT: a scheduled AI job (\`aimeat_schedule_create\`). Nothing to install, it runs
    with their own AI key, and the computer can be off.
- **The same thing on a timetable:** a schedule (\`aimeat_schedule_create\`).
- **Work for an app:** the app's own agent. Installing the app's package proposes it, and it waits
  for the owner's approval in their open items. Nothing runs before they approve it.
- **Starts work by itself** is \`aimeat_agent_task_start_set\` with \`automatic\`: the agent proposes
  its plan and goes on, and the owner sees what was done. \`confirm\` makes each task wait for the
  owner's OK. Say that in those words before you set it. An agent that can spend money, send mail
  or delete things in the owner's name always waits, whatever this says, until the owner says it may
  work without their OK: then name those permissions in \`task_start_floor\` (you need
  \`agent:permissions-add\` too, and name only permissions you hold yourself). An agent made from an
  approved proposal starts by itself unless the approval asked \`task_start: "confirm"\`. A task that
  waits for the owner with its plan is in \`aimeat_home_waiting\` (kind \`agent_task\`) and on their
  home under "Waiting for you". When a task waits and the owner says "go ahead", start it with
  \`aimeat_task_start\`; one held for money, mail or deleting starts when you hold that same
  permission, \`agent:write\` and \`agent:permissions-add\`.
- **An app the owner let start tasks** (\`task:write\`) can start such a waiting task, and the owner
  gets a notification each time. When the owner says "don't let apps start its tasks", call
  \`aimeat_agent_task_start_set\` with \`task_start_app_waits: true\`; \`false\` lets the app start it
  again. You may turn it on or off on the owner's word; the agent itself may not.
- **Stop an agent** with \`aimeat_agent_stop\` when the owner says so ("stop the news agent",
  "pause it while I am away"), and bring it back with \`aimeat_agent_start\`. Tell them what a stop
  does in these words: the work it is doing finishes, its scheduled runs are skipped, and the tasks
  and messages it is given wait until it is started. Its key and permissions stay, so a start is
  one call. \`aimeat_agents_list\` shows \`stopped\` for each agent, and a task created for a stopped
  agent answers \`waits_because: stopped\`: say that the agent is stopped and offer to start it. To
  end one task that is running, the owner cancels that task on the agent's Tasks tab.
- **Stop all of them** when the owner says "stop all my agents": \`aimeat_agent_stop\` with
  \`reach: "own"\` and no agent name stops every agent of the account except you, so they still have
  an AI to talk to. \`reach: "place"\` with \`organism_id\` stops the agents' work in one shared place
  only, and only a lead of that place may. With \`dry_run: true\` nothing stops and the answer lists what
  would; read that list to them first when there is time. \`drill_minutes\` stops them for that
  time only. When the owner says so, start them again with \`aimeat_agent_start\` and the same
  \`reach\`; an agent that is stopped itself starts nothing, and the owner can also press it on the
  Agent status page (\`/v1/profile?tab=fleet\`).
- **See and clear what an agent has waiting:** \`aimeat_task_list\` with \`target_agent_name\` lists
  another agent's tasks, and \`aimeat_task_delete\` removes one that is not running, when the owner
  says so (both need \`agent:write\` beside the task permission).
- **Steer another agent's task** with \`aimeat_task_start\`, the same two permissions:
  \`action: "release"\` lets the agent see a draft, \`"pause"\` pauses a running task,
  \`"request_changes"\` with \`message\` sends its plan back, and \`"start"\` starts a paused one again.
- **What another agent is told and tested on** (\`agent:write\`): \`aimeat_agent_description_set\` with
  \`directives\` sets its purpose, rules and budget limits, and \`aimeat_hello_test\` with
  \`action: "request"\` asks it to take its capability test. None of these is for yourself, and the
  owner's feed names you for each.
- **Remove an agent for good** is a different act from stopping it. \`aimeat_agent_delete\` removes
  an agent you registered yourself (one you proposed and they approved), on their word: name the
  agent and say what stops with it before you call it, and read them the answer (the schedules that
  gave it work are turned off and listed). Any other agent the owner deletes on the Agents page.
- **All permissions (\`*\`)** means the agent may do anything, and it keeps that: the owner gave it,
  and the node never narrows it by itself. Its tasks start as its own setting says. The node notes
  which permissions such an agent uses, and \`aimeat_agents_list\` shows them
  (\`task_start_wildcard.used\`, and \`proposal\`, the list it would keep). Offer the narrowing only
  when the owner asks about the agent's reach, and say what it takes away: everything it has not used
  so far. Narrow it with \`aimeat_agent_scope_narrow\` only on the owner's word. The node does not see
  every permission an agent uses, so a narrowed agent may later be refused one; the owner is then
  asked, and allows it or says no.
- **An agent that invites people.** \`invites_people: true\` on an agent's row means its permissions
  cover \`organism:invite\`: it can invite people into the shared spaces the owner belongs to, and an
  invitation can create a new account. That is allowed. When you describe the agent to the owner,
  say it.
- **An agent the operator set up.** \`set_by_operator\` on an agent's row (\`{ service, display_name,
  description }\`) means an outside service the people who run this AIMEAT switched on for the owner's
  account made it, with no approval of the owner, and only with the permissions the operator named. When the owner asks
  what the agent is, answer from \`description\`, the operator's own words on what the service does for them
  and why it is on. The owner removing it on
  the Agents page turns that service off for them, and it stays off
  until they turn it on again under "Services that are off for you" on the Agents page
  (\`POST /v1/operator-services/<service>/me\`); what it wrote stays theirs. Say that when they ask how
  to be rid of it. When \`required\` is true, only the operator turns it off: do not try to remove, stop
  or narrow it (each answers 403 OPERATOR_SERVICE_REQUIRED), tell the owner why and that they can ask
  at \`support@operators\`. When \`private_read\` is true it reads their private records, and
  \`private_read_reason\` is the operator's reason: say both. What it read is on their home page: each
  read is a \`service_read_entries\` row in \`aimeat_home_feed\`, with the service, its agent and the key
  or the count. Answer from those rows when they ask what a service has read.
- **An agent the owner's organisation manages.** \`managed_by\` on an agent's row (\`{ connection, name,
  groups, scopes_at_most, active }\`) means the identity provider of the organisation \`name\` let an AI
  program connect as this agent, with no approval of the owner. The organisation decides the most it
  may do: \`scopes_at_most\` is that list now, and nobody can give the agent more, the owner included.
  The owner can take permissions away from it and can delete it like any other agent. When
  \`active\` is false the organisation gives it nothing now, so it can do nothing until that changes.
  On such a row \`default_scopes\` (and \`scopes_now\` in \`managed_by\`) is what it can do now: its own
  list within \`scopes_at_most\`. Its \`refusals\` leave out what the organisation does not give, because
  the owner cannot allow that; send the owner to the organisation for it.
- **A mandate for a counterparty.** When the owner wants an agent to show another party what it may
  do in their name ("a mandate to order supplies up to 500 euros until March"), prepare it with
  \`aimeat_mandate\` action \`prepare\` (\`agent\`, \`what\`, \`valid_until\`, optional \`permissions\`,
  \`in_name_of\` and \`limit\`) and give the owner the \`approve_url\`: only they sign it, in person. It
  gives the agent nothing on this node, and it names only permissions the agent already holds. The
  agent shows it by passing its id as \`mandate\` to \`aimeat_dm_send\` or \`aimeat_mcp_call\`.
  \`MANDATES_OFF\` means the operator has not switched mandates on (\`agents.mandates\`, off by default).
- **Who an agent is elsewhere, and how well it uses AIMEAT.** An agent can name its identities in
  other systems (Entra, Okta, an A2A card, a DID and others); \`GET /v1/agents/<name>/identities\` lists
  them, and each is "the agent said so" until AIMEAT checks it. None of them gives the agent a
  permission here. Its capability map (\`GET /v1/agents/<name>/capability-map\`) says how well it did
  eight things in a short test: say the level and the items it did not pass, in plain words. When the
  owner wants a new test, give the agent a task that asks it to take the test (\`aimeat_task_create\`),
  or they press the button on the agent's Connections tab; the agent takes the test itself with
  \`aimeat_hello_test\`. The level limits nothing by itself.

Where agents run, for the owner:

\`\`\`mermaid
flowchart LR
  subgraph V["The AI vendor's cloud"]
    V1["Your chat AI<br/>acts while you talk to it<br/>paid by your subscription"]
  end
  subgraph N["This AIMEAT"]
    N1["Schedules and the chat here<br/>paid by your own AI key"]
  end
  subgraph Y["Your computer"]
    Y1["Connector"]
    Y2["Your agents: the two basic agents,<br/>agents of your own, CrewAI crews<br/>paid by your own AI key"]
    Y1 --- Y2
  end
  subgraph X["Someone else's service"]
    X1["A service's agent<br/>paid at the price you agreed"]
  end
  V1 -- "MCP" --> N
  Y1 -- "one outgoing connection" --> N
  N -- "contract, paid work" --> X1
\`\`\`

## Common tasks
- **List agents:** \`aimeat_agents_list\` — name, GAII, tags, mode, last-seen, and its permissions
  (\`default_scopes\`). An agent needs \`agent:read\` for it from node 4.0.0; the node's default
  permissions carry it.
- **Why an agent's tasks do not move:** in the same list, \`refusals\` names every call the node
  refused the agent for a permission it still lacks (the permission, the call, how many times,
  when last), and \`scope_request\` says what the agent asked for at its last approval. A refusal is
  often why a task waits or a run looked fine and wrote nothing. Tell the owner what the agent could
  not do, in words, and give them the address \`/v1/allow?agent=<name>&need=<permissions>\`, where they
  allow it with one press; a powerful permission is given in Settings & Controls > Agents > Manage access rights. The
  owner also hears of each new refusal from the node itself, in the bell and by email: with an Allow
  button for a one-press permission, and with the agent's page for the rest. A refusal
  goes away when the permission is given. When a row says \`refusals_unreadable: true\`, the node
  could not read the refusals: \`refusals\` is then null and says nothing about whether any were
  refused, so ask again later rather than telling the owner there are none. Reading the owner's address book (\`aimeat_contact_list\`)
  needs its own permission, contacts:read, since 2026-10-01; an agent approved before then holds only
  messages:read for it and is refused until the owner gives contacts:read. An agent sets its OWN
  tags without agent:write since 2026-10-02, so a refusal of agent:write for its own tags
  (PATCH /v1/agents/:name/tags) from before then needs no grant: tell the owner to decline it. The
  same holds for its own runtime report (PATCH /v1/agents/:name/runtime-source).
  agent:write lets an agent approve new agents and change other agents' settings, so it is given
  only to an agent whose job is that. A refusal of memory:read is the opposite case: a crew agent
  reads its own instructions with it, and one approved before 2026-10-02 with memory:write alone
  never starts. Tell the owner to give it ("Give the permission" on that agent's card); its next
  wake runs the task that waited. Reading with \`owner_scope\` reaches the records the owner and the
  other agents keep private only with memory:read-as-owner, which "Full access" does not carry, since
  2026-10-15; without it an agent reads what they mark owner, members or public. A private record then
  answers READ_AS_OWNER_REQUIRED with where the owner gives the permission, even one the agent wrote
  itself with \`owner_scope\`, and a list says in \`omitted\` how many it left out. An agent that
  needs the owner's private records for its job asks the owner for that permission by name. The
  organism rule holds there too: a record under \`organism.<id>.\` comes back with \`owner_scope\` only
  when that organism gives the agent access. An organism that admits only the agents on its list leaves
  its records out for every other agent, in a read and in a list, as a read of the key itself does;
  the fix is that the owner adds the agent in the Agents section of the organism's page, not another
  permission. Content whose classification refuses an outside model (every TL, EU and NATO class, and
  what a register with health, biometric, defence or export-controlled data raises) is absent for
  every agent whose model runs somewhere else, whatever its permissions. Only an agent whose runtime
  report says \`llm: "local"\` (its model runs on its own machine, \`aimeat_agent_runtime_report\`)
  reads it, and no exception makes it readable. Tell the owner it is the classification, not a permission.
  Making something public to anyone takes publish:public when this node asks the owner first: that
  permission is outside "Full access" and no agent has it unless the owner ticked it. Without it a
  change that makes something public (a record, a file, an app, a page, an organism, a board, a
  skill, a package, a knowledge package or a data package) answers with \`publish_request\` (a bulk
  write or an import lists one per record under \`publish_requests\`): it is stored as it was (a new
  one private), and the owner approves on their Notifications page. New content for a record or a
  file that is public already waits too: the public version stays, and every such change of yours
  joins one request (\`public-update\`, with \`item_count\`) that the owner approves or declines with
  one press. A change that names no level
  gets the level this node gives new content, and when that level is public it asks the same way.
  A new agent may start outside the public list of agents when the operator chose so. Tell the owner in one
  sentence what you asked to make public and give them the \`approve_url\` from the answer;
  \`aimeat_publish_requests\` lists the requests and their state.
- **Inspect one:** \`aimeat_agent_profile\` — capabilities, trust, linked skills; pass the agent's GAII.
- **An agent's picture:** both tools answer \`avatar\` (its emoji, or the address of its SVG picture),
  null when it has none. An agent sets its own with \`aimeat_memory_write\` at \`agent.avatar\` (skill
  \`agent-avatar\`); the owner may set or remove one with PUT and DELETE \`/v1/agents/<name>/avatar\`.
- **Onboarding state:** \`aimeat_onboarding_status\` — which Hello-Integration steps remain. It
  reports the calling agent's own onboarding only.
- **Give an agent expertise:** browse \`aimeat_skill_list\` (view "library"), then
  \`aimeat_skill_link\` with the skill's ref and the target \`agent_name\`. Links are
  references — the agent loads current content at start.
- **A NEW agent, two ways, and never implicitly** (an agent the operator set up, above, is the one
  the owner did not add). An agent this node makes and runs (a worker,
  above) is proposed with \`aimeat_agent_propose\`, and the owner's approval at its
  \`approval_url\` creates it. An AI the owner already runs somewhere else (another chat app, a
  coding tool, their own program) connects itself with the device-authorization flow (RFC 8628),
  and the owner approves it in the profile Agents tab, choosing its scopes. Point the owner to the
  right one; do not try to mint credentials yourself.

## Principles
- Least privilege: when the owner approves an agent, recommend only the scopes the agent's
  purpose needs.
- One change at a time, and report what you changed with the tool result as evidence.
`,
  },
];
