/**
 * @file src/services/usage-watch/watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch: it reads what the node already records about every act (the usage
 *   stream, the refusal log, the answers no other record keeps, the signals a few services send),
 *   judges each against the rules in force, and records what it finds. A node operator switches it
 *   on as a setting (usage_watch.mode); everything it decides from is a setting too.
 *
 *   OFF MEANS OFF (I4). With the mode off, or the part `track` off, an act is dropped before anything
 *   is computed or kept, and no record is written. The listeners stay attached because the setting is
 *   read on every act, so a change takes effect without a restart (A1).
 *
 *   SHADOW FIRST (A6). In shadow mode, and for every rule set to shadow, a finding is recorded and
 *   nothing is done about it. This slice takes no action in any mode: a finding records `mode` so the
 *   operator can see which would have acted.
 *
 *   NEVER IN THE WAY (I1, I2). Ingesting is synchronous counting in memory; storing is queued and
 *   written in the background (findings-store.ts); every failure is caught, counted and shown on the
 *   status, never thrown into the request that caused the act.
 * @structure configureUsageWatch · ingestWatchEvent · watchStatus · currentRules · resetUsageWatchForTest ·
 *   watchContext · forgetPersonInCounters
 * @version-history
 *   v1.3.2 — 2026-12-30 — The usage row of a loaded skill is no second act (services/skill/load-usage.ts).
 *   v1.3.1 — 2026-12-25 — configureUsageWatch receives setAgentStopped and hands it to the steps (import cycle).
 *   v1.3.0 — 2026-12-23 — Security review portion 49: groups and held findings whose time has passed go
 *     every minute, and all rules share one ceiling of groups (F-c56ec27ba3); an erased person leaves
 *     the counts and the held findings (F-7f5bf55523).
 *   v1.2.0 — 2026-12-17 — A new finding gets the steps the step policy names (steps.ts): taken or
 *     proposed in live mode, listed in shadow mode; the steps' sync and enforcement start with the watch.
 *   v1.1.0 — 2026-12-17 — A new finding goes out through the security export (export.ts), and a
 *     transport that stops delivering comes back as the signal export_failed (H2).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config-types.js';
import { usageWatchPartsOn } from '../../config/usage-watch.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { requestContext } from '../../utils/request-context.js';
import { onUsageRecorded } from '../usage/usage-buffer.js';
import { onAuthFailureRecorded } from '../security/auth-audit.js';
import { fromRefusal, fromResponse, fromSignal, fromUsageCall, type SignalInput, type WatchContext } from './internal/events.js';
import { queueFinding, startFindingsFlush, stopFindingsFlush } from './findings-store.js';
import { exportFinding, watchExportFailures } from './internal/export.js';
import { configureSteps, stepsForFinding, type SetAgentStopped } from './steps.js';
import { configureEnforce } from '../usage-watch-record/steps-enforce.js';
import { assessFinding } from './internal/model-assist.js';
import { raiseOperatorAlert } from '../notifications/operator-alerts.js';

/** Whether the config handed in is the node's whole config (it carries the step policy). */
function isFullConfig(c: WatchConfig): c is AimeatConfig {
  return 'usageWatchStepPolicy' in c && 'rateLimits' in c;
}
import { describeWindow, effectiveRules, judged, matches as matchesRule, RuleCounter, type Trigger } from './rules-engine.js';
import type { WatchRenamer } from './person-names.js';
import type { WatchEvent, WatchFinding, WatchRule } from '../usage-watch-record/types.js';

type WatchConfig = Pick<AimeatConfig, 'nodeId' | 'usageWatchMode' | 'usageWatchParts' | 'usageWatchRetentionDays' |
  'usageWatchKnownSources' | 'usageWatchRuleSettings' | 'usageWatchCustomRules' | 'ipPrecisionV4' | 'ipPrecisionV6'>;

// process-local: every process binds the same config at boot and judges the acts it sees.
let bound: WatchConfig | null = null;
// The whole config, for the step policy; null when a test binds only the watch's own settings.
// process-local: every process binds the same config at boot.
let full: AimeatConfig | null = null;
// process-local: every process binds the same storage at boot.
let storageRef: Storage | null = null;
// process-local: the counters of the rules in force, rebuilt when the rule settings change.
let counters: RuleCounter[] = [];
// process-local: what this process built its counters from.
let builtFrom: { settings: unknown; custom: unknown } | null = null;
// process-local: the rule settings this process could not use, for its status.
let problems: string[] = [];
// process-local: the finding each rule's group holds now, until its window passes quietly.
const active = new Map<string, { finding: WatchFinding; until: number }>();
/** The groups all rules of this process keep together (one rule keeps at most a quarter of them). */
export const MAX_GROUPS_TOTAL = 20_000;
/** How often the groups and findings whose time has passed are dropped. */
const SWEEP_MS = 60_000;
// process-local: when this process last dropped them.
let sweptAt = 0;
const stats = { events: 0, matched: 0, findings: 0, updated: 0, errors: 0, last_event_at: '', last_error: '' };
// process-local: this process's listeners on its own streams.
let offUsage: (() => void) | null = null;
// process-local: this process's listener on its own refusal log.
let offRefusal: (() => void) | null = null;
// process-local: this process's listener on its own export's failures.
let offExport: (() => void) | null = null;

/** The context events are made in: the node, the address precision and the known sources, read now. */
export function watchContext(config: WatchConfig): WatchContext {
  return {
    nodeId: config.nodeId,
    precision: { v4: config.ipPrecisionV4, v6: config.ipPrecisionV6 },
    knownSources: config.usageWatchKnownSources ?? [],
  };
}

function rebuildIfChanged(config: WatchConfig): void {
  const settings = config.usageWatchRuleSettings;
  const custom = config.usageWatchCustomRules;
  if (builtFrom && builtFrom.settings === settings && builtFrom.custom === custom) return;
  const eff = effectiveRules(Array.isArray(settings) ? settings : [], Array.isArray(custom) ? custom : []);
  // A rule whose definition did not change keeps its windows, so changing one threshold does not
  // forget what the other rules were counting.
  const old = new Map(counters.map(c => [c.rule.id, c]));
  counters = eff.rules.map(r => {
    const keep = old.get(r.id);
    return keep && JSON.stringify(keep.rule) === JSON.stringify(r) ? keep : new RuleCounter(r);
  });
  problems = eff.problems;
  if (problems.length) logger.warn('usage-watch: some rule settings could not be used and are left out', { problems });
  builtFrom = { settings, custom };
}

/** The rules in force now and the settings that could not be used. */
export function currentRules(config: WatchConfig): { rules: WatchRule[]; problems: string[] } {
  rebuildIfChanged(config);
  return { rules: counters.map(c => c.rule), problems: [...problems] };
}

function newId(at: number): string {
  const d = new Date(at).toISOString().slice(0, 10).replace(/-/g, '');
  return `uwf-${d}-${randomBytes(5).toString('hex')}`;
}

function relatedBasis(t: Trigger): string {
  const by = Object.keys(t.group);
  if (by.includes('source')) return 'the same network';
  if (by.includes('actor') || by.includes('who')) return 'the same caller';
  if (by.includes('owner')) return 'the same person';
  if (by.includes('target')) return 'the same target';
  return by.join(', ');
}

function reasonOf(rule: WatchRule, count: number, threshold: number): string {
  return rule.reason
    .replace(/\{count\}/g, String(count))
    .replace(/\{window\}/g, describeWindow(rule.correlation.timespan))
    .replace(/\{threshold\}/g, String(threshold));
}

function onTrigger(config: WatchConfig, t: Trigger): void {
  const key = `${t.rule.id}\u0001${t.groupKey}`;
  const now = t.last.at;
  const held = active.get(key);
  const { class: cls, severity } = judged(t);
  const mode = t.rule.mode ?? (config.usageWatchMode === 'live' ? 'live' : 'shadow');
  const last = new Date(now).toISOString();
  if (held && held.until > now) {
    // The same group crossed the threshold again inside its window: the one finding grows.
    const f = held.finding;
    const evidence = [...f.evidence, ...t.evidence.filter(e => !f.evidence.some(x => x.ref === e.ref && x.at === e.at))].slice(-20);
    const next: WatchFinding = {
      ...f, count: Math.max(f.count + 1, t.count), last_at: last, evidence,
      params: { ...f.params, count: Math.max(f.params.count, t.count) },
      reason: reasonOf(t.rule, Math.max(f.params.count, t.count), t.threshold),
      related: {
        actors: [...new Set([...f.related.actors, ...t.actors])].slice(0, 10),
        sources: [...new Set([...f.related.sources, ...t.sources])].slice(0, 10), basis: f.related.basis,
      },
    };
    held.finding = next;
    held.until = now + t.rule.correlation.timespan * 1000;
    stats.updated++;
    queueFinding(next);
    return;
  }
  const finding: WatchFinding = {
    id: newId(now), rule: t.rule.id, kind: t.rule.kind, title: t.rule.title,
    class: cls, severity, rule_class: t.rule.class, rule_severity: t.rule.severity, mode,
    group: t.group, actor: t.last.actor || t.actors[0] || '', actor_kind: t.last.actor_kind, owner: t.last.owner,
    source: t.last.source || t.sources[0] || '',
    reason: reasonOf(t.rule, t.count, t.threshold),
    params: { count: t.count, window_s: t.rule.correlation.timespan, threshold: t.threshold },
    count: t.count, first_at: t.evidence[0]?.at ?? last, last_at: last, evidence: t.evidence,
    related: { actors: t.actors, sources: t.sources, basis: relatedBasis(t) },
    tags: t.rule.tags, ...(t.known ? { known: t.known } : {}), ...(t.ownAutomation && t.rule.own_automation ? { own_automation: true as const } : {}),
    status: 'open',
  };
  // The steps the policy names: taken or proposed in live mode, only listed in shadow mode (slice 5).
  if (full) {
    const steps = stepsForFinding(full, finding);
    if (steps) finding.steps = steps;
  }
  active.set(key, { finding, until: now + t.rule.correlation.timespan * 1000 });
  if (active.size > 20_000) active.delete(active.keys().next().value as string);
  stats.findings++;
  queueFinding(finding);
  // A finding that grows inside its window is not sent again: the SOC has its id from the first.
  exportFinding(config, finding, 'new');
  // The operators' alert, in live mode only: shadow mode records and does nothing else.
  if (full && storageRef && finding.mode === 'live' && (finding.class === 'attack' || finding.class === 'malicious') && (finding.severity === 'high' || finding.severity === 'critical')) {
    void raiseOperatorAlert({ storage: storageRef, config: full }, 'usage_watch_finding', {
      type: 'security_usage_watch_finding', title: `The usage watch recorded a finding: ${finding.title}`,
      body: `${finding.severity}, ${finding.class}. ${finding.reason}`.slice(0, 400),
      i18n: { key: 'usage_watch_finding', vars: { title: finding.title, severity: finding.severity, class: finding.class, reason: finding.reason.slice(0, 300) } },
    });
  }
  // A model's second view, when the operator switched it on (model-assist.ts); never awaited.
  if (full && storageRef && full.usageWatchModelAssist) void assessFinding(full, storageRef, finding);
}

/** Drop what has passed: a group of a rule no act reached lately, and a finding whose window is over. */
function sweepCounters(now: number): void {
  sweptAt = now;
  for (const c of counters) c.sweep(now);
  for (const [key, a] of active) if (a.until <= now) active.delete(key);
}

/** All rules together keep at most MAX_GROUPS_TOTAL groups; the rule with the most gives up its quietest. */
function holdCeiling(): void {
  if (counters.reduce((n, c) => n + c.size(), 0) <= MAX_GROUPS_TOTAL) return;
  counters.reduce((most, c) => (c.size() > most.size() ? c : most)).dropOldest();
}

/**
 * Take an erased person out of what this process counts and holds, up to `line` (usage-watch/erasure.ts):
 * the next holder of the name starts from nothing, and an open finding about them does not grow back.
 */
export function forgetPersonInCounters(rename: WatchRenamer, line: string): void {
  for (const c of counters) c.forget(rename.theirs, rename.line, Date.parse(line));
  for (const [key, a] of active) {
    if (a.finding.first_at > line) continue;
    if (Object.values(a.finding.group).some(rename.theirs)) { active.delete(key); continue; }
    const next = rename.finding(a.finding);
    if (JSON.stringify(next) !== JSON.stringify(a.finding)) a.finding = { ...next, forgotten: true };
  }
}

/**
 * Judge one act. Synchronous and cheap; never throws. Does nothing unless the watch is on and its
 * part `track` runs; counts without judging when `assess` is off.
 */
export function ingestWatchEvent(e: WatchEvent): void {
  const config = bound;
  if (!config) return;
  try {
    const parts = usageWatchPartsOn(config);
    if (!parts.has('track')) return;
    stats.events++;
    stats.last_event_at = new Date(e.at).toISOString();
    if (!parts.has('assess')) return;
    rebuildIfChanged(config);
    if (e.at - sweptAt >= SWEEP_MS) sweepCounters(e.at);
    for (const c of counters) {
      if (!matchesRule(c.rule, e)) continue;
      stats.matched++;
      const t = c.add(e);
      holdCeiling();
      if (t) onTrigger(config, t);
    }
  } catch (err) {
    countError(err);
  }
}

/** A fault of the watch: counted on the status, logged once and then every thousandth time (H2). */
function countError(err: unknown): void {
  stats.errors++;
  stats.last_error = String(err).slice(0, 300);
  if (stats.errors === 1 || stats.errors % 1000 === 0) logger.warn('usage-watch: an act could not be judged', { error: String(err), errors: stats.errors });
}

/** Build an act and judge it; a fault in building it is counted like any other, never thrown. */
function ingest(build: () => WatchEvent): void {
  let e: WatchEvent;
  try { e = build(); } catch (err) { countError(err); return; }
  ingestWatchEvent(e);
}

/** Whether anything at all runs: the listeners ask this before building an event. */
export function watchTracking(): boolean {
  return !!bound && usageWatchPartsOn(bound).has('track');
}

/** The client of the request an act was recorded in, when there is one. */
function currentClient(): { ip: string; ua: string } | undefined {
  return requestContext.getStore()?.client;
}

/**
 * A service tells the watch of an act no other record keeps in a form a rule can count: an account
 * registered, a message sent or bounced, an app published, a mark of text that steers an AI, a
 * payment failed, a shared place exported, a change to the watch itself. Fire and forget; does
 * nothing while the watch is off.
 */
export function watchSignal(s: SignalInput): void {
  const config = bound;
  if (!config || !watchTracking()) return;
  ingest(() => fromSignal(watchContext(config), s, currentClient()));
}

/** An answer the node gave that only the watch keeps (middleware/usage-watch-recorder.ts). */
export function watchResponse(r: Parameters<typeof fromResponse>[1]): void {
  const config = bound;
  if (!config || !watchTracking()) return;
  ingest(() => fromResponse(watchContext(config), r));
}

/**
 * Bind the node's settings and attach to the usage stream and the refusal log. Called once at boot;
 * the settings are read on every act after that. `stopAgent` is setAgentStopped (../agent/stop.ts), which
 * a stop step calls (steps.ts configureSteps).
 */
export function configureUsageWatch(config: WatchConfig, storage: Storage, stopAgent: SetAgentStopped): void {
  bound = config;
  storageRef = storage;
  if (isFullConfig(config)) {
    full = config;
    configureSteps(config, storage, stopAgent);
  }
  configureEnforce(config);
  startFindingsFlush(storage, config.nodeId, () => bound?.usageWatchRetentionDays ?? 14);
  offUsage?.();
  offRefusal?.();
  offExport?.();
  offExport = watchExportFailures(watchSignal);
  offUsage = onUsageRecorded(call => {
    // A loaded skill is a second row of the call that asked for it, which the watch has judged already.
    if (!watchTracking() || call.surface === 'skill') return;
    ingest(() => fromUsageCall(watchContext(config), call, currentClient()));
  });
  offRefusal = onAuthFailureRecorded((fields, ts) => {
    if (!watchTracking()) return;
    ingest(() => fromRefusal(watchContext(config), fields, Date.parse(ts) || Date.now()));
  });
}

/** What the watch is doing now: for the Security page, the MCP tool and a test (H2). */
export function watchStatus(): {
  mode: string; parts: string[]; rules: number; problems: string[]; groups: number; active_findings: number;
} & typeof stats {
  const config = bound;
  if (config) rebuildIfChanged(config);
  return {
    mode: config?.usageWatchMode ?? 'off', parts: config ? [...usageWatchPartsOn(config)] : [],
    rules: counters.length, problems: [...problems], groups: counters.reduce((n, c) => n + c.size(), 0),
    active_findings: active.size, ...stats,
  };
}

/** Test seam: forget every window, finding and counter, and write what is queued. */
export async function resetUsageWatchForTest(): Promise<void> {
  counters = []; builtFrom = null; problems = []; active.clear(); sweptAt = 0;
  Object.assign(stats, { events: 0, matched: 0, findings: 0, updated: 0, errors: 0, last_event_at: '', last_error: '' });
  await stopFindingsFlush();
}
