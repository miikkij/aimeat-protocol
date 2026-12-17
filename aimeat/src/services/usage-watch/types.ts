/**
 * @file src/services/usage-watch/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes of the usage watch: one act as the watch reads it (WatchEvent), a rule
 *   that judges acts (WatchRule, a subset of a Sigma 2.1 rule with its correlation), and what a rule
 *   found (WatchFinding).
 *
 *   ONE SHAPE FOR EVERY SOURCE. The watch reads the usage stream (services/usage/usage-buffer.ts),
 *   the refusal log (services/auth-audit.ts), the answers the node gave (middleware/usage-watch-recorder.ts)
 *   and the signals a few services send (services/usage-watch/signal.ts). Each is turned into a
 *   WatchEvent with the fields the brief asks of every act (B3): who did it, for whom, what, to what,
 *   with what result, when and through which entry point, plus the network it came from.
 *
 *   A RULE IS DATA. The built-in rules (rules-builtin.ts) and the operator's own rules have the same
 *   shape, so a new kind of use takes a setting and no release (B7), and a rule reads as a Sigma rule
 *   to anyone who knows one (F4). Every rule names its ATT&CK, ATLAS and OWASP tags (F3).
 * @structure WatchStream · WatchEvent · WatchClass · WatchSeverity · Matcher · WatchRule · WatchRuleSetting ·
 *   EvidenceLine · WatchFinding · SEVERITY_RANK · CLASSES · SEVERITIES
 * @version-history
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
}
