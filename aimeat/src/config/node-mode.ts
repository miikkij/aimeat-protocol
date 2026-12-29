/**
 * @file src/config/node-mode.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What kind of place this node is, as ONE setting (AIMEAT_NODE_MODE). `standard`, the
 *   default, changes nothing. `consumer` is a node that sells accounts to people who do not know each
 *   other: it gives the settings below another default, so nothing a person makes is public until they
 *   make it public, and an account exists only because an administrator's system made it.
 *
 *   A MODE IS A SET OF DEFAULTS AND NOTHING ELSE. No code path asks which mode the node runs in; each
 *   asks its own setting. So a value the operator sets (environment, config file, command line, Consul,
 *   the Config tab) always wins over the mode's, one setting at a time, and a behaviour a consumer node
 *   needs is a setting any node may turn on by itself.
 *
 *   HOW IT IS APPLIED. loadConfig() calls applyNodeMode() after the start check, so a value the node
 *   does not accept falls back to the mode's default and not to the open one. The values go into the
 *   environment the loaders read, as a config file's do. The variables a mode wrote are remembered,
 *   and a later loadConfig() in the same process takes them out first: a mode's default is never read
 *   back as something the operator set.
 *
 *   WHAT CONTRADICTS IT. nodeModeConflicts() reads the running config and names each setting whose
 *   value takes away what the mode promises. The node starts, because an operator may run any
 *   combination deliberately; the start log names them.
 *
 *   It imports nothing, so config.ts and config-types.ts can import it.
 * @structure NODE_MODES · NodeMode · NODE_MODE_DEFAULTS · clearNodeMode(env) · applyNodeMode(env) ·
 *   withoutModeDefaults(env) · nodeModeVariables() · nodeModeConflicts(config)
 * @usage
 *   applyNodeMode(process.env);                        // in loadConfig, after applyStartSettings
 *   for (const c of nodeModeConflicts(config)) logger.warn(c);
 * @version-history
 *   2026-12-30 — Consumer: AIMEAT_CONNECT_TUNNEL_ENABLED, without which no computer connects.
 *   2026-12-28 — Consumer: AIMEAT_HIDE_ACCOUNTS_FROM_STRANGERS (security review portion 87; Jouni, 2026-12-28).
 *   2026-12-27 — Consumer: AIMEAT_HIDE_CLOSED_CONTENT, AIMEAT_REPORTER_MIN_AGE_DAYS, AIMEAT_BINDING_DECISIONS
 *     and AIMEAT_PUBLIC_REPORTS (phase 5).
 *   2026-12-27 — Consumer: the limits of one account, AIMEAT_MESSAGES_NEW_PEOPLE_PER_DAY,
 *     AIMEAT_MESSAGES_NEW_ACCOUNT_PEOPLE_PER_DAY, AIMEAT_MESSAGES_ONE_UNTIL_ACCEPTED and
 *     AIMEAT_QUOTA_PER_ACCOUNT (phase 5), AIMEAT_AGENTS_MAX_PER_ACCOUNT (phase 6), and AIMEAT_AGENTS_WAIT_FOR_COMPUTER_HOURS (phase 8). How long an account is new, 7 days, is the code's default.
 *   v1.0.0 — 2026-12-26 — Initial: standard and consumer (consumer accounts phase 4; Jouni, 2026-12-25).
 */

export const NODE_MODES = ['standard', 'consumer'] as const;
export type NodeMode = typeof NODE_MODES[number];

/** One setting a mode gives another default. */
interface ModeDefault {
  variable: string;
  /** The config key it lands on, and the running value it gives. */
  key: string;
  value: string | boolean | number;
  /** What another value of this setting takes away from the mode's promise; absent when it takes nothing away. */
  lost?: string;
}

const CONSUMER: readonly ModeDefault[] = [
  // Who gets an account. AIMEAT_EMAIL_CONFIRMATION_REQUIRED is not here: an account that is provisioned has a proven
  // address from the start, and the setting keeps the first operator out of a new node until it can send mail.
  { variable: 'AIMEAT_REGISTRATION_MODE', key: 'registrationMode', value: 'provisioned', lost: 'people can get an account here without buying one' },
  { variable: 'AIMEAT_PROTECT_ACCOUNT_NAMES', key: 'protectAccountNames', value: true, lost: 'a new account can take the name of a deleted one, or a name that looks like this service' },
  // Who sees whom.
  { variable: 'AIMEAT_MEMBERS_SEE_EACH_OTHER', key: 'membersSeeEachOther', value: false, lost: 'every person here is in every other person\'s contacts' },
  { variable: 'AIMEAT_PRESENCE_DEFAULT', key: 'presenceDefault', value: 'contacts', lost: 'a stranger sees when a person is online, unless the person hides it' },
  { variable: 'AIMEAT_DEFAULT_AGENT_LISTED', key: 'defaultAgentListed', value: false, lost: 'a new agent is in the public list of agents' },
  { variable: 'AIMEAT_HIDE_UNLISTED_AGENTS', key: 'hideUnlistedAgents', value: true, lost: 'an agent that is in no list still answers a stranger who has its address' },
  { variable: 'AIMEAT_HIDE_ACCOUNTS_FROM_STRANGERS', key: 'hideAccountsFromStrangers', value: true, lost: 'anyone can check whether a person has an account here, and read the name on it' },
  // Where new content starts.
  { variable: 'AIMEAT_DEFAULT_APP_UPLOAD_VISIBILITY', key: 'defaultAppUploadVisibility', value: 'private', lost: 'a file an app uploads is public without the person choosing it' },
  { variable: 'AIMEAT_DEFAULT_BOARD_VISIBILITY', key: 'defaultBoardVisibility', value: 'private', lost: 'a new board is public without the person choosing it' },
  { variable: 'AIMEAT_DEFAULT_ORGANISM_VISIBILITY', key: 'defaultOrganismVisibility', value: 'private', lost: 'a new organism is in the public list without the person choosing it' },
  { variable: 'AIMEAT_DEFAULT_SHARE_ACCESS', key: 'defaultShareAccess', value: 'organism', lost: 'a workspace shared without saying who may open it is open to more than its organism' },
  { variable: 'AIMEAT_DEFAULT_DATAPACKAGE_VISIBILITY', key: 'defaultDatapackageVisibility', value: 'private', lost: 'a new data package is public without the person choosing it' },
  { variable: 'AIMEAT_CSM_DEFAULT_VISIBILITY', key: 'csmDefaultVisibility', value: 'private', lost: 'a new data description is public without the person choosing it' },
  { variable: 'AIMEAT_REALTIME_ROOM_DEFAULT', key: 'realtimeRoomDefault', value: 'private', lost: 'a new live room is in the public list without the person choosing it' },
  { variable: 'AIMEAT_APP_DEFAULT_LISTING', key: 'appDefaultListing', value: 'unlisted', lost: 'a new app is in the catalogue without the person choosing it' },
  { variable: 'AIMEAT_APP_DEFAULT_ACCESS', key: 'appDefaultAccess', value: 'owner', lost: 'a new app opens for others without the person choosing it' },
  { variable: 'AIMEAT_PUBLISH_GATE', key: 'publishGate', value: 'agents-and-apps', lost: 'an agent or an app can make something public without asking the person' },
  // An app may have users of its own, who have no account on this node.
  { variable: 'AIMEAT_PARTY_SELF_REGISTRATION', key: 'partySelfRegistration', value: 'on' },
  // One account's components do not take a name from another, and stay as private as they were made.
  { variable: 'AIMEAT_EXT_COMPONENT_NAMES', key: 'extensionComponentNames', value: 'own', lost: 'one person\'s extension or cortex can take a short name from everybody else' },
  { variable: 'AIMEAT_CORTEX_PRIVATE_PARTS', key: 'cortexPrivateParts', value: true, lost: 'a private cortex shows its parts to everybody once it is in use' },
  // Someone who misbehaves: their content goes with the account, and new accounts cannot hide another's content together.
  { variable: 'AIMEAT_HIDE_CLOSED_CONTENT', key: 'hideClosedContent', value: true, lost: 'the apps, files and pages of an account you close stay on the internet' },
  { variable: 'AIMEAT_REPORTER_MIN_AGE_DAYS', key: 'reporterMinAgeDays', value: 7 },
  { variable: 'AIMEAT_BINDING_DECISIONS', key: 'bindingDecisions', value: true, lost: 'somebody can put back the content you removed' },
  { variable: 'AIMEAT_PUBLIC_REPORTS', key: 'publicReports', value: true, lost: 'a person without an account cannot report a page to you' },
  // What one account may do to the others, and how much of the node it may fill.
  { variable: 'AIMEAT_MESSAGES_NEW_PEOPLE_PER_DAY', key: 'messagesNewPeoplePerDay', value: 20 },
  { variable: 'AIMEAT_MESSAGES_NEW_ACCOUNT_PEOPLE_PER_DAY', key: 'messagesNewAccountPeoplePerDay', value: 5 },
  { variable: 'AIMEAT_MESSAGES_ONE_UNTIL_ACCEPTED', key: 'messagesOneUntilAccepted', value: true, lost: 'a stranger can send a person any number of messages before the person answers' },
  { variable: 'AIMEAT_QUOTA_PER_ACCOUNT', key: 'quotaPerAccount', value: true, lost: 'an account gets one more quota with every agent it adds' },
  { variable: 'AIMEAT_AGENTS_MAX_PER_ACCOUNT', key: 'agentsMaxPerAccount', value: 20 },
  // A person's agents work on a computer that connects to the node: their own, or one the operator runs for them.
  { variable: 'AIMEAT_CONNECT_TUNNEL_ENABLED', key: 'connectTunnelEnabled', value: true, lost: 'no computer can connect, so a person\'s agents have nowhere to work' },
  // A person's own computer is switched off at night, and their agent's work waits for it.
  { variable: 'AIMEAT_AGENTS_WAIT_FOR_COMPUTER_HOURS', key: 'agentsWaitForComputerHours', value: 72 },
  // What the operator watches, and who reads the node's own figures.
  { variable: 'AIMEAT_CONTENT_RISK', key: 'contentRiskMode', value: 'on', lost: 'text that tries to steer a person\'s AI is not marked' },
  { variable: 'AIMEAT_USAGE_WATCH', key: 'usageWatchMode', value: 'shadow' },
  { variable: 'AIMEAT_STATS_ACCESS', key: 'statsAccess', value: 'operator', lost: 'others than the operator read this node\'s figures' },
  { variable: 'AIMEAT_METRICS_ACCESS', key: 'metricsAccess', value: 'operator', lost: 'others than the operator read this node\'s metrics' },
];

/** The defaults each mode gives, by mode. */
export const NODE_MODE_DEFAULTS: Readonly<Record<NodeMode, readonly ModeDefault[]>> = { standard: [], consumer: CONSUMER };

/** The mode a config or an environment names; anything unknown is refused at start (start-check.ts REFUSE_ON_INVALID). */
export function nodeModeOf(raw: string | undefined): NodeMode {
  return raw === 'consumer' ? 'consumer' : 'standard';
}

/** The variables the last applyNodeMode() wrote in this process, with the value it wrote. */
// process-local: nothing breaks with a second process; each one writes its own process.env at its start.
const written = new Map<string, string>();

/** Takes out of `env` what an earlier applyNodeMode() wrote and nobody changed since. */
export function clearNodeMode(env: NodeJS.ProcessEnv = process.env): void {
  for (const [variable, value] of written) if (env[variable] === value) delete env[variable];
  written.clear();
}

/** Writes the mode's defaults into `env` for every setting nobody set. */
export function applyNodeMode(env: NodeJS.ProcessEnv = process.env): void {
  for (const { variable, value } of NODE_MODE_DEFAULTS[nodeModeOf(env.AIMEAT_NODE_MODE)]) {
    if (env[variable] !== undefined) continue;
    env[variable] = String(value);
    written.set(variable, String(value));
  }
}

/**
 * The environment without what the mode wrote: only what somebody set. For whoever hands the settings on (a node
 * backup, a restore, the new process of a restart), which would otherwise hold a mode's default as a setting.
 */
export function withoutModeDefaults(env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([variable, value]) => written.get(variable) !== value));
}

/** The variables whose value the node's mode gave in this process: nobody set them. */
export function nodeModeVariables(): string[] {
  return [...written.keys()];
}

/** One sentence per setting whose running value contradicts the node's mode; empty on a standard node. */
export function nodeModeConflicts(config: { nodeMode: NodeMode }): string[] {
  const running = config as Record<string, unknown> & { nodeMode: NodeMode };
  const out = NODE_MODE_DEFAULTS[config.nodeMode]
    .filter(d => d.lost && running[d.key] !== d.value)
    .map(d => `${d.variable} is ${JSON.stringify(running[d.key])} on a node in ${config.nodeMode} mode, whose default is ${JSON.stringify(d.value)}: ${d.lost}.`);
  // Two modes at once: a closed node shows nothing to the internet, and a consumer node's people share there.
  if (config.nodeMode === 'consumer' && running.contentAccess === 'signed-in') {
    out.push('AIMEAT_CONTENT_ACCESS is "signed-in" on a node in consumer mode: nothing a person makes public is shown to someone who is not signed in here, and every account reads what was made public.');
  }
  return out;
}
