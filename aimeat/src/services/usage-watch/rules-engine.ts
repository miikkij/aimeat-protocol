/**
 * @file src/services/usage-watch/rules-engine.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Judges acts against rules: which rules are in force (the built-in ones with the
 *   operator's changes, plus the operator's own), whether one act matches a rule's detection, and the
 *   counting per group in a sliding window that turns matching acts into a finding.
 *
 *   IN MEMORY, BOUNDED BY CONSTRUCTION. The windows live in this process and nowhere else: the acts
 *   are already kept by the stores they came from (the usage stream, the refusal log), and a second
 *   copy is what the brief forbids (D4, F1). How many acts a window holds is chosen by whoever is
 *   attacking, so every structure here has a ceiling: groups per rule, times per group, evidence per
 *   group. Past a ceiling the oldest goes, which loses the start of a flood and never the node. A group
 *   whose window has passed goes by itself, and all rules together share one ceiling of groups
 *   (watch.ts). An IPv6 caller is counted by its /64 network, which one customer holds as a whole
 *   (the network middleware/rate-limit.ts ipRateKey counts by).
 *   A count of acts is kept per slot of time, so a threshold can be as high as the check accepts; a count
 *   of different values is at most MAX_TIMES, and a threshold above it is refused.
 *   Each process counts what it sees; on a node with several processes a threshold applies per
 *   process, as the rate limits do.
 *
 *   A KNOWN SOURCE NEVER HIDES A FINDING. A user agent is a string the caller writes, so a match with
 *   usage_watch.known_sources lowers only a finding about volume or unusual use (class suspicious) to
 *   low. A finding of class attack or malicious keeps its severity, and either way the finding names the
 *   known source it matched (B6, H3).
 *
 *   THE USUAL LEVEL (C3). A rule with `baseline_factor` remembers the highest count any group reached
 *   in each of its last 24 windows, and once six are known its threshold is at least that factor
 *   times their median: a node whose ordinary peak is high is judged against itself.
 * @structure effectiveRules · validateRule · matches · RuleCounter · Trigger · describeWindow
 * @version-history
 *   v1.2.0 — 2026-12-24 — A known source no longer lowers a finding of class attack or malicious
 *     (security review, item 49.2; Jouni, 2026-12-24).
 *   v1.1.1 — 2026-12-23 — An erased person leaves the evidence of every group, a path that names them included
 *     (change-prover, security review portion 49).
 *   v1.1.0 — 2026-12-23 — Security review portion 49: a group goes when its window has passed, and IPv6 is
 *     counted per /64 (F-c56ec27ba3, F-7950345ec3); a threshold above 5000 acts works (F-32fc3f8eb6);
 *     tags, own_automation and baseline_factor are checked, and tags are optional (F-542494f5c9); a
 *     pattern that takes long is refused when it is saved.
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { truncateIp } from '../../utils/ip-precision.js';
import { testWithin, unsafeRegexReason } from '../../utils/regex-safety.js';
import { BUILTIN_RULES } from './internal/rules-builtin.js';
import {
  CLASSES, SEVERITIES, SEVERITY_RANK, type EvidenceLine, type Matcher, type WatchClass, type WatchEvent,
  type WatchRule, type WatchRuleSetting, type WatchSeverity,
} from '../usage-watch-record/types.js';

/** Groups one rule keeps at once; the group not seen for the longest goes first. */
const MAX_GROUPS = 5000;
/** Slots of time, or different values, one group keeps; past it the oldest goes. */
const MAX_TIMES = 5000;
/** The longest text a pattern is matched against: a field of an act (events.ts). */
const LONGEST_FIELD = 300;
/** How long one match of an operator's pattern may take on that text. */
const PATTERN_MS = 50;
/** How many times a match that got no CPU time is tried again. */
const PATTERN_TRIES = 6;
/** Acts kept as evidence per group. */
export const EVIDENCE_PER_GROUP = 20;
/** Other actors and networks named per group. */
const MAX_RELATED = 10;
/** Windows remembered for the usual level. */
const BASELINE_WINDOWS = 24;

const FIELDS: ReadonlySet<string> = new Set([
  'stream', 'entry', 'actor', 'actor_kind', 'owner', 'act', 'target', 'outcome', 'status', 'code', 'source',
  'ua', 'credential', 'credential_digest', 'known', 'n', 'who',
]);
const MODIFIERS: ReadonlySet<string> = new Set(['', 'contains', 'startswith', 'endswith', 're', 'gte', 'lte', 'ne', 'exists']);

/** A field of an event, `who` being the actor or, for an unidentified caller, the network. */
function fieldOf(e: WatchEvent, field: string): string | number {
  if (field === 'who') return e.actor || e.source;
  const v = (e as unknown as Record<string, unknown>)[field];
  return typeof v === 'number' ? v : typeof v === 'string' ? v : '';
}

/** A field as a group counts it: an IPv6 address is its /64 network, which one caller holds as a whole. */
function groupValueOf(e: WatchEvent, field: string): string {
  const v = String(fieldOf(e, field));
  if (field !== 'source' && !(field === 'who' && !e.actor)) return v;
  const [addr, bits] = v.split('/');
  return addr.includes(':') && Number(bits ?? 128) > 64 ? truncateIp(addr, { v4: 32, v6: 64 }) : v;
}

/** Why an operator's pattern cannot be used, or null: it is matched against every act the watch reads. */
function patternProblem(pattern: string): string | null {
  // Compiled with the flag the matching uses (regexOf). An invalid pattern has the engine's own reason.
  const unsafe = unsafeRegexReason(pattern, 'i');
  if (unsafe) return unsafe;
  const re = new RegExp(pattern, 'i');
  // Measured on the longest text of one repeated character that does not match at its end. testWithin's
  // limit is the wall clock. A match that reached it without using that much CPU time was not slow: the
  // machine gave the thread no turn. It is tried again with a longer limit (utils/schema-pattern.ts).
  for (const c of new Set([...'a0/ .-', ...pattern.replace(/[\\^$*+?()[\]{}|]/g, '')])) {
    const text = c.repeat(LONGEST_FIELD) + '\u0000';
    let hit: boolean | null = null;
    let spent = 0;
    for (let tries = 0; hit === null && tries < PATTERN_TRIES && spent < PATTERN_MS / 2; tries++) {
      const started = process.threadCpuUsage();
      hit = testWithin(re, text, PATTERN_MS * 2 ** tries);
      const used = process.threadCpuUsage(started);
      spent += (used.user + used.system) / 1000;
    }
    if (hit === null) return `it takes longer than ${PATTERN_MS} ms on ${LONGEST_FIELD} characters`;
  }
  return null;
}

// Every rule in force passed validateRule, which refuses a pattern that does not compile, so
// compiling here does not throw.
// process-local: a cache of compiled patterns; each process compiles its own.
const regexCache = new Map<string, RegExp>();
function regexOf(pattern: string): RegExp {
  let re = regexCache.get(pattern);
  if (!re) {
    if (regexCache.size > 500) regexCache.clear();
    re = new RegExp(pattern, 'i');
    regexCache.set(pattern, re);
  }
  return re;
}

function one(value: string | number, modifier: string, want: string | number | boolean): boolean {
  const s = String(value).toLowerCase();
  const w = String(want).toLowerCase();
  switch (modifier) {
    case '': return typeof want === 'number' ? Number(value) === want : s === w;
    case 'contains': return s.includes(w);
    case 'startswith': return s.startsWith(w);
    case 'endswith': return s.endsWith(w);
    case 're': return regexOf(String(want)).test(String(value));
    case 'gte': return Number(value) >= Number(want);
    case 'lte': return Number(value) <= Number(want);
    case 'ne': return s !== w;
    case 'exists': return (value !== '' && value !== 0) === (want === true || w === 'true');
    default: return false;
  }
}

function keyMatches(e: WatchEvent, key: string, want: Matcher): boolean {
  const [field, modifier = ''] = key.split('|');
  const value = fieldOf(e, field);
  const wants = Array.isArray(want) ? want : [want];
  // `ne` asks that the value is none of them; every other modifier asks that it is any of them.
  return modifier === 'ne' ? wants.every(w => one(value, modifier, w)) : wants.some(w => one(value, modifier, w));
}

/** Whether an act matches a rule's detection: every selection key, and no filter key set. */
export function matches(rule: Pick<WatchRule, 'detection'>, e: WatchEvent): boolean {
  for (const [k, v] of Object.entries(rule.detection.selection)) if (!keyMatches(e, k, v)) return false;
  const filter = rule.detection.filter;
  if (filter && Object.keys(filter).length && Object.entries(filter).every(([k, v]) => keyMatches(e, k, v))) return false;
  return true;
}

/**
 * Why a rule cannot be used, or null. An operator's rule is checked when it is saved and again when
 * it is loaded; one that fails is left out and named, never guessed at.
 */
export function validateRule(r: unknown): string | null {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'a rule is an object';
  const rule = r as Partial<WatchRule>;
  if (typeof rule.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,79}$/.test(rule.id)) return 'id: 2 to 80 lower-case letters, digits, dots, dashes or underscores';
  if (typeof rule.title !== 'string' || !rule.title.trim() || rule.title.length > 200) return `${rule.id}: title is required, at most 200 characters`;
  if (typeof rule.kind !== 'number' || !Number.isInteger(rule.kind) || rule.kind < 0 || rule.kind > 12) return `${rule.id}: kind is 0 to 12`;
  if (!CLASSES.includes(rule.class as WatchClass)) return `${rule.id}: class is one of ${CLASSES.join(', ')}`;
  if (!SEVERITIES.includes(rule.severity as WatchSeverity)) return `${rule.id}: severity is one of ${SEVERITIES.join(', ')}`;
  if (typeof rule.reason !== 'string' || rule.reason.length > 500) return `${rule.id}: reason is a sentence of at most 500 characters`;
  const sel = rule.detection?.selection;
  if (!sel || typeof sel !== 'object' || !Object.keys(sel).length) return `${rule.id}: detection.selection names at least one field`;
  for (const part of [sel, rule.detection?.filter ?? {}]) {
    for (const [k, v] of Object.entries(part)) {
      const [field, modifier = ''] = k.split('|');
      if (!FIELDS.has(field)) return `${rule.id}: ${field} is not a field of an act (${[...FIELDS].join(', ')})`;
      if (!MODIFIERS.has(modifier)) return `${rule.id}: ${modifier} is not a modifier (contains, startswith, endswith, re, gte, lte, ne, exists)`;
      const values = Array.isArray(v) ? v : [v];
      if (!values.length || values.some(x => !['string', 'number', 'boolean'].includes(typeof x))) return `${rule.id}: ${k} takes a string, a number, a boolean or a list of them`;
      if (modifier === 're') for (const x of values) {
        try { new RegExp(String(x), 'i'); } catch (err) { return `${rule.id}: ${k} is not a regular expression (${err instanceof Error ? err.message : String(err)})`; }
        const slow = patternProblem(String(x));
        if (slow) return `${rule.id}: ${k} has a pattern the watch cannot match on every request: ${slow}`;
      }
    }
  }
  const c = rule.correlation;
  if (!c || (c.type !== 'event_count' && c.type !== 'value_count')) return `${rule.id}: correlation.type is event_count or value_count`;
  if (!Array.isArray(c.group_by) || !c.group_by.length || c.group_by.some(g => !FIELDS.has(g))) return `${rule.id}: correlation.group_by names fields of an act`;
  if (!Number.isInteger(c.timespan) || c.timespan < 1 || c.timespan > 31 * 86400) return `${rule.id}: correlation.timespan is 1 to 2678400 seconds`;
  if (!Number.isInteger(c.gte) || c.gte < 1 || c.gte > 1_000_000) return `${rule.id}: correlation.gte is 1 to 1000000`;
  if (c.type === 'value_count' && (!c.field || !FIELDS.has(c.field))) return `${rule.id}: a value_count correlation names the field it counts`;
  if (c.type === 'value_count' && c.gte > MAX_TIMES) return `${rule.id}: ${VALUE_COUNT_LIMIT}`;
  if (rule.mode !== undefined && rule.mode !== 'shadow' && rule.mode !== 'live') return `${rule.id}: mode is shadow or live`;
  if (rule.tags !== undefined && !isTags(rule.tags)) return `${rule.id}: tags is an object of lists of words, such as {"attack": ["T1110"]}; leave it out when the rule has none`;
  if (rule.baseline_factor !== undefined && !(typeof rule.baseline_factor === 'number' && Number.isFinite(rule.baseline_factor) && rule.baseline_factor > 0)) return `${rule.id}: baseline_factor is a number above 0`;
  const own = rule.own_automation as Partial<NonNullable<WatchRule['own_automation']>> | null | undefined;
  if (own !== undefined && !(own && CLASSES.includes(own.class as WatchClass) && SEVERITIES.includes(own.severity as WatchSeverity))) return `${rule.id}: own_automation names a class (${CLASSES.join(', ')}) and a severity (${SEVERITIES.join(', ')})`;
  return null;
}

const VALUE_COUNT_LIMIT = `correlation.gte is 1 to ${MAX_TIMES} for a value_count: the watch keeps at most that many different values of one group, so a higher threshold is never reached`;

/** The tags of a rule: an object whose every field is a list of strings. */
function isTags(v: unknown): v is WatchRule['tags'] {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && Object.values(v).every(x => Array.isArray(x) && x.every(y => typeof y === 'string'));
}

/** Why a rule setting cannot be used, or null. */
export function validateRuleSetting(s: unknown, ruleIds: ReadonlySet<string>): string | null {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return 'a rule setting is an object';
  const r = s as Partial<WatchRuleSetting>;
  if (typeof r.rule !== 'string' || !ruleIds.has(r.rule)) return `${String(r.rule)}: no built-in rule has this id`;
  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') return `${r.rule}: enabled is true or false`;
  if (r.mode !== undefined && r.mode !== 'shadow' && r.mode !== 'live') return `${r.rule}: mode is shadow or live`;
  if (r.gte !== undefined && (!Number.isInteger(r.gte) || r.gte < 1 || r.gte > 1_000_000)) return `${r.rule}: gte is 1 to 1000000`;
  if (r.gte !== undefined && r.gte > MAX_TIMES && BUILTIN_RULES.find(b => b.id === r.rule)?.correlation.type === 'value_count') return `${r.rule}: ${VALUE_COUNT_LIMIT}`;
  if (r.timespan !== undefined && (!Number.isInteger(r.timespan) || r.timespan < 1 || r.timespan > 31 * 86400)) return `${r.rule}: timespan is 1 to 2678400 seconds`;
  if (r.severity !== undefined && !SEVERITIES.includes(r.severity)) return `${r.rule}: severity is one of ${SEVERITIES.join(', ')}`;
  if (r.class !== undefined && !CLASSES.includes(r.class)) return `${r.rule}: class is one of ${CLASSES.join(', ')}`;
  const extra = Object.keys(r).filter(k => !['rule', 'enabled', 'mode', 'gte', 'timespan', 'severity', 'class'].includes(k));
  return extra.length ? `${r.rule}: unknown field ${extra.join(', ')}` : null;
}

// process-local: a constant built from the code; every process builds the same.
export const BUILTIN_IDS: ReadonlySet<string> = new Set(BUILTIN_RULES.map(r => r.id));

/** The rules in force: the built-in ones with the operator's changes, then the operator's own. */
export function effectiveRules(settings: readonly unknown[], custom: readonly unknown[]): { rules: WatchRule[]; problems: string[] } {
  const problems: string[] = [];
  const bySetting = new Map<string, WatchRuleSetting>();
  for (const s of settings) {
    const p = validateRuleSetting(s, BUILTIN_IDS);
    if (p) problems.push(p); else bySetting.set((s as WatchRuleSetting).rule, s as WatchRuleSetting);
  }
  const rules: WatchRule[] = [];
  for (const base of BUILTIN_RULES) {
    const s = bySetting.get(base.id);
    const rule: WatchRule = s ? {
      ...base,
      ...(s.class ? { class: s.class } : {}), ...(s.severity ? { severity: s.severity } : {}),
      ...(s.mode ? { mode: s.mode } : {}), ...(s.enabled !== undefined ? { enabled: s.enabled } : {}),
      correlation: { ...base.correlation, ...(s.gte ? { gte: s.gte } : {}), ...(s.timespan ? { timespan: s.timespan } : {}) },
    } : base;
    if (rule.enabled !== false) rules.push(rule);
  }
  for (const c of custom) {
    const p = validateRule(c);
    if (p) { problems.push(p); continue; }
    // Every reader of a finding reads its tags, so a rule without any gets an empty object here.
    const rule: WatchRule = { ...(c as WatchRule), tags: (c as Partial<WatchRule>).tags ?? {} };
    if (BUILTIN_IDS.has(rule.id)) { problems.push(`${rule.id}: a built-in rule has this id; change it with usage_watch.rule_settings`); continue; }
    if (rule.enabled !== false) rules.push(rule);
  }
  return { rules, problems };
}

/** A window's length in words: "10 minutes", "1 hour". */
export function describeWindow(seconds: number): string {
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  if (seconds % 86400 === 0) return unit(seconds / 86400, 'day');
  if (seconds % 3600 === 0) return unit(seconds / 3600, 'hour');
  if (seconds % 60 === 0) return unit(seconds / 60, 'minute');
  return unit(seconds, 'second');
}

export function evidenceOf(e: WatchEvent): EvidenceLine {
  return {
    at: new Date(e.at).toISOString(), stream: e.stream, act: e.act.slice(0, 200), target: e.target.slice(0, 200),
    status: e.status, code: e.code.slice(0, 80), outcome: e.outcome, actor: e.actor, source: e.source, ref: e.ref,
  };
}

/** What a counter answers when a group reaches its threshold. */
export interface Trigger {
  rule: WatchRule;
  group: Record<string, string>;
  groupKey: string;
  count: number;
  threshold: number;
  evidence: EvidenceLine[];
  actors: string[];
  sources: string[];
  /** The act that crossed the threshold. */
  last: WatchEvent;
  /** Every act in the window came from a person's own agent, app or ecosystem app. */
  ownAutomation: boolean;
  /** Every act in the window matched a known harmless source; the label of the last one. */
  known: string;
}

interface GroupState {
  /** The start of each slot of time an act fell in, and how many fell in it: at most MAX_TIMES slots a window. */
  times: number[];
  counts: number[];
  total: number;
  /** When the group last had an act: its window has passed when this is older than the window is long. */
  lastAt: number;
  values: Map<string, number>;
  evidence: EvidenceLine[];
  actors: Set<string>;
  sources: Set<string>;
  own: boolean;
  known: string;
  peak: number;
}

/** The counting of one rule: its groups, their windows, and its usual level. */
export class RuleCounter {
  private groups = new Map<string, GroupState>();
  private windowStart = 0;
  private windowPeak = 0;
  private peaks: number[] = [];

  constructor(public rule: WatchRule) {}

  private threshold(): number {
    const { gte, type } = this.rule.correlation;
    const factor = this.rule.baseline_factor;
    if (!factor || this.peaks.length < 6) return gte;
    const sorted = [...this.peaks].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const usual = Math.max(gte, Math.ceil(factor * median));
    // A count of different values stops at MAX_TIMES, so a learned level above it would switch the rule off.
    return type === 'value_count' ? Math.min(usual, MAX_TIMES) : usual;
  }

  /** Remove the groups whose window has passed. The map holds them in the order of their last act. */
  sweep(now: number): void {
    const since = now - this.rule.correlation.timespan * 1000;
    for (const [key, g] of this.groups) { if (g.lastAt >= since) break; this.groups.delete(key); }
  }

  /** Remove the group that has been quiet the longest. */
  dropOldest(): void { this.groups.delete(this.groups.keys().next().value as string); }

  /**
   * Take an erased person out: a group that counts them goes, so the next holder of the name starts from
   * nothing, and `line` rewrites the evidence of every other group. A group with an act after `until` that counts
   * them belongs to the next holder already and stays.
   */
  forget(theirs: (value: string) => boolean, line: (e: EvidenceLine) => EvidenceLine, until: number): void {
    for (const [key, g] of this.groups) {
      if (g.lastAt <= until && key.split('\u0000').some(theirs)) { this.groups.delete(key); continue; }
      g.evidence = g.evidence.map(e => (Date.parse(e.at) <= until ? line(e) : e));
      g.actors = new Set([...g.actors].filter(a => !theirs(a)));
    }
  }

  private rollWindow(now: number): void {
    const span = this.rule.correlation.timespan * 1000;
    if (!this.windowStart) { this.windowStart = now; return; }
    while (now - this.windowStart >= span) {
      this.peaks.push(this.windowPeak);
      if (this.peaks.length > BASELINE_WINDOWS) this.peaks.shift();
      this.windowPeak = 0;
      this.windowStart += span;
      // A gap of many windows counts as many quiet windows, at most the remembered number.
      if (now - this.windowStart > span * BASELINE_WINDOWS) this.windowStart = now - span;
    }
  }

  /** Count one matching act. Answers a trigger when its group is at or over the threshold now. */
  add(e: WatchEvent): Trigger | null {
    const c = this.rule.correlation;
    const values = c.group_by.map(g => groupValueOf(e, g));
    // An act without the value a rule groups by cannot be counted with anything: an unidentified
    // caller has no actor, a call outside a request has no network.
    if (values.some(v => !v)) return null;
    const groupKey = values.join('\u0000');
    let g = this.groups.get(groupKey);
    if (g) this.groups.delete(groupKey);
    else g = { times: [], counts: [], total: 0, lastAt: 0, values: new Map(), evidence: [], actors: new Set(), sources: new Set(), own: true, known: '', peak: 0 };
    g.lastAt = Math.max(g.lastAt, e.at);
    this.groups.set(groupKey, g);
    this.sweep(e.at);
    if (this.groups.size > MAX_GROUPS) this.dropOldest();

    this.rollWindow(e.at);
    const since = e.at - c.timespan * 1000;
    let count: number;
    if (c.type === 'value_count') {
      const v = groupValueOf(e, c.field ?? '');
      if (!v) return null;
      g.values.delete(v);
      g.values.set(v, e.at);
      for (const [k, at] of g.values) { if (at >= since) break; g.values.delete(k); }
      while (g.values.size > MAX_TIMES) g.values.delete(g.values.keys().next().value as string);
      count = g.values.size;
    } else {
      // One slot is the window divided by MAX_TIMES: a window of ten minutes counts in slots of 0.12 s.
      const slot = Math.max(1, Math.ceil((c.timespan * 1000) / MAX_TIMES));
      const at = e.at - (e.at % slot);
      if (g.times.length && g.times[g.times.length - 1] >= at) g.counts[g.counts.length - 1]++;
      else { g.times.push(at); g.counts.push(1); }
      g.total++;
      let drop = 0;
      while (drop < g.times.length - 1 && g.times[drop] + slot <= since) { g.total -= g.counts[drop]; drop++; }
      if (drop) { g.times.splice(0, drop); g.counts.splice(0, drop); }
      count = g.total;
    }
    // A fresh window forgets who and what came before it.
    if (count === 1) { g.evidence = []; g.actors.clear(); g.sources.clear(); g.own = true; g.known = ''; }
    g.evidence.push(evidenceOf(e));
    if (g.evidence.length > EVIDENCE_PER_GROUP) g.evidence.shift();
    if (e.actor && g.actors.size < MAX_RELATED) g.actors.add(e.actor);
    if (e.source && g.sources.size < MAX_RELATED) g.sources.add(e.source);
    g.own = g.own && ['agent', 'app', 'eco'].includes(e.actor_kind) && !!e.owner;
    g.known = e.known && (count === 1 || g.known) ? e.known : '';
    this.windowPeak = Math.max(this.windowPeak, count);

    const threshold = this.threshold();
    if (count < threshold) return null;
    return {
      rule: this.rule, groupKey, count, threshold, last: e,
      group: Object.fromEntries(c.group_by.map((f, i) => [f, values[i]])),
      evidence: [...g.evidence], actors: [...g.actors], sources: [...g.sources], ownAutomation: g.own, known: g.known,
    };
  }

  /** How many groups are held now (a test, and the status line). */
  size(): number { return this.groups.size; }
}

/** The class and severity a trigger gets, after own automation and a known source. */
export function judged(t: Trigger): { class: WatchClass; severity: WatchSeverity } {
  let cls = t.rule.class;
  let severity = t.rule.severity;
  if (t.ownAutomation && t.rule.own_automation) { cls = t.rule.own_automation.class; severity = t.rule.own_automation.severity; }
  // The caller writes the user agent that makes it known, so an attack keeps its severity (security review, item 49.2).
  const attack = cls === 'attack' || cls === 'malicious';
  if (t.known && !attack && SEVERITY_RANK[severity] > SEVERITY_RANK.low) severity = 'low';
  return { class: cls, severity };
}
