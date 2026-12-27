/**
 * @file src/storage/types/account-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Record types for the per-owner "what has happened" window and its archive.
 *
 *   `kind` IS A KEY, NOT A SENTENCE. Every row is translated by the UI at render time, which is the
 *   contract services/home/feed.ts already keeps for its derived onboarding rows. A server that
 *   wrote English into the store would decide which language every reader gets, forever, and would
 *   make a translation a data migration.
 * @structure
 *   - AccountEventKind  -- the vocabulary, one entry per thing worth telling someone about
 *   - AccountEventRecord / AccountEventInput
 *   - AccountEventFilter / AccountEventTrimResult
 * @usage
 *   import type { AccountEventInput } from '../storage/interface.js';
 * @version-history
 *   v1.16.2 — 2026-12-25 — scope_words_kept has data.what `function` on a line about AI functions.
 *   v1.16.1 — 2026-12-25 — scope_words_kept has data.what `token` on a line about access tokens.
 *   v1.16.0 — 2026-12-25 — agent_acted_for_you: one of your agents did something in your place
 *     (security review, items E1.1 to E1.7).
 *   v1.15.0 — 2026-12-24 — service_read_entries: an operator service's agent read the person's entries
 *     (security review, item 49.5).
 *   v1.14.0 — 2026-12-23 — account_backed_up: a backup made for an approved computer.
 *   v1.13.0 — 2026-11-20 — ai_acted_without_asking and ai_standing_changed (services/ai-standing/).
 *   v1.12.0 — 2026-10-29 —agent_permissions_added: one of your agents added permissions to another
 *     (wish-omistajan-ai-voi-lis-t-agenttien-oikeuksia-kun-omistaja-niin).
 *   v1.11.0 — 2026-10-25 — agent_device_takeover: an existing agent approved for a device that did not
 *     prove it is the agent coming back (secaudit2026oct22).
 *   v1.10.0 — 2026-10-13 — app_scope_words_kept: the owner's published apps that kept permissions on the
 *     first start as 4.0.x (services/app-scope-allowance.ts).
 *   v1.9.0 — 2026-10-13 — scope_words_kept: the node's first start as 4.0.x gave the owner's existing
 *     agents and ecosystem apps the permission words 4.0.0 started to check, so they keep working
 *     (services/app/rest-scope-keep-working-migration.ts).
 *   v1.8.0 — 2026-10-08 — app_fix_drafted: the fixing agent wrote a corrected draft of an app (AI
 *     visibility, layer D). The live app is unchanged until the owner publishes the draft.
 *   v1.7.0 — 2026-10-04 — agent_task_declined: an agent refused a task and said why.
 *   v1.6.0 — 2026-09-25 — operator_admin_granted: the one-time migration gave the operator's
 *     full-access agents the permission to administer the node (services/operator-admin-migration.ts),
 *     and the operator reads which ones here.
 *   v1.6.0 — 2026-10-05 — operator_acted: an operator did something in your account other than read
 *     your entries, an install set applied to it first (secaudit 2026-10, S4).
 *   v1.5.0 — 2026-09-25 — package_installed: an install or update an agent or an app asked for, done
 *     because it was approved.
 *   v1.4.0 — 2026-09-24 — memory_accessed_by_operator: the operator opened, searched, deleted or
 *     restored one of your entries (security audit A8-2). The most invasive read on the node left no
 *     trace a person could see.
 *   v1.3.0 — 2026-09-04 — passkey_added and passkey_removed: a device that can sign in as you
 *     is the same kind of news as a second factor changing.
 *   v1.2.0 — 2026-09-04 — three kinds for two-step sign-in: armed, removed, and reset by an operator.
 *     A change to how the account is entered is the clearest case of "worth interrupting someone
 *     with", and the operator reset needs a trace the person can read without asking anyone.
 *   v1.1.0 — 2026-08-17 — eight kinds the code already emits (consent grant/revoke, AI settings and key
 *     changes, workflow lifecycle): the union lost them in a merge and main failed typecheck.
 *   v1.0.0 — 2026-08-17 — Initial: account events as their own system, not as memory records.
 */

/**
 * What can happen. Adding a kind is a locale key in three files plus a call site; nothing else.
 *
 * Deliberately NOT one entry per mutation — the node performs hundreds, and a feed that reports all
 * of them reports nothing. These are the ones a person would want to be told about without asking.
 */
export type AccountEventKind =
  // Getting started
  //
  // These four were DERIVED by the home feed from the onboarding markers until 2026-08-17. They are
  // recorded now, at the moment the marker is written, so the feed reads one store — and the funnel
  // an operator reads still cannot disagree with the screen, because both come from the same act.
  // `agent_knocking` is deliberately NOT here: it is live state, the one row that disappears again.
  | 'account_created'
  | 'welcome_mat'
  | 'home_initialized'
  | 'room_entered'
  // Agents
  | 'agent_connected'
  /** An existing agent was approved for a new device that did not prove it is the agent coming back
   *  (services/sign-in/device-return-proof.ts). `data.name`, `data.other_sessions_ended` ('yes' or 'no'). */
  | 'agent_device_takeover'
  | 'agent_removed'
  | 'agent_task_done'
  | 'agent_task_failed'
  | 'agent_task_declined'
  // What they built
  | 'app_published'
  | 'app_updated'
  /** The fixing agent (AI visibility, layer D) wrote a corrected draft of an app; nothing is published. */
  | 'app_fix_drafted'
  /** The visibility answer test ran (services/visibility/answer-test.ts). `data.company`, and
   *  `data.right`, `data.wrong`, `data.none`: how many answers of the AI services were each. */
  | 'visibility_test_ran'
  | 'workspace_record_published'
  // Who they are with
  | 'organism_joined'
  | 'organism_left'
  | 'organism_member_joined'
  // What the account gained the ability to do
  | 'skill_installed'
  | 'extension_installed'
  // A package somebody else asked for, installed or updated because the owner (or an agent of theirs
  // holding the words) approved it. `data.act` is install or update, `data.who` who asked; the actor
  // is who approved. A package the owner installs by hand is not news: they pressed the button.
  | 'package_installed'
  // Money
  | 'payment_received'
  | 'payment_sent'
  | 'contract_started'
  | 'contract_ended'
  /** The operator stopped the paid contracts of a closed account; told to each buyer
   *  (services/exchange/contracts-stopped-notice.ts). `data.seller` whose, `data.name` which products. */
  | 'contracts_stopped'
  /** A data space participant asks for a data package and the agreement waits for the owner's approval
   *  (services/dataspace/negotiation.ts). `data.name` the package, `data.who` the participant id. */
  | 'dataspace_request'
  // Workflows
  | 'workflow_created'
  | 'workflow_updated'
  | 'workflow_deleted'
  | 'workflow_run_started'
  | 'workflow_run_finished'
  | 'workflow_run_failed'
  // Apps doing work
  //
  // `app_tool_first_use` and `app_tool_paid` rather than one row per call, deliberately. An app
  // tool can be invoked hundreds of times an hour; a row each would fill the window in minutes and
  // push everything else out, and the per-call record already exists in UsageCall. The FIRST time an
  // app uses a tool is news, and a call that COST something is always news. The nine-hundredth free
  // call is not.
  | 'app_tool_first_use'
  | 'app_tool_paid'
  // Remote MCP servers
  //
  // Attaching or removing a server is news: it changes what every AI acting for this person can
  // reach. A CALL through one is not, and has no kind on purpose — the same ruling as
  // `app_tool_first_use` above, and for the same reason, since the per-call record already exists
  // in UsageCall under the `mcp-remote` surface.
  | 'mcp_server_connected'
  | 'mcp_server_removed'
  // Money
  | 'checkout_completed'
  | 'checkout_cancelled'
  // AI
  //
  // `ai_spend_daily` is a digest for the same reason: one row per completion would be the loudest
  // thing on the account and the least interesting. What a person wants told is what a day cost.
  | 'ai_spend_daily'
  | 'ai_key_changed'
  | 'ai_settings_changed'
  // The way in
  //
  // A change to how this account is entered is always news, whoever made it. The operator reset is
  // its own kind rather than a flag on `two_factor_removed`, because "you turned it off" and
  // "somebody else turned it off for you" are two different messages and only one of them needs
  // reading today. The reset door exists because losing the phone AND the backup codes was
  // otherwise the end of the account.
  | 'two_factor_armed'
  | 'two_factor_removed'
  | 'two_factor_reset_by_operator'
  | 'passkey_added'
  | 'passkey_removed'
  // A password reset with an emailed code, changed, or set for the first time (an account made through
  // Google or Entra sign-in): `data.how` is reset, changed or set (QA audit E2-03).
  | 'password_changed'
  // A sign-in token that had already been used was presented again, so the node ended that sign-in:
  // either the person's own second device raced, or somebody else holds a copy (QA audit S1-02).
  | 'session_token_reused'
  // A backup of the account was made for a computer the person approved (services/backup-computers/).
  // `data.name` is the computer's name.
  | 'account_backed_up'
  // Who reached into what you keep
  //
  // The operator opened, searched, deleted or restored one of your entries from the admin pages.
  // `data.action` says which of the four, so one kind carries them; the per-call record of the same
  // act is the operator's own UsageCall row, which names you as the account inspected.
  | 'memory_accessed_by_operator'
  // The agent of a service the operator set up read your entries with memory:read-as-owner
  // (services/operator-services/read-log.ts). `data.service_name` the service (`data.service` its id),
  // `data.name` the agent, `data.key` the one entry or `data.keys` the first few, `data.count` how many
  // entries, `data.times` how many calls the line stands for, `data.call` the route or tool.
  | 'service_read_entries'
  // The operator did something else in your account (services/operator-record/access-audit.ts
  // recordOperatorAction): `data.area` and `data.action` say what, `data.set` names an install set.
  | 'operator_acted'
  // Permissions and limits
  //
  // `operator_admin_granted` is written once per node, by the migration that gave the operator's
  // full-access agents operator:admin. `data.names` lists the agents and `data.count` how many, so
  // the operator can take the permission back from any of them.
  | 'operator_admin_granted'
  // `scope_words_kept` is written once per node, by the first start as 4.0.x, for each owner whose
  // agents or ecosystem apps got the permission words 4.0.0 started to check. `data.names` lists them,
  // `data.count` how many, `data.words` the words, so the owner can narrow any of them. `data.what` is
  // `token` on a line about access tokens and `function` on one about AI functions
  // (services/scope-keep/caller-scope-keep.ts).
  | 'scope_words_kept'
  // `app_scope_words_kept` is the same start's line for the owner's published apps whose code calls
  // a route their aimeat-scopes declaration does not name (services/app/scope-allowance.ts).
  | 'app_scope_words_kept'
  // One of the owner's agents, holding agent:permissions-add, added permissions to another
  // (services/agent/scope-add.ts): `data.by` the agent that added, `data.name` the agent that got
  // them, `data.words` the words. The actor is the adding agent's GAII.
  | 'agent_permissions_added'
  // One of the owner's agents did something in their place (services/agent-record/act-feed.ts): `data.by` the
  // agent, `data.act` what it did, `data.name` the agent it did it to, `data.what` the task, goal, key
  // or words it concerned. The actor is the acting agent's GAII.
  | 'agent_acted_for_you'
  // One of the owner's agents did something without asking, on a permission the person gives by name
  // (services/ai-standing/use.ts): `data.name` the agent, `data.word` the permission and `data.words`
  // it in plain English, `data.call` the route or tool, `data.via` `standing` (the owner's "Allow
  // always" setting, with `data.setAt` and `data.setBy`) or `agent` (the agent's own page). At most
  // one line per agent, permission and day.
  | 'ai_acted_without_asking'
  // The account holder changed their "Allow always" setting (routes/agents/ai-standing.ts):
  // `data.added` and `data.removed` the permissions in plain English, `data.agents` how many agents'
  // lists changed.
  | 'ai_standing_changed'
  | 'consent_granted'
  | 'consent_revoked'
  | 'app_granted'
  | 'app_revoked'
  | 'ai_budget_reached'
  // AI settings
  | 'ai_settings_changed'
  | 'ai_key_changed'
  // Workflows
  | 'workflow_created'
  | 'workflow_updated'
  | 'workflow_deleted'
  | 'workflow_run_started';

/** One thing that happened, as stored. */
export interface AccountEventRecord {
  id: string;
  /** Whose account. Always a GHII — an agent's events are its owner's events. */
  ownerGhii: string;
  /** ISO 8601 UTC. */
  at: string;
  kind: AccountEventKind;
  /** The exact principal that caused it (GHII / GAII / GEAI). '' when the node itself did. */
  actorGaii: string;
  /** Values the translated line interpolates: an agent's name, an app's title, an amount. */
  data: Record<string, string>;
  /** Where the row goes when clicked. '' when it points at nothing. */
  link: string;
  /** What this is about, so a later feature can group by subject without parsing `data`. */
  subject: string;
}

/** What a caller supplies. Everything optional defaults at the recorder. */
export interface AccountEventInput {
  ownerGhii: string;
  kind: AccountEventKind;
  actorGaii?: string;
  data?: Record<string, string>;
  link?: string;
  subject?: string;
  /** Override the timestamp (tests and backfills only). */
  at?: string;
}

/** Reading the window, or the archive behind it. */
export interface AccountEventFilter {
  ownerGhii: string;
  kind?: AccountEventKind;
  /** Inclusive ISO bounds. */
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

/** What one trim moved out of the window. */
export interface AccountEventTrimResult {
  archived: number;
}
