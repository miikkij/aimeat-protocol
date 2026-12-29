/**
 * @file public/views/home/feed.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What has happened on this home (aimeat_remake/06-koti-feed-suostumus.md).
 *
 *   The feed reads the same markers the operator funnel reads, so the screen and the numbers cannot
 *   tell two different stories about the same account. Its FIRST row exists before the person has
 *   done anything — the account being created is a real event, and an empty feed on a brand-new
 *   account reads as broken.
 * @structure HomeFeed({ items }) · FeedRow({ item }) · line · shownLine · shownAmount · isBookkeeping · when
 * @usage import { HomeFeed } from './feed.js';
 * @version-history
 *   2026-12-29: the operator compared the account with a backup, or brought back from it what was missing.
 *   2026-12-27: the operator set the account to read only, with the reason, or ended that state.
 *   2026-12-27: the operator changed the limits of the account, with each limit and its new number.
 *   2026-12-25: scope_words_kept says it of the person's own tokens for agents too (data.what 'token'),
 *     and of their AI functions (data.what 'function').
 *   2026-12-29: agent_acted_for_you says when an agent removed a computer.
 *   2026-12-25: agent_acted_for_you, filed under access: what one of your agents did in your place, one
 *     sentence for each act (AGENT_ACTS; security review, items E1.1 to E1.7, and the acts on secrets,
 *     outside apps, purchase limits, balancing tests and invitations, items E2.1 to E2.7; the posts that
 *     waited on the person's accounts, decisions of portions 53 and 54).
 *   2026-12-29: operator_acted for a computer the operator runs for the account: added, its key renewed, removed.
 *   2026-12-24: operator_acted for profile content the operator cleared, with the parts and the reason
 *     (security review, item 45.1).
 *   2026-12-24: service_read_entries, the entries the agent of a service the operator set up read as you
 *     (security review, item 49.5).
 *   2026-12-24: operator_acted for a verification level the operator changed by hand names the level before
 *     and after (Jouni, 2026-12-24).
 *   2026-12-22: ai_key_changed says what happened to which provider's key, for which agent, and who did
 *     it; it always said "You set your AI key", a removal included (security review portion 31, C8). A
 *     decision provider's key is named as one, and a row with no provider keeps the old sentence. The
 *     provider is named by its title, and ai_settings_changed says what changed in the page's language.
 *   2026-12-23: account_backed_up, filed under access: a backup was made for an approved computer.
 *   2026-12-23: operator_acted for an operator's reading of the calls you sent to a capability
 *     (security review portion 45, F-ce81faa3cd).
 *   2026-12-23: operator_acted for a restore also counts the services, boards and wallet transactions
 *     it wrote (security review portion 45, F-fa24170d53).
 *   2026-12-23: operator_acted for a notice the operator sent (security review portion 45, F-93e2c13678).
 *   2026-12-22: operator_acted for a stop of a closed account's paid contracts, and for its end, and
 *     contracts_stopped, the buyer's line about the same stop.
 *   2026-11-20: ai_acted_without_asking (what an AI did without asking, on which permission, and since
 *     when the "Allow always" setting or the agent's page allowed it) and ai_standing_changed, both
 *     filed under access (services/ai-standing/).
 *   2026-11-19: ai_settings_changed with `by` names the agent that applied the change ("{who} changed
 *     your AI settings with your confirmation"), not "You changed".
 *   2026-11-15: The agent-request line's fallback says "Your agent is asking to connect.", as en.json does.
 *   2026-11-02: On a node the store sold, an amount or a day the server wrote as text is shown in the
 *     place's own format ("12,50 €", "1.11.2026"), through money() and date() (CoS 04.12). An app
 *     tool's charge reads "Maksoit 0,50 $ (sovellustyökalu)" in its own currency (CoS 04.40).
 *   2026-11-02: On a node the store sold, a row names an agent as the person sees it, says a new agent
 *     plainly ("Uusi agentti on käytössä: <nimi>") and leaves out the day's AI cost in dollars
 *     (shownLine, isBookkeeping; the away card's rules, commercial's crew64 round). Other nodes as before.
 *   2026-11-01: dataspace_request, filed under access: a data space participant asks for a package and
 *     the agreement waits for the owner (plan doc-mvwxcas3dom3, D8.3).
 *   2026-10-29: agent_permissions_added, filed under access: one of your agents gave another new
 *     permissions, and where to take them away.
 *   2026-10-27: operator_acted for a restored backup names how many of your entries and agents it
 *     wrote (secaudit2026oct26).
 *   2026-10-25: agent_device_takeover: a new device took over an agent, with or without its other
 *     sessions signed out; filed with trouble (secaudit2026oct22).
 *   2026-10-25: The heading carries a question mark that explains the feed (explain.home.feed.*).
 *   2026-10-25: memory_accessed_by_operator with action export: an operator's backup holds this many of
 *     your entries (secaudit2026oct22).
 *   2026-10-16: password_changed (reset, changed or set) under access, session_token_reused under trouble,
 *     and operator_acted sentences for an account turned off or on and the operator role given or taken
 *     (QA audit E2-03, S1-02, E2-04).
 *   2026-10-13: scope_words_kept, filed under access: which of your agents and apps the first start as
 *     4.0.x gave the permissions that version started to check, and which permissions.
 *     app_scope_words_kept beside it: which of your published apps kept permissions their code uses.
 *   2026-10-08: app_fix_drafted, with the agents' news: the fixing agent wrote a corrected draft.
 *   2026-10-04: agent_task_declined, filed with the agents' news and not under trouble: the agent's
 *     refusal and its reason.
 *   2026-09-25: operator_admin_granted, filed under access: which of the operator's full-access agents
 *     the one-time migration gave the permission to administer the installation, one sentence for one
 *     agent and one for several.
 *   2026-09-25: package_installed, a package somebody asked for and the owner approved, filed under
 *     made: one sentence for an install and one for an update, each naming who asked.
 *   2026-10-05: operator_acted, filed under access: an install set an operator applied to your account
 *     says which set, how many packages and how many apps got permissions; any other act is named by
 *     its area and action (secaudit 2026-10, S4).
 *   2026-09-24: memory_accessed_by_operator, one sentence per action (opened, searched, deleted,
 *     restored), filed under access: the operator reaching into your entries is news you read here.
 *   2026-09-23: Composed from components/Timeline.js (Timeline, TimelineRow), which emits the
 *     markup this file wrote; the sentence and the category of each row stay here (UI
 *     consolidation phase 1, a move).
 *   2026-09-23: Composed from the shared parts in css/parts.css and css/parts-steps.css (class names by role, values moved from views/home.css unchanged; UI consolidation slice 1).
 *   v2.2.0 — 2026-08-23 — HomeFeed takes `band`: on the finished home it is one of the ruled
 *     bands (.poster-band), on the onboarding home it keeps its own gap. Title class is the band's.
 *   v2.1.0 — 2026-08-18 — The list becomes a timeline: kindCategory() maps every kind onto six
 *     colours (made / agent work / trouble / money / access / system) and the row carries its
 *     category as a class, so the home card and the history page colour their dots from one rule.
 *   v2.0.0 — 2026-08-18 — The four room cards (Rooms, RoomMenu) are gone with the home's turn into
 *     a status view: the choosing the rooms staged is carried by the chat now, and a component no
 *     screen renders is a copy waiting to drift. The feed, the only part of the finished home a
 *     real owner called inviting, is what this file is.
 *   v1.2.0 — 2026-08-17 — The card shows six rows and offers the rest. A feed that scrolls past a
 *     screen has stopped being a glance, and the record is now long enough to need its own page:
 *     history.js reads the full window and the archive, and shares FeedRow so the two cannot drift.
 *   v1.1.0 — 2026-08-16 — Quiet is information too: when nothing has happened for a few days the
 *     feed says so and offers the next move (the chat), because an empty stretch is the strongest
 *     hint to go make an event rather than wait for one.
 *   v1.0.0 — 2026-08-07 — Initial (remake phases 6–7).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { ago, money, date, dateTime } from '/js/format.js';
import { Timeline, TimelineRow } from '/components/Timeline.js';
import { HelpTip } from '/components/HelpTip.js';
import { customerNode } from '/js/site.js';
import { useAgentNames } from './agent-names.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/**
 * A short, human "when". Exact timestamps are for logs; a feed answers "recently or not".
 *
 * The phrase never gives way to a date here — a feed row three months old still reads better as
 * "3 months ago" than as a date nobody is looking for — so the horizon is Infinity. The words used
 * to come from a `{n} min ago` key family and are CLDR's now, which is what lets a language whose
 * noun changes with the number come out right without anybody writing four more keys for it.
 */
function when(iso) {
  return ago(iso, { horizonDays: Infinity });
}

/**
 * What an agent of the owner did in the owner's place (services/agent-record/act-feed.ts), one sentence for
 * each `act`: which agent, to what. A function each, so the language is the one the page has now.
 */
const AGENT_ACTS = {
  identity_removed: () => tr('home.feed.agentAct.identityRemoved', '{by} removed {name}\'s identity in another system: {what}.'),
  own_identity_removed: () => tr('home.feed.agentAct.ownIdentityRemoved', '{by} removed its own identity in another system: {what}.'),
  directives_set: () => tr('home.feed.agentAct.directivesSet', '{by} changed the instructions and limits of {name}.'),
  directives_reset: () => tr('home.feed.agentAct.directivesReset', '{by} returned the instructions and limits of {name} to the defaults.'),
  hello_test_asked: () => tr('home.feed.agentAct.helloTestAsked', '{by} asked {name} to take the capability test.'),
  task_paused: () => tr('home.feed.agentAct.taskPaused', '{by} paused a task of {name}: {what}.'),
  task_started: () => tr('home.feed.agentAct.taskStarted', '{by} started a task of {name} that waited for your OK: {what}.'),
  task_restarted: () => tr('home.feed.agentAct.taskRestarted', '{by} started a task of {name} again: {what}.'),
  task_released: () => tr('home.feed.agentAct.taskReleased', '{by} gave a draft task to {name}: {what}.'),
  task_changes_asked: () => tr('home.feed.agentAct.taskChangesAsked', '{by} asked {name} to change its plan for a task: {what}.'),
  start_words_set: () => tr('home.feed.agentAct.startWordsSet', '{by} let {name} start work without your OK, also when it has these permissions: {what}. You can take this back on {name}\'s page.'),
  start_words_default: () => tr('home.feed.agentAct.startWordsDefault', '{by} set the work of {name} to wait for your OK again.'),
  goal_approved: () => tr('home.feed.agentAct.goalApproved', '{by} approved a proposed goal: {what}.'),
  lock_set: () => tr('home.feed.agentAct.lockSet', '{by} changed the lock on the structure of your data {what}.'),
  lock_removed: () => tr('home.feed.agentAct.lockRemoved', '{by} removed the lock on the structure of your data {what}.'),
  secret_address_set: () => tr('home.feed.agentAct.secretAddressSet', '{by} set the address your secret goes to: {what}.'),
  secret_address_removed: () => tr('home.feed.agentAct.secretAddressRemoved', '{by} removed the address of your secret {what}. The secret goes nowhere until it gets an address.'),
  secret_use_allowed: () => tr('home.feed.agentAct.secretUseAllowed', '{by} allowed an extension to send your secret: {what}. You can withdraw this on the Access page.'),
  secret_use_declined: () => tr('home.feed.agentAct.secretUseDeclined', '{by} did not allow an extension to send your secret: {what}.'),
  outside_app_use_allowed: () => tr('home.feed.agentAct.outsideAppUseAllowed', '{by} allowed another account\'s capability to use your outside app: {what}. You can withdraw this on the Outside apps page.'),
  outside_app_use_declined: () => tr('home.feed.agentAct.outsideAppUseDeclined', '{by} did not allow another account\'s capability to use your outside app: {what}.'),
  outside_app_use_withdrawn: () => tr('home.feed.agentAct.outsideAppUseWithdrawn', '{by} withdrew the permission of another account\'s capability to use your outside app: {what}.'),
  purchase_limit_set: () => tr('home.feed.agentAct.purchaseLimitSet', '{by} set the daily purchase limit of {name}: {what}. You can change it on {name}\'s page.'),
  purchase_limit_removed: () => tr('home.feed.agentAct.purchaseLimitRemoved', '{by} removed the daily purchase limit of {name}: {what}. {name} does not spend money in that currency now.'),
  lia_owner_choice: () => tr('home.feed.agentAct.liaOwnerChoice', '{by} set the balancing test of {what} so that only you can approve it.'),
  computer_removed: () => tr('home.feed.agentAct.computerRemoved', "{by} removed a computer, and its agents' keys ended: {what}."),
  organism_joined: () => tr('home.feed.agentAct.organismJoined', '{by} accepted an invitation for you: you are now a member of {what}.'),
  post_approved: () => tr('home.feed.agentAct.postApproved', '{by} approved a post that waited for your account {what}.'),
  post_refused: () => tr('home.feed.agentAct.postRefused', '{by} refused a post that waited for your account {what}. It was not published.'),
};

/** The sentence of an agent_acted_for_you row, with its names filled in; '' for an act with none. */
function agentActLine(d) {
  const say = Object.hasOwn(AGENT_ACTS, d.act) ? AGENT_ACTS[d.act]() : '';
  const values = { by: d.by || '', name: d.name || '', what: d.what || '' };
  return say.replace(/\{(\w+)\}/g, (whole, k) => values[k] ?? whole);
}

/**
 * The sentence for one row. Built from a key so the node never decides which language to speak.
 *
 * AN APP'S OWN KIND IS NOT TRANSLATED, AND MUST NOT BE INVENTED. `app:{appId}:{kind}` is a key only
 * the app knows the wording for; the node has no string for it and guessing one would put words in
 * somebody else's mouth. So the row says which app recorded it and what it called the thing, and
 * the app passes `app` in `data` when its display name differs from its id. Dropping these instead
 * would make every row an app wrote invisible, which is the opposite of why apps can write here.
 */
export function line(item) {
  const d = item.data || {};
  if (typeof item.kind === 'string' && item.kind.startsWith('app:')) {
    const [, appId, ...rest] = item.kind.split(':');
    const what = rest.join(':').replace(/_/g, ' ').trim();
    const who = d.app || appId;
    return what ? `${who}: ${what}` : who;
  }
  switch (item.kind) {
    case 'account_created':
      return tr('home.feed.accountCreated', 'Your account was created.');
    case 'welcome_mat':
      return tr('home.feed.welcomeMat', 'You created your introduction page.');
    case 'agent_knocking':
      return tr('home.feed.agentKnocking', 'Your agent is asking to connect.');
    case 'agent_connected':
      return d.name
        ? tr('home.feed.agentConnectedNamed', '{name} is connected.').replace('{name}', d.name)
        : tr('home.feed.agentConnected', 'Your agent is connected.');
    case 'home_initialized':
      return tr('home.feed.homeReady', 'Your home is up and running.');
    case 'room_entered':
      return tr(`home.rooms.${d.room}.entered`, 'You started something new.');

    // ── Recorded events (services/account-events.ts). Same contract as the derived rows above:
    // the server sends a key, the sentence is built here, so the node never decides which
    // language the person reads.
    case 'agent_removed':
      return tr('home.feed.agentRemoved', '{name} is no longer connected.').replace('{name}', d.agent || d.name || '');
    case 'agent_device_takeover':
      return (d.other_sessions_ended === 'yes'
        ? tr('home.feed.agentTakeoverEnded', 'You let a new device take over {name}, and its other sessions were signed out.')
        : tr('home.feed.agentTakeover', 'You let a new device take over {name}. Its other sessions still work.')).replace('{name}', d.name || '');
    case 'agent_task_done':
      return d.title
        ? tr('home.feed.taskDoneTitled', '{agent} finished: {title}').replace('{agent}', d.agent || '').replace('{title}', d.title)
        : tr('home.feed.taskDone', '{agent} finished a task.').replace('{agent}', d.agent || '');
    case 'agent_task_failed':
      return d.title
        ? tr('home.feed.taskFailedTitled', '{agent} could not finish: {title}').replace('{agent}', d.agent || '').replace('{title}', d.title)
        : tr('home.feed.taskFailed', '{agent} could not finish a task.').replace('{agent}', d.agent || '');
    // A refusal with a reason is an answer, not trouble: it is filed with the agents' other news.
    case 'agent_task_declined':
      return tr('home.feed.taskDeclined', '{agent} declined {title}: {reason}')
        .replace('{agent}', d.agent || '').replace('{title}', d.title || '').replace('{reason}', d.reason || '');
    case 'passkey_added':
      return d.label
        ? tr('home.feed.passkeyAddedNamed', 'You added the passkey {name}.').replace('{name}', d.label)
        : tr('home.feed.passkeyAdded', 'You added a passkey.');
    case 'passkey_removed':
      return d.label
        ? tr('home.feed.passkeyRemovedNamed', 'You removed the passkey {name}.').replace('{name}', d.label)
        : tr('home.feed.passkeyRemoved', 'You removed a passkey.');
    case 'two_factor_armed':
      return tr('home.feed.twoFactorArmed', 'You turned on two-step sign-in.');
    case 'two_factor_removed':
      return tr('home.feed.twoFactorRemoved', 'You turned off two-step sign-in.');
    case 'password_changed':
      if (d.how === 'reset') return tr('home.feed.passwordReset', 'Your password was reset with a code sent to your email. If you did not do this, reset it again and check your email account.');
      if (d.how === 'set') return tr('home.feed.passwordSet', 'A password was set for your account, so you can also sign in with your username and this password. If you did not do this, reset the password.');
      return tr('home.feed.passwordChanged', 'You changed your password.');
    case 'session_token_reused':
      return tr('home.feed.sessionTokenReused', 'One of your sign-ins was ended because it was renewed twice. If you were not using another device at that moment, change your password.');
    case 'account_backed_up':
      return tr('home.feed.accountBackedUp', 'A backup of your account was made for the computer "{name}".').replace('{name}', d.name || '');
    case 'two_factor_reset_by_operator':
      return tr('home.feed.twoFactorResetByOperator', 'An operator removed two-step sign-in from your account. Turn it back on if this was not arranged with you.');
    case 'memory_accessed_by_operator':
      if (d.action === 'search') {
        return tr('home.feed.operatorSearchedEntries', "An operator's search showed parts of {count} of your entries.").replace('{count}', d.count || '');
      }
      if (d.action === 'delete') return tr('home.feed.operatorDeletedEntry', 'An operator deleted your entry {key}.').replace('{key}', d.key || '');
      if (d.action === 'restore') return tr('home.feed.operatorRestoredEntry', 'An operator restored your entry {key}.').replace('{key}', d.key || '');
      if (d.action === 'export') return tr('home.feed.operatorExportedEntries', 'An operator took a backup of this installation. It holds {count} of your entries.').replace('{count}', d.count || '');
      return tr('home.feed.operatorOpenedEntry', 'An operator opened your entry {key}.').replace('{key}', d.key || '');
    case 'service_read_entries': {
      // An operator service's agent read with memory:read-as-owner. One entry is named; a list or a
      // search says how many and names a few; `times` is how many calls the line stands for.
      const again = Number(d.times) > 1;
      const say = d.key
        ? (again
          ? tr('home.feed.serviceReadEntryTimes', 'The service {service} read your entry {key} {times} times. It did so with its agent {name}.')
          : tr('home.feed.serviceReadEntry', 'The service {service} read your entry {key}. It did so with its agent {name}.'))
        : (again
          ? tr('home.feed.serviceReadEntriesTimes', 'The service {service} read {count} of your entries in {times} requests, for example {keys}. It did so with its agent {name}.')
          : tr('home.feed.serviceReadEntries', 'The service {service} read {count} of your entries at once, for example {keys}. It did so with its agent {name}.'));
      const values = { service: d.service_name || d.service || '', key: d.key || '', keys: d.keys || '', count: d.count || '', times: d.times || '', name: d.name || '' };
      return say.replace(/\{(\w+)\}/g, (whole, k) => values[k] ?? whole);
    }
    case 'operator_acted':
      if (d.area === 'install-set') {
        return tr('home.feed.operatorInstalledSet', 'An operator installed the install package {set} in your account: {packages} packages, and {apps} apps got permissions. You can see and change the permissions of your apps in your settings.')
          .replace('{set}', d.set || '').replace('{packages}', d.packages || '0').replace('{apps}', d.apps || '0');
      }
      if (d.area === 'backup' && d.action === 'restore') {
        const restored = tr('home.feed.operatorRestoredBackup', 'An operator loaded a backup into this installation. It wrote {records} of your entries and {agents} of your agents.')
          .replace('{records}', d.records || '0').replace('{agents}', d.agents || '0');
        // The restore names these three only when it wrote some (services/node-admin/restore.ts).
        if (!d.actions && !d.boards && !d.transactions) return restored;
        return `${restored} ${tr('home.feed.operatorRestoredBackupMore', 'It also brought back services of yours: {actions}, boards: {boards}, wallet transactions: {transactions}.')
          .replace('{actions}', d.actions || '0').replace('{boards}', d.boards || '0').replace('{transactions}', d.transactions || '0')}`;
      }
      if (d.area === 'account' && d.action === 'disable') return tr('home.feed.operatorAccountDisabled', 'An operator deactivated your account.');
      if (d.area === 'account' && d.action === 'enable') return tr('home.feed.operatorAccountEnabled', 'An operator turned your account back on.');
      if (d.area === 'account' && d.action === 'read_only') {
        return (d.reason
          ? tr('home.feed.operatorAccountReadOnlyReason', 'The operator of this server set your account to read only. You can read, export and delete your data, but not change it. The operator\'s reason: {reason}')
          : tr('home.feed.operatorAccountReadOnly', 'The operator of this server set your account to read only. You can read, export and delete your data, but not change it.'))
          .replace('{reason}', () => d.reason || '');
      }
      if (d.area === 'account' && d.action === 'writable') return tr('home.feed.operatorAccountWritable', 'The operator of this server ended the read-only state of your account. You can make changes again.');
      // The operator's restore of this one account from a backup (services/node-backup/account-restore.ts).
      if (d.area === 'account' && d.action === 'restore_check') {
        return tr('home.feed.operatorAccountRestoreCheck', 'The operator of this server compared your account with the backup of {when}. Nothing was changed.').replace('{when}', () => dateTime(d.backup_made));
      }
      if (d.area === 'account' && d.action === 'restore') {
        return tr('home.feed.operatorAccountRestored', 'The operator of this server restored content of yours from the backup of {when}.').replace('{when}', () => dateTime(d.backup_made));
      }
      if (d.area === 'account' && d.action === 'contracts-stop') return tr('home.feed.operatorContractsStopped', 'An operator stopped the contracts people had paid for in your EXCHANGE listings.');
      if (d.area === 'account' && d.action === 'contracts-run') return tr('home.feed.operatorContractsRun', 'An operator let the contracts people had paid for in your EXCHANGE listings work again.');
      // A computer the operator runs for the account (services/operator/hosted-computers.ts).
      if (d.area === 'computer' && ['add', 'replace-key', 'remove'].includes(d.action)) {
        const say = d.action === 'add' ? tr('home.feed.operatorComputerAdded', 'The operator of this server added the agent computer {name} to your account.')
          : d.action === 'remove' ? tr('home.feed.operatorComputerRemoved', 'The operator of this server removed the agent computer {name} from your account.')
            : tr('home.feed.operatorComputerRenewed', 'The operator of this server renewed the key of your agent computer {name}. The earlier keys on it stopped working, and its agents start on it again when it connects.');
        const line = say.replace('{name}', () => d.name || tr('home.feed.operatorComputerUnnamed', 'without a name'));
        if (d.action === 'add' || !d.agents) return line;
        return `${line} ${tr('home.feed.operatorComputerAgents', 'The keys of these agents stopped working: {agents}. The agents and their data stay, and an agent starts again when you move it to another computer.').replace('{agents}', () => d.agents)}`;
      }
      if (d.area === 'role' && d.action === 'grant') return tr('home.feed.operatorRoleGranted', 'An operator gave you the operator role of this installation.');
      if (d.area === 'role' && d.action === 'revoke') return tr('home.feed.operatorRoleRevoked', 'An operator took the operator role of this installation away from you.');
      // The operator's stop of every agent, and its real drill (services/agent/stop-all.ts).
      if (d.area === 'agents' && d.action === 'stop-all') return tr('home.feed.operatorStoppedAgents', 'The operator stopped every agent on this service, yours too. Your agents start no new work until the operator starts them again. Your Agent status page shows it.');
      if (d.area === 'agents' && d.action === 'stop-drill') return tr('home.feed.operatorDrilledAgents', 'The operator ran a drill: every agent on this service, yours too, was stopped for a short time and started again by itself.');
      if (d.area === 'identity' && d.action === 'verification-level') {
        const level = (n) => tr(`kyc.accountLevel.${n}`, n);
        // An event from before 2026-12-24 has no earlier level.
        if (!d.previous) return tr('home.feed.operatorLevelSet', 'The operator of this server set the verification level of your account. Now: {to}.').replace('{to}', level(d.level));
        return tr('home.feed.operatorLevelChanged', 'The operator of this server changed the verification level of your account. Before: {from}. Now: {to}.')
          .replace('{from}', level(d.previous)).replace('{to}', level(d.level));
      }
      if (d.area === 'identity' && d.action === 'profile-clear') {
        const parts = String(d.parts || '').split(',').filter(Boolean).map((p) => tr(`notiftext.profile_cleared.part.${p}`, p)).join(', ');
        return (d.reason
          ? tr('home.feed.operatorClearedProfileReason', 'The operator of this server cleared content of your profile: {parts}. You can write new content in your profile. The operator\'s reason: {reason}')
          : tr('home.feed.operatorClearedProfile', 'The operator of this server cleared content of your profile: {parts}. You can write new content in your profile.'))
          .replace('{parts}', () => parts).replace('{reason}', () => d.reason || '');
      }
      if (d.area === 'limits' && d.action === 'set') {
        const limits = String(d.limits || '').split(', ').filter(Boolean).map((one) => {
          const [name, value] = one.split(': ');
          return `${tr(`accountLimits.name.${name}`, name)}: ${value === 'node' ? tr('accountLimits.asServer', 'the server\'s setting') : value}`;
        }).join(', ');
        return tr('home.feed.operatorSetLimits', 'The operator of this server changed the limits of your account. {limits}').replace('{limits}', () => limits);
      }
      if (d.area === 'notice' && d.action === 'send') return tr('home.feed.operatorSentNotice', 'The operator of this server sent you a notice: {title}').replace('{title}', d.title || d.code || '');
      if (d.area === 'capability' && d.action === 'read-calls') return tr('home.feed.operatorReadCapabilityCalls', 'The operator of this server read what you sent to the capability {name}. Calls read: {count}.').replace('{name}', d.name || '').replace('{count}', d.count || '0');
      return tr('home.feed.operatorActed', 'An operator made a change in your account ({area}: {action}).')
        .replace('{area}', d.area || '').replace('{action}', d.action || '');
    case 'operator_admin_granted':
      return d.count === '1'
        ? tr('home.feed.operatorAdminGrantedOne', '{name} got the permission to administer this installation because it had full access. You can take it away in the agent\'s settings.').replace('{name}', d.names || '')
        : tr('home.feed.operatorAdminGrantedMany', '{names} got the permission to administer this installation because they had full access. You can take it away in each agent\'s settings.').replace('{names}', d.names || '');
    case 'scope_words_kept':
      // Tokens the person made for agents are revoked, not narrowed, and on another page.
      if (d.what === 'token') {
        return d.count === '1'
          ? tr('home.feed.scopeWordsKeptTokenOne', 'The token {name} keeps working as before after the AIMEAT update: it got the permissions the update now asks for ({words}). You can revoke it on the Access and security page.')
            .replace('{name}', d.names || '').replace('{words}', d.words || '')
          : tr('home.feed.scopeWordsKeptTokenMany', 'The tokens {names} keep working as before after the AIMEAT update: they got the permissions the update now asks for ({words}). You can revoke a token on the Access and security page.')
            .replace('{names}', d.names || '').replace('{words}', d.words || '');
      }
      // An AI function has no settings page of its own: a new version of it holds only what it names.
      if (d.what === 'function') {
        return d.count === '1'
          ? tr('home.feed.scopeWordsKeptFunctionOne', 'Your AI function {name} keeps working as before after the AIMEAT update: it got the permissions the update now asks for ({words}). If you do not want it to have them, ask your AI to publish a new version of the function.')
            .replace('{name}', d.names || '').replace('{words}', d.words || '')
          : tr('home.feed.scopeWordsKeptFunctionMany', 'Your AI functions {names} keep working as before after the AIMEAT update: they got the permissions the update now asks for ({words}). If you do not want a function to have them, ask your AI to publish a new version of it.')
            .replace('{names}', d.names || '').replace('{words}', d.words || '');
      }
      return d.count === '1'
        ? tr('home.feed.scopeWordsKeptOne', '{name} keeps working as before after the AIMEAT update: it got the permissions the update now asks for ({words}). You can take them away in the agent\'s settings.')
          .replace('{name}', d.names || '').replace('{words}', d.words || '')
        : tr('home.feed.scopeWordsKeptMany', '{names} keep working as before after the AIMEAT update: they got the permissions the update now asks for ({words}). You can take them away in each one\'s settings.')
          .replace('{names}', d.names || '').replace('{words}', d.words || '');
    case 'ai_acted_without_asking':
      // What the AI did without asking, on which permission, and who gave that permission when.
      return d.via === 'standing'
        ? tr('home.feed.aiActedStanding', '{name} acted without asking you: {words} ({call}). It may, because your "Allow always" setting has allowed it since {date}.')
          .replace('{name}', d.name || '').replace('{words}', d.words || d.word || '').replace('{call}', d.call || '').replace('{date}', d.setAt ? date(d.setAt) : '')
        : tr('home.feed.aiActedAgent', '{name} acted without asking you: {words} ({call}). It may, because you gave it this permission on its page.')
          .replace('{name}', d.name || '').replace('{words}', d.words || d.word || '').replace('{call}', d.call || '');
    case 'ai_standing_changed':
      // Only the half that changed: a line that says "No longer: –" says nothing.
      if (d.added && d.removed) {
        return tr('home.feed.aiStandingChanged', 'You changed what all of your AIs may do without asking. Allowed always now: {added}. No longer: {removed}.')
          .replace('{added}', d.added).replace('{removed}', d.removed);
      }
      return d.added
        ? tr('home.feed.aiStandingAdded', 'All of your AIs may now do this without asking: {added}.').replace('{added}', d.added)
        : tr('home.feed.aiStandingRemoved', 'Your AIs ask you again before this: {removed}.').replace('{removed}', d.removed || '');
    case 'agent_permissions_added':
      return tr('home.feed.agentPermissionsAdded', '{by} gave {name} new permissions: {words}. You can take them away on {name}\'s page.')
        .replace('{by}', d.by || '').replace(/\{name\}/g, d.name || '').replace('{words}', d.words || '');
    case 'agent_acted_for_you':
      return agentActLine(d);
    case 'app_scope_words_kept':
      return d.count === '1'
        ? tr('home.feed.appScopeWordsKeptOne', 'Your app {name} keeps working as before after the AIMEAT update: it kept the permissions its code uses ({words}). Each app\'s change log in Apps says why; you can remove a permission there with your AI.')
          .replace('{name}', d.names || '').replace('{words}', d.words || '')
        : tr('home.feed.appScopeWordsKeptMany', 'Your apps {names} keep working as before after the AIMEAT update: they kept the permissions their code uses ({words}). Each app\'s change log in Apps says why; you can remove a permission there with your AI.')
          .replace('{names}', d.names || '').replace('{words}', d.words || '');
    case 'app_published':
      return tr('home.feed.appPublished', 'You published {name}.').replace('{name}', d.name || '');
    case 'app_updated':
      return tr('home.feed.appUpdated', 'You updated {name}.').replace('{name}', d.name || '');
    case 'app_fix_drafted':
      return tr('home.feed.appFixDrafted', 'A corrected draft of {app} is waiting for you. Your app is unchanged until you publish it.')
        .replace('{app}', d.app || '');
    case 'visibility_test_ran':
      return tr('home.feed.visibilityTestRan', 'AI services were asked about {company}: {right} answers right, {wrong} wrong, {none} with no information.')
        .replace('{company}', d.company || '').replace('{right}', d.right || '0').replace('{wrong}', d.wrong || '0').replace('{none}', d.none || '0');
    case 'workspace_record_published':
      return tr('home.feed.recordPublished', 'You published {name}.').replace('{name}', d.name || '');
    case 'organism_joined':
      return tr('home.feed.organismJoined', 'You joined {name}.').replace('{name}', d.name || '');
    case 'organism_left':
      return tr('home.feed.organismLeft', 'You left {name}.').replace('{name}', d.name || '');
    case 'organism_member_joined':
      return tr('home.feed.memberJoined', '{who} joined {name}.').replace('{who}', d.who || '').replace('{name}', d.name || '');
    case 'skill_installed':
      return d.agent
        ? tr('home.feed.skillInstalledFor', '{agent} can now do {name}.').replace('{agent}', d.agent).replace('{name}', d.name || '')
        : tr('home.feed.skillInstalled', 'You installed the skill {name}.').replace('{name}', d.name || '');
    case 'extension_installed':
      return tr('home.feed.extensionInstalled', 'You installed the extension {name}.').replace('{name}', d.name || '');
    case 'package_installed':
      return (d.act === 'install'
        ? tr('home.feed.packageInstalled', 'The package {name} is installed. {who} asked for it.')
        : tr('home.feed.packageUpdated', 'The package {name} is updated. {who} asked for it.'))
        .replace('{name}', d.name || '').replace('{who}', d.who || '');
    case 'payment_received':
      return tr('home.feed.paymentReceived', 'You were paid {amount}.').replace('{amount}', d.amount || '');
    case 'payment_sent':
      return tr('home.feed.paymentSent', 'You paid {amount}.').replace('{amount}', d.amount || '');
    case 'contract_started':
      return tr('home.feed.contractStarted', 'A contract started: {name}.').replace('{name}', d.name || '');
    case 'contract_ended':
      return tr('home.feed.contractEnded', 'A contract ended: {name}.').replace('{name}', d.name || '');
    case 'contracts_stopped':
      return tr('home.feed.contractsStopped', 'The operator of this server stopped your contracts with {seller}, whose account is closed: {name}. Nothing is charged for them.')
        .replace('{seller}', d.seller || '').replace('{name}', d.name || '');
    case 'dataspace_request':
      return tr('home.feed.dataspaceRequest', '{who} asks to use {name} through a data space. Approve or decline it.')
        .replace('{who}', d.who || '').replace('{name}', d.name || '');
    case 'app_granted':
      return tr('home.feed.appGranted', 'You gave {name} access.').replace('{name}', d.name || '');
    case 'app_revoked':
      return tr('home.feed.appRevoked', 'You took {name} access away.').replace('{name}', d.name || '');
    case 'ai_budget_reached':
      return tr('home.feed.aiBudgetReached', 'Your AI budget for the day is used up.');

    // Workflows
    case 'workflow_created':
      return tr('home.feed.workflowCreated', 'You created the workflow {name}.').replace('{name}', d.name || '');
    case 'workflow_updated':
      return tr('home.feed.workflowUpdated', 'You changed the workflow {name}.').replace('{name}', d.name || '');
    case 'workflow_deleted':
      return tr('home.feed.workflowDeleted', 'You deleted the workflow {name}.').replace('{name}', d.name || '');
    case 'workflow_run_started':
      return tr('home.feed.workflowRunStarted', '{name} started running.').replace('{name}', d.name || '');
    case 'workflow_run_finished':
      return tr('home.feed.workflowRunFinished', '{name} finished its run.').replace('{name}', d.name || '');
    case 'workflow_run_failed':
      return tr('home.feed.workflowRunFailed', '{name} stopped without finishing.').replace('{name}', d.name || '');

    // Apps doing work
    case 'app_tool_first_use':
      return tr('home.feed.toolFirstUse', '{app} used {tool} for the first time.')
        .replace('{app}', d.app || '').replace('{tool}', d.tool || '');
    case 'app_tool_paid':
      return tr('home.feed.toolPaid', '{app} paid {amount} to use {tool}.')
        .replace('{app}', d.app || '').replace('{amount}', d.amount || '').replace('{tool}', d.tool || '');

    // Money
    case 'checkout_completed':
      return tr('home.feed.checkoutCompleted', 'You bought {what} for {amount}.')
        .replace('{what}', d.what || '').replace('{amount}', d.amount || '');
    case 'checkout_cancelled':
      return tr('home.feed.checkoutCancelled', 'You cancelled a purchase.');

    // AI
    case 'ai_spend_daily':
      return tr('home.feed.aiSpendDaily', 'AI cost you {amount} on {day}.')
        .replace('{amount}', d.amount || '').replace('{day}', d.day || '');
    case 'ai_key_changed':
      return aiKeyLine(d);
    case 'ai_settings_changed':
      // `by` is the agent or app that applied the change with a confirm token; absent, the person did.
      // The name is the part of the identity before '#', the agent's own name.
      // A provider is changed by an agent holding the account's security permission, with no token.
      if (d.by && d.changed === 'provider') {
        return tr('home.feed.aiProviderChangedBy', '{who} changed your AI providers in your name.')
          .replace('{who}', String(d.by).split('#')[0]);
      }
      if (d.by) {
        return tr('home.feed.aiSettingsChangedBy', '{who} changed your AI settings with your confirmation: {changed}.')
          .replace('{who}', String(d.by).split('#')[0]).replace('{changed}', aiChangedWords(d.changed));
      }
      return tr('home.feed.aiSettingsChanged', 'You changed your AI settings: {changed}.').replace('{changed}', aiChangedWords(d.changed));

    // Consent
    case 'consent_granted':
      return tr('home.feed.consentGranted', 'You gave {who} access to {what}.')
        .replace('{who}', d.who || '').replace('{what}', d.what || '');
    case 'consent_revoked':
      return tr('home.feed.consentRevoked', 'You took {who} access to {what} away.')
        .replace('{who}', d.who || '').replace('{what}', d.what || '');
    default:
      // A kind this build does not know renders nothing rather than a blank bullet — a row with no
      // sentence reads as a broken feed, and an older client meeting a newer server should degrade
      // to silence, not to damage.
      return '';
  }
}

/** The AI settings as ai_settings_changed names them (settings-trail.ts AiSettingsChange, routes/ai.ts). */
const AI_CHANGED = {
  provider: ['home.feed.aiChanged.provider', 'AI provider'],
  'provider model': ['home.feed.aiChanged.providerModel', 'a provider\'s model'],
  'model rules': ['home.feed.aiChanged.modelRules', 'model policy'],
  'image rules': ['home.feed.aiChanged.imageRules', 'rules for AI pictures and videos'],
  routing: ['home.feed.aiChanged.routing', 'routing'],
  roles: ['home.feed.aiChanged.roles', 'roles'],
  models: ['home.feed.aiChanged.models', 'models'],
  budget: ['home.feed.aiChanged.budget', 'daily budget'],
  'budget and models': ['home.feed.aiChanged.budgetAndModels', 'daily budget and models'],
  quotas: ['home.feed.aiChanged.quotas', 'daily limits of the apps'],
  allowlist: ['home.feed.aiChanged.allowlist', 'apps that may use AI'],
};

/** What changed, in the person's language. A row may name several, and a name with no words of its own is shown as it is. */
function aiChangedWords(changed) {
  return String(changed || '').split(', ')
    .map((name) => (Object.hasOwn(AI_CHANGED, name) ? tr(...AI_CHANGED[name]) : name)).join(', ');
}

/**
 * A changed AI key (services/ai/settings-trail.ts recordAiKeyChanged): set, removed, or allowed at a
 * provider's new address; `agent` when it is one agent's own key; `by` when an agent did it in the
 * person's name. A row written before 2026-12-22 has none of these and keeps its sentence.
 */
function aiKeyLine(d) {
  const lines = {
    set: ['home.feed.aiKeySet', 'You saved an AI key for {provider}.'],
    setBy: ['home.feed.aiKeySetBy', '{who} saved an AI key for {provider} in your name.'],
    setAgent: ['home.feed.aiKeySetAgent', 'You gave {agent} its own AI key: {provider}.'],
    setAgentBy: ['home.feed.aiKeySetAgentBy', '{who} gave {agent} its own AI key in your name: {provider}.'],
    removed: ['home.feed.aiKeyRemoved', 'You removed the AI key for {provider}.'],
    removedBy: ['home.feed.aiKeyRemovedBy', '{who} removed the AI key for {provider} in your name.'],
    removedAgent: ['home.feed.aiKeyRemovedAgent', 'You removed {agent}\'s own AI key: {provider}.'],
    removedAgentBy: ['home.feed.aiKeyRemovedAgentBy', '{who} removed {agent}\'s own AI key in your name: {provider}.'],
    confirmed: ['home.feed.aiKeyConfirmed', 'You allowed the saved AI keys at the new address of {provider}.'],
    confirmedBy: ['home.feed.aiKeyConfirmedBy', '{who} allowed the saved AI keys at the new address of {provider} in your name.'],
  };
  const line = lines[`${d.action || ''}${d.agent ? 'Agent' : ''}${d.by ? 'By' : ''}`];
  if (!line || !d.provider) return tr('home.feed.aiKeyChanged', 'You set your AI key.');
  // `decide` is the decision model's key, which is TypeSafe's; `decide:<id>` is a decision provider the
  // person added themselves.
  const own = /^decide:(.+)$/.exec(d.provider);
  // The provider's title as the person wrote it; the id in a row written before the title was kept.
  // `openrouter` is also an agent's own OpenRouter key (services/ai/agent-keys.ts), which has no record.
  const name = d.title || (own ? own[1] : d.provider === 'openrouter' ? 'OpenRouter' : d.provider);
  const provider = d.provider === 'decide' ? 'TypeSafe'
    : own ? tr('home.feed.aiKeyDecisionProvider', '{provider} (decision model)').replace('{provider}', name) : name;
  return tr(line[0], line[1])
    .replace('{who}', String(d.by || '').split('#')[0]).replace('{agent}', d.agent || '')
    .replace('{provider}', provider);
}

/** The events whose `data.agent` is an agent's short name (services/agent-task-fanout.ts and friends). */
const AGENT_KINDS = new Set(['agent_task_done', 'agent_task_failed', 'agent_task_declined']);

/**
 * One row in a buyer's words, on a node the store sold: an agent by the name the person sees, a task
 * title that only repeats that name left out, and a new agent said plainly instead of the remake-era
 * "is home" (commercial's crew59 test of the away card, crew64 round of the feed: "morning-digest sai
 * valmiiksi: Aamukatsaus", "morning-digest on kotona"). Elsewhere the row is line() as it was.
 * @param {any} item
 * @param {(short: string) => string} shownName
 */
export function shownLine(item, shownName) {
  if (!customerNode()) return line(item);
  const raw = item.data || {};
  // The server writes an amount and a day as text ("12.50 EUR", "$0.0078", "2026-11-01"); a buyer
  // reads them in the place's own format, as every other figure on the Home (CoS 04.12, via commercial).
  const d = {
    ...raw,
    ...(typeof raw.amount === 'string' ? { amount: shownAmount(raw.amount) } : {}),
    ...(typeof raw.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.day) ? { day: date(raw.day) } : {}),
  };
  item = { ...item, data: d };
  // A charge an app made for a tool is the buyer's own payment, in the currency it was made in, said
  // the same way in every language (CoS 04.40: "Maksoit 0,50 $ (sovellustyökalu)").
  if (item.kind === 'app_tool_paid' && d.amount) {
    return tr('home.feed.toolPaidBuyer', 'You paid {amount} (app tool)').replace('{amount}', d.amount);
  }
  if (item.kind === 'agent_connected') {
    const name = shownName(d.name || d.agent || '');
    return name ? tr('home.away.agentNew', 'A new agent is at work: {name}').replace('{name}', name) : '';
  }
  if (!AGENT_KINDS.has(item.kind)) return line(item);
  const agent = shownName(d.agent || '');
  const title = String(d.title || '').trim().toLowerCase() === agent.toLowerCase() ? '' : d.title;
  return line({ ...item, data: { ...d, agent, title } });
}

/**
 * An amount the server wrote as text, in the reader's own number format: "12.50 EUR" and "$0.0078"
 * become money() in their currency; anything else stays as written.
 * @param {string} text
 */
export function shownAmount(text) {
  const s = String(text).trim();
  const dollar = /^\$\s?(\d+(?:\.\d+)?)$/.exec(s);
  if (dollar) return money(Number(dollar[1]), 'USD');
  const coded = /^(\d+(?:\.\d+)?)\s*([A-Z]{3})$/.exec(s);
  if (coded) return money(Number(coded[1]), coded[2]);
  return s;
}

/**
 * A row that is bookkeeping, not news, for a buyer: the day's AI cost in dollars with an ISO date
 * ("AI maksoi $0.0078 päivänä 2026-11-01."). The buyer's credit is shown in euros on the Home and the
 * AI models page; on other nodes the row stays.
 */
export function isBookkeeping(item) {
  return customerNode() && item?.kind === 'ai_spend_daily';
}

/**
 * Which of six colours one event kind carries on the timeline. Categories, not kinds: a person
 * scanning the trunk asks "did my agents work, did anything break, did money move" — not which of
 * forty kinds a dot is. An app's own kind (app:*) is an app doing work, so it reads as agent work.
 */
export function kindCategory(kind) {
  const k = String(kind || '');
  if (k.startsWith('app:')) return 'agent';
  if (['welcome_mat', 'app_published', 'app_updated', 'workspace_record_published',
    'workflow_created', 'workflow_updated', 'workflow_deleted', 'skill_installed',
    'extension_installed', 'package_installed'].includes(k)) return 'made';
  if (['agent_connected', 'agent_knocking', 'agent_task_done', 'agent_task_declined', 'workflow_run_started',
    'workflow_run_finished', 'app_tool_first_use', 'app_fix_drafted', 'visibility_test_ran'].includes(k)) return 'agent';
  // The operator reset sits with 'trouble' rather than with the other two: a second factor that
  // disappeared without the person doing it is the one row on this feed they must not scroll past.
  if (['agent_task_failed', 'workflow_run_failed', 'ai_budget_reached', 'checkout_cancelled',
    'agent_removed', 'two_factor_reset_by_operator', 'session_token_reused', 'agent_device_takeover'].includes(k)) return 'trouble';
  if (['payment_received', 'payment_sent', 'checkout_completed', 'app_tool_paid', 'ai_spend_daily',
    'contract_started', 'contract_ended', 'contracts_stopped'].includes(k)) return 'money';
  if (['consent_granted', 'consent_revoked', 'dataspace_request', 'app_granted', 'app_revoked', 'organism_joined',
    'organism_left', 'organism_member_joined', 'two_factor_armed', 'two_factor_removed',
    'passkey_added', 'passkey_removed', 'password_changed', 'account_backed_up', 'memory_accessed_by_operator', 'service_read_entries', 'operator_acted', 'operator_admin_granted', 'scope_words_kept', 'app_scope_words_kept', 'agent_permissions_added', 'agent_acted_for_you', 'ai_acted_without_asking', 'ai_standing_changed'].includes(k)) return 'access';
  return 'system';
}

/** After this many days without an event, the feed stops pretending silence is neutral. */
const QUIET_AFTER_DAYS = 3;

/** How many rows the home card shows before it offers the rest. */
const CARD_ROWS = 6;

/** One row. Shared by the card and the full view, so the two cannot drift in how they read. */
export function FeedRow({ item }) {
  const shownName = useAgentNames(customerNode());
  const text = isBookkeeping(item) ? '' : shownLine(item, shownName);
  if (!text) return null;
  return html`
    <${TimelineRow} category=${kindCategory(item.kind)} live=${item.kind === 'agent_knocking'}
      href=${item.link} text=${text} when=${when(item.at)} />`;
}

/** `band`: on the finished home the feed is one of the ruled bands; the onboarding home has none. */
export function HomeFeed({ items, band }) {
  if (!items || !items.length) return null;
  // Quiet is information too. The newest event's age decides: past the threshold, the feed opens
  // with an invitation to go make an event instead of a list that ends three days ago.
  const newestAt = items.reduce((m, it) => Math.max(m, Date.parse(it.at) || 0), 0);
  const quiet = newestAt > 0 && (Date.now() - newestAt) > QUIET_AFTER_DAYS * 86400000;
  const shown = items.filter(it => line(it) && !isBookkeeping(it));
  // The card is a glance, not an archive. The door to everything only appears when there IS more
  // than a glance: a "see all" under six rows offers a page that shows the same six.
  return html`
    <${Timeline} title=${html`${tr('home.feed.title', 'Activity')} <${HelpTip} term="home.feed" label=${tr('home.feed.title', 'Activity')} />`} band=${!!band}
      quiet=${quiet ? { href: '/v1/chat', text: tr('home.feed.quiet', 'No new activity. Open the chat and say what you need.') } : null}
      more=${shown.length > CARD_ROWS ? { href: '/v1/home?history=1', text: tr('home.feed.seeAll', 'Show all activity') } : null}>
      ${shown.slice(0, CARD_ROWS).map((item, i) => html`<${FeedRow} item=${item} key=${i} />`)}
    <//>`;
}
