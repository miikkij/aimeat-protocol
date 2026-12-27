/**
 * @file src/services/usage-watch-record/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes of the usage watch: one act as the watch reads it (WatchEvent), a rule
 *   that judges acts (WatchRule, a subset of a Sigma 2.1 rule with its correlation), and what a rule
 *   found (WatchFinding).
 *
 *   ONE SHAPE FOR EVERY SOURCE. The watch reads the usage stream (services/usage/usage-buffer.ts),
 *   the refusal log (services/security/auth-audit.ts), the answers the node gave (middleware/usage-watch-recorder.ts)
 *   and the signals a few services send (services/usage-watch/signal.ts). Each is turned into a
 *   WatchEvent with the fields the brief asks of every act (B3): who did it, for whom, what, to what,
 *   with what result, when and through which entry point, plus the network it came from.
 *
 *   A RULE IS DATA. The built-in rules (rules-builtin.ts) and the operator's own rules have the same
 *   shape, so a new kind of use takes a setting and no release (B7), and a rule reads as a Sigma rule
 *   to anyone who knows one (F4). Every rule names its ATT&CK, ATLAS and OWASP tags (F3).
 * @structure WatchStream · WatchEvent · WatchClass · WatchSeverity · Matcher · WatchRule · WatchRuleSetting ·
 *   EvidenceLine · WatchFinding · SEVERITY_RANK · CLASSES · SEVERITIES · StepKind · STEP_KINDS ·
 *   NEVER_AUTOMATIC · StepPolicyItem · WatchStep
 * @version-history
 *   2026-12-24 — A policy row's `act` says that a mail act covers every way of sending (security review,
 *     item 49.4).
 *   v1.2.0 — 2026-12-23 — A step says why it did not come to hold (`problem`), and a finding why a step was
 *     not taken (`refused`); a finding says that an erased person was taken out (`forgotten`) and that a
 *     confirmation is under way (`confirming`) (security review portion 49).
 *   v1.1.0 — 2026-12-17 — The steps (E1): StepKind, StepPolicyItem, WatchStep, and a finding's steps.
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */

/** Where an event came from. */
export type WatchStream = 'usage' | 'refusal' | 'response' | 'signal';

/** One act, as every rule reads it. Strings are empty when unknown, never undefined. */
export interface WatchEvent {
  /** Milliseconds since the epoch. */
  at: number;
  stream: WatchStream;
  /** The entry point: http, mcp, apptool, federation, extension, webhook, registration, mail, ... */
  entry: string;
  /** The principal that acted (a GHII, GAII or GEAI), or empty for an unidentified caller. */
  actor: string;
  /** owner, agent, app, eco, operator, federated, anon. */
  actor_kind: string;
  /** The person in whose name the actor acted, or empty. */
  owner: string;
  /** The act: `METHOD /route` for HTTP, the tool or call name otherwise, the signal name for a signal. */
  act: string;
  /** What the act was aimed at: a path, an account name, an app, an organism. */
  target: string;
  outcome: 'ok' | 'refused' | 'error';
  /** The HTTP status, or 0. */
  status: number;
  /** The code the caller got, or the signal's detail word. */
  code: string;
  /** The network the request came from, cut to the operator's precision (utils/ip-precision.ts). */
  source: string;
  /** The user agent, at most 200 characters. */
  ua: string;
  /** The kind of credential presented: none, cookie, pat, bearer-jwt, ... */
  credential: string;
  /** A twelve-character digest of the credential presented, or empty. */
  credential_digest: string;
  /** The known harmless source this matched (config usage_watch.known_sources), or empty. */
  known: string;
  /** Where the original line is: a usage call id, or a refusal line's time. */
  ref: string;
  /** For a signal: a number it carries (a count, a size), or 0. */
  n: number;
}

/** The brief's four classes (C1). */
export type WatchClass = 'attack' | 'malicious' | 'suspicious' | 'harmless';
export const CLASSES: readonly WatchClass[] = ['attack', 'malicious', 'suspicious', 'harmless'];

export type WatchSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical';
export const SEVERITIES: readonly WatchSeverity[] = ['info', 'low', 'medium', 'high', 'critical'];
export const SEVERITY_RANK: Record<WatchSeverity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

/** A field test: one value or a list of which any matches. */
export type Matcher = string | number | boolean | Array<string | number | boolean>;

export interface WatchRule {
  /** Stable id; a built-in starts with `uw-`. */
  id: string;
  title: string;
  /** The brief's kind (B5), 1 to 12, or 0 for an operator's rule outside them. */
  kind: number;
  class: WatchClass;
  severity: WatchSeverity;
  /** What the finding says, with {count}, {window} and {threshold} filled in. Plain words. */
  reason: string;
  tags: { attack?: string[]; atlas?: string[]; owasp_llm?: string[]; appsensor?: string[] };
  /** Sigma detection: every key of `selection` must match; an event `filter` matches is left out. */
  detection: { selection: Record<string, Matcher>; filter?: Record<string, Matcher> };
  /** Sigma correlation: how many in what time, counted per group. */
  correlation: {
    type: 'event_count' | 'value_count';
    group_by: string[];
    /** Seconds. */
    timespan: number;
    gte: number;
    /** For value_count: the field whose distinct values are counted. */
    field?: string;
  };
  /**
   * When the acts come from an agent, app or ecosystem app of a person on this node, the class and
   * severity to give instead: a person's own automation that keeps failing is not an attack (B6).
   */
  own_automation?: { class: WatchClass; severity: WatchSeverity };
  /** Raise the threshold to this many times the usual peak of the node, once enough is known (C3). */
  baseline_factor?: number;
  /** shadow: recorded, never acted on (A6). Absent: the node's mode. */
  mode?: 'shadow' | 'live';
  enabled?: boolean;
}

/** An operator's change to a built-in rule (usage_watch.rule_settings). */
export interface WatchRuleSetting {
  rule: string;
  enabled?: boolean;
  mode?: 'shadow' | 'live';
  gte?: number;
  timespan?: number;
  severity?: WatchSeverity;
  class?: WatchClass;
}

/** One act a finding rests on, short enough to keep twenty of (C2). */
export interface EvidenceLine {
  at: string;
  stream: WatchStream;
  act: string;
  target: string;
  status: number;
  code: string;
  outcome: string;
  actor: string;
  source: string;
  /** Where the original line is: a usage call id, or a refusal line's time. */
  ref: string;
}

export interface WatchFinding {
  id: string;
  rule: string;
  kind: number;
  title: string;
  class: WatchClass;
  severity: WatchSeverity;
  /** What the rule's class and severity were before a known source, own automation or a correction. */
  rule_class: WatchClass;
  rule_severity: WatchSeverity;
  mode: 'shadow' | 'live';
  /** The values the rule counted by: { source: '198.51.100.0/24' } or { actor: '...' }. */
  group: Record<string, string>;
  actor: string;
  actor_kind: string;
  owner: string;
  source: string;
  /** The finding's reason in plain words, with its numbers. */
  reason: string;
  params: { count: number; window_s: number; threshold: number };
  count: number;
  first_at: string;
  last_at: string;
  evidence: EvidenceLine[];
  /** Other actors and networks the same acts came from, and why they are linked (B4). */
  related: { actors: string[]; sources: string[]; basis: string };
  tags: WatchRule['tags'];
  /** The known harmless source the acts matched, when one did. */
  known?: string;
  /** Set when the acts came from a person's own automation. */
  own_automation?: true;
  status: 'open' | 'confirmed' | 'dismissed';
  /** An operator's correction of the class (C5). */
  corrected?: { class: WatchClass; by: string; at: string; note?: string };
  /** The incident a confirmed finding opened (D4). */
  incident?: string;
  /** When an operator's confirmation started, while its incident is being opened. */
  confirming?: string;
  /**
   * The steps the step policy names for this finding. In live mode each is a step taken or proposed
   * (its id in `step`); in shadow mode only what would have been done, so a week in shadow mode shows
   * what live mode would do (A6).
   */
  steps?: Array<{ kind: StepKind; auto: boolean; hours: number; step?: string; /** Why the step was not taken; then `step` is absent. */ refused?: string }>;
  /**
   * A model's second view of the finding (C4), when usage_watch.model_assist is on: the class it would
   * give, how sure it is (0 to 1) and why. It never changes the finding's class or severity.
   */
  model?: { class: WatchClass; confidence: number; why: string; model: string; at: string };
  /** An erased person was taken out of this finding: only its counts change from here on. */
  forgotten?: true;
}

/**
 * The steps the watch can take (E1), lightest first. None deletes anything or keeps a person from
 * reading and exporting their own data (E3, E5):
 * - mark: the caller is marked on the operator's page; nothing changes for them.
 * - slow: each request from the network or the account waits a moment first.
 * - block_action: one act (a REST route prefix or an MCP tool) is refused to the account or agent.
 * - block_source: a network's requests without a valid sign-in are refused; a signed-in person passes.
 * - stop_agent: one agent is stopped, as its owner stops it; its owner can start it again.
 * - suspend: the account and its agents may read and export but not write, send or publish.
 */
export type StepKind = 'mark' | 'slow' | 'block_action' | 'block_source' | 'stop_agent' | 'suspend';
export const STEP_KINDS: readonly StepKind[] = ['mark', 'slow', 'block_action', 'block_source', 'stop_agent', 'suspend'];
/** A step no setting lets the watch take by itself: it limits a person's whole account (E3). */
export const NEVER_AUTOMATIC: ReadonlySet<StepKind> = new Set(['suspend']);

/** One row of usage_watch.step_policy: which findings get which step. */
export interface StepPolicyItem {
  step: StepKind;
  when: {
    rule?: string[];
    class?: WatchClass[];
    /** The finding's severity is at least this. */
    severity_gte?: WatchSeverity;
    /** true: only when no account is among the acts; false: only when one is. */
    no_account?: boolean;
    /** true: only when the caller is an agent. */
    agent?: boolean;
  };
  /** How long the step holds; 0 for a mark or a stop that holds until lifted. */
  hours: number;
  /** For slow: how long each request waits, in milliseconds. */
  delay_ms?: number;
  /**
   * For block_action: the acts refused, comma-separated: an MCP tool name, or `METHOD /path-prefix`. One
   * of the mail acts (steps-enforce.ts MAIL_SEND_ACTS) covers every way the account sends mail out.
   */
  act?: string;
}

/** A step: proposed, holding, or over (E1, E2, E4, E7). */
export interface WatchStep {
  id: string;
  kind: StepKind;
  status: 'proposed' | 'active' | 'lifted' | 'declined' | 'expired';
  /** What it holds: a network, an account (GHII), an agent (GAII), and for block_action the act. */
  target: { source?: string; account?: string; actor?: string; act?: string };
  finding?: string;
  rule?: string;
  reason: string;
  /** Who took or proposed it: `watch` for the step policy, or the principal, and how. */
  by: string;
  via: 'policy' | 'operator' | 'external';
  created_at: string;
  /** Why the last approval did not make it hold: the step waits again (F-d4b464b9bb). */
  problem?: { code: string; message: string; at: string };
  activated_at?: string;
  activated_by?: string;
  /** When it ends by itself; absent for one that holds until lifted. */
  until?: string;
  hours: number;
  delay_ms?: number;
  ended_at?: string;
  ended_by?: string;
  /** The person is told at once, or no earlier than this (a deferral the operator set, E6). */
  notify_after?: string;
  notified_at?: string;
  /** The person asked for the step to be looked at again (E6). */
  review?: { at: string; by: string; note: string; answered_at?: string; answer?: string };
}
