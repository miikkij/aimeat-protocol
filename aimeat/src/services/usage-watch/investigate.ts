/**
 * @file src/services/usage-watch/investigate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an operator does with the usage watch, the same on the Security page, over REST
 *   and over MCP (D6): see where it stands and what it found, most severe first (D1); open one
 *   finding with the acts it rests on (C2); follow one caller or one network through time, across the
 *   usage stream, the refusal log and the findings (D2, D3); correct a finding's class (C5); confirm a
 *   finding as an incident in the node's one incident list (D4) or dismiss it; and apply the demo
 *   profile (A4).
 *
 *   EVERY LOOK IS LOGGED (G8). A read of findings or of a timeline is a row in the operator's own
 *   usage stream, which the Statistics page and the security export carry: who looked, at whom, and
 *   how many rows came back.
 * @structure WatchActor · watchOverview · readFindings · readFinding · readTimeline · correctFinding ·
 *   confirmFinding · dismissFinding · demoProfileChanges
 * @version-history
 *   v1.3.0 — 2026-12-23 — Security review portion 49: a finding confirmed twice at the same time opens one
 *     incident; an operator's look is not in the person's own usage report while a notice to them is held
 *     back (F-b9b4088500).
 *   v1.2.0 — 2026-12-19 — The overview's `export` says what waits in the targets' queues, which targets
 *     fail and how many targets the operator listed; `sends_findings` counts the listed targets too.
 *   v1.1.0 — 2026-12-17 — A correction, confirmation or dismissal goes out through the security
 *     export as a `finding` event (export.ts).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import type { AimeatConfig } from '../../config-types.js';
import { DEFAULT_KNOWN_SOURCES } from '../../config/usage-watch.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { truncateIp } from '../../utils/ip-precision.js';
import { readRecentAuthFailures } from '../security/auth-audit.js';
import { recordSecurityIncident } from '../security-incident.js';
import { emitChange } from '../event-bus.js';
import { readUsageCalls } from '../usage/calls-read.js';
import { recordUsageCall } from '../usage/usage-buffer.js';
import { getFinding, listFindings, readCorrections, recordCorrection, storeStatus, updateFinding, type FindingFilter } from './findings-store.js';
import { currentRules, watchStatus } from './watch.js';
import { exportFinding } from './internal/export.js';
import { siemSendsKind, siemStatus } from '../siem/siem-export.js';
import { actorKindOf, principalId } from './internal/events.js';
import { noticeHeldBack } from '../usage-watch-record/steps-store.js';
import { CLASSES, type EvidenceLine, type WatchClass, type WatchFinding } from '../usage-watch-record/types.js';

/** Who is looking or deciding: the operator in person, or their agent holding operator:admin. */
export interface WatchActor { principal: string }

/** How long one confirmation may hold a finding; opening the incident takes a moment. */
const CLAIM_MS = 60_000;

/**
 * Write an operator's look at the watch to the operator's own usage stream (G8). The person looked at
 * reads the row in their own usage report too, except while the operator holds a notice to them back:
 * then the row names them only in the operator's own half (`meta.inspected`; F-b9b4088500).
 */
export function logLook(by: WatchActor, coordinate: string, meta: Record<string, unknown>): void {
  const inspected = typeof meta.inspected === 'string' ? meta.inspected : '';
  recordUsageCall({
    ownerGhii: ownerGhiiOf(by.principal), actorGaii: by.principal, actorKind: 'operator', surface: 'operator',
    coordinate, counterpartyGhii: inspected && !noticeHeldBack(inspected) ? inspected : '', outcome: 'ok', meta,
  });
}

/** Where the watch stands: its mode, parts, rules, counts and the open findings by severity. */
export async function watchOverview(config: AimeatConfig, storage: Storage, by: WatchActor) {
  const status = watchStatus();
  const { rules, problems } = currentRules(config);
  const { items, total, dropped } = await listFindings(storage, config.nodeId, config.usageWatchRetentionDays, { status: 'open', limit: 1000 });
  const bySeverity: Record<string, number> = {};
  for (const f of items) bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
  logLook(by, 'usage_watch.overview', { returned: items.length });
  return {
    status: { ...status, store: storeStatus() },
    settings: {
      mode: config.usageWatchMode, parts: config.usageWatchParts || 'track,assess,act,export',
      retention_days: config.usageWatchRetentionDays, ip_precision: { v4: config.ipPrecisionV4, v6: config.ipPrecisionV6 },
      known_sources: config.usageWatchKnownSources.length,
    },
    // Where findings go and how many went: the security export's own status, no secret in it.
    // `queued` and `failing` cover every target, the operator's listed ones included (GET /v1/admin/event-targets
    // has each target's own counts); a target that fails keeps its events and tries again.
    export: (({ syslog, otlp_url, webhook_url, webhook_signed, format, sent, queued, failing, listed_targets }) => ({
      syslog, otlp_url, webhook_url, webhook_signed, format, sends_findings: siemSendsKind('finding'), sent, queued, failing, listed_targets,
    }))(siemStatus()),
    rules: rules.map(r => ({
      id: r.id, title: r.title, kind: r.kind, class: r.class, severity: r.severity, mode: r.mode ?? null,
      threshold: r.correlation.gte, window_s: r.correlation.timespan, tags: r.tags,
    })),
    rule_problems: problems,
    open: { total, by_severity: bySeverity, dropped },
    corrections: await readCorrections(storage, config.nodeId),
  };
}

export async function readFindings(config: AimeatConfig, storage: Storage, by: WatchActor, q: FindingFilter) {
  const out = await listFindings(storage, config.nodeId, config.usageWatchRetentionDays, q);
  logLook(by, 'usage_watch.findings', { returned: out.items.length, ...(q.actor ? { inspected: q.actor } : {}), ...(q.source ? { source: q.source } : {}) });
  return out;
}

export async function readFinding(config: AimeatConfig, storage: Storage, by: WatchActor, id: string): Promise<WatchFinding | null> {
  const f = await getFinding(storage, config.nodeId, id);
  logLook(by, 'usage_watch.finding', { finding: id, returned: f ? 1 : 0, ...(f?.actor ? { inspected: f.actor } : {}) });
  return f;
}

export interface TimelineQuery { actor?: string; source?: string; target?: string; act?: string; from?: string; to?: string; limit?: number }

export interface TimelineLine extends EvidenceLine { kind: 'call' | 'refusal' }

/**
 * One caller's or one network's acts through time (D2), or a search by target, act and time (D3):
 * the calls of the usage stream (a caller only: the stream keeps no address), the lines of the
 * refusal log, and the findings that name them, newest first, with the other callers and networks
 * the findings linked to them.
 */
export async function readTimeline(config: AimeatConfig, storage: Storage, by: WatchActor, q: TimelineQuery) {
  const limit = Math.max(1, Math.min(q.limit ?? 300, 1000));
  const fromMs = q.from ? Date.parse(q.from) : 0;
  const toMs = q.to ? Date.parse(q.to) : Number.POSITIVE_INFINITY;
  const precision = { v4: config.ipPrecisionV4, v6: config.ipPrecisionV6 };
  // A network asked for as a whole address is the network that address is in, at the node's precision.
  const source = q.source ? (q.source.includes('/') ? q.source : truncateIp(q.source, precision)) : '';
  const inWindow = (at: string) => { const t = Date.parse(at); return t >= fromMs && t <= toMs; };
  const textMatch = (value: string, want?: string) => !want || value.toLowerCase().includes(want.toLowerCase());

  const lines: TimelineLine[] = [];
  if (q.actor) {
    const calls = await readUsageCalls(storage, { actorGaii: q.actor, from: q.from, to: q.to, limit });
    for (const c of calls) {
      const target = typeof c.meta?.target === 'string' ? c.meta.target : '';
      if (!textMatch(target, q.target) || !textMatch(c.coordinate, q.act)) continue;
      lines.push({ kind: 'call', at: c.ts, stream: 'usage', act: c.coordinate, target, status: 0, code: c.reason ?? '', outcome: c.outcome, actor: c.actorGaii || c.ownerGhii, source: '', ref: c.id });
    }
  }
  const refusals = readRecentAuthFailures(1000);
  for (const r of refusals.items) {
    const actor = principalId(r.principal?.sub ?? '', actorKindOf(r.principal?.roles, r.principal?.sub ?? ''), config.nodeId);
    const lineSource = r.ip.includes('/') ? r.ip : truncateIp(r.ip, precision);
    if (q.actor && actor !== q.actor) continue;
    if (source && lineSource !== source) continue;
    if (!q.actor && !source && !q.target && !q.act) continue;
    if (!inWindow(r.ts) || !textMatch(r.path, q.target) || !textMatch(`${r.method} ${r.path}`, q.act)) continue;
    lines.push({ kind: 'refusal', at: r.ts, stream: 'refusal', act: `${r.method} ${r.path}`, target: r.path, status: r.status, code: r.code, outcome: 'refused', actor, source: lineSource, ref: r.ts });
  }
  lines.sort((a, b) => b.at.localeCompare(a.at));

  const { items: findings } = await listFindings(storage, config.nodeId, config.usageWatchRetentionDays, {
    ...(q.actor ? { actor: q.actor } : {}), ...(source ? { source } : {}), limit: 200,
  });
  const related = { actors: new Set<string>(), sources: new Set<string>() };
  for (const f of findings) {
    for (const a of f.related.actors) if (a !== q.actor) related.actors.add(a);
    for (const s of f.related.sources) if (s !== source) related.sources.add(s);
  }
  logLook(by, 'usage_watch.timeline', {
    returned: lines.length, ...(q.actor ? { inspected: q.actor } : {}), ...(source ? { source } : {}),
    ...(q.target ? { target: q.target } : {}), ...(q.act ? { act: q.act } : {}),
  });
  return {
    query: { ...q, source: source || undefined },
    lines: lines.slice(0, limit), total: lines.length,
    findings: (q.actor || source) ? findings : [],
    related: { actors: [...related.actors].slice(0, 50), sources: [...related.sources].slice(0, 50) },
    refusal_log: { enabled: refusals.enabled, read: refusals.items.length },
  };
}

type Decision = { ok: true; finding: WatchFinding } | { ok: false; code: 'NOT_FOUND' | 'INVALID_INPUT' | 'CONFLICT'; message: string };

/** Set a finding's class as the operator judged it; counted per rule for improving the rule (C5). */
export async function correctFinding(config: AimeatConfig, storage: Storage, by: WatchActor, id: string, cls: unknown, note?: string): Promise<Decision> {
  if (!CLASSES.includes(cls as WatchClass)) return { ok: false, code: 'INVALID_INPUT', message: `class is one of ${CLASSES.join(', ')}` };
  const at = new Date().toISOString();
  const f = await updateFinding(storage, config.nodeId, config.usageWatchRetentionDays, id, cur => ({
    ...cur, class: cls as WatchClass, corrected: { class: cls as WatchClass, by: by.principal, at, ...(note ? { note: note.slice(0, 500) } : {}) },
  }));
  if (!f) return { ok: false, code: 'NOT_FOUND', message: 'No finding has this id; findings older than the retention are gone.' };
  await recordCorrection(storage, config.nodeId, f.rule, cls as WatchClass);
  logLook(by, 'usage_watch.correct', { finding: id, class: String(cls) });
  exportFinding(config, f, 'corrected');
  return { ok: true, finding: f };
}

/**
 * Confirm a finding: it becomes an incident of the type usage_watch in the node's one incident list,
 * carrying the finding and its evidence, so the case outlives the finding's retention (D4, G5).
 */
export async function confirmFinding(config: AimeatConfig, storage: Storage, by: WatchActor, id: string, note?: string): Promise<Decision & { incident?: string }> {
  const current = await getFinding(storage, config.nodeId, id);
  if (!current) return { ok: false, code: 'NOT_FOUND', message: 'No finding has this id; findings older than the retention are gone.' };
  if (current.incident) return { ok: false, code: 'CONFLICT', message: `This finding is already incident ${current.incident}.` };
  // Claimed on the finding's version before the incident opens, so two operators who confirm at the
  // same time open one incident. A claim a stopped process left behind ends by itself.
  const claim = new Date().toISOString();
  const change = (to: (cur: WatchFinding) => WatchFinding) => updateFinding(storage, config.nodeId, config.usageWatchRetentionDays, id, to);
  // Whether this call holds the claim is what its last write did: two claims can have the same time.
  let mine = false;
  const claimed = await change(cur => {
    mine = !cur.incident && !(cur.confirming && Date.parse(cur.confirming) > Date.now() - CLAIM_MS);
    return mine ? { ...cur, confirming: claim } : cur;
  });
  if (claimed && !mine) {
    return { ok: false, code: 'CONFLICT', message: claimed.incident ? `This finding is already incident ${claimed.incident}.` : 'This finding is being confirmed now. Read it again in a moment.' };
  }
  let inc: { id: string };
  try {
    const opened = await recordSecurityIncident(storage, config, {
      type: 'usage_watch', code: current.rule, actorGhii: current.actor || current.source || 'unknown',
      detail: `${current.title}: ${current.reason}${note ? ` Operator's note: ${note.slice(0, 500)}` : ''}`,
      source: 'usage_watch', params: { title: current.title, rule: current.rule, class: current.class, severity: current.severity, finding: current.id },
      report: { finding: current as unknown as Record<string, unknown>, confirmed_by: by.principal, confirmed_at: claim },
    });
    if (!opened.recorded) throw new Error('The incident could not be recorded, so the finding is not confirmed. Try again.');
    inc = opened;
  } catch (err) {
    await change(cur => (cur.confirming === claim ? { ...cur, confirming: undefined } : cur));
    throw err;
  }
  const f = await change(cur => ({ ...cur, status: 'confirmed', incident: inc.id, confirming: undefined }));
  // The Security page's incident list reads again on this domain, as it does when a stop opens one.
  emitChange('security');
  logLook(by, 'usage_watch.confirm', { finding: id, incident: inc.id });
  if (f) exportFinding(config, f, 'confirmed');
  return f ? { ok: true, finding: f, incident: inc.id } : { ok: false, code: 'NOT_FOUND', message: 'The finding went while it was confirmed.' };
}

export async function dismissFinding(config: AimeatConfig, storage: Storage, by: WatchActor, id: string, note?: string): Promise<Decision> {
  const at = new Date().toISOString();
  const f = await updateFinding(storage, config.nodeId, config.usageWatchRetentionDays, id, cur => ({
    ...cur, status: 'dismissed', ...(note ? { corrected: cur.corrected ?? { class: cur.class, by: by.principal, at, note: note.slice(0, 500) } } : {}),
  }));
  if (!f) return { ok: false, code: 'NOT_FOUND', message: 'No finding has this id; findings older than the retention are gone.' };
  logLook(by, 'usage_watch.dismiss', { finding: id });
  exportFinding(config, f, 'dismissed');
  return { ok: true, finding: f };
}

/**
 * The demo node's settings (A4; decisions of 2026-12-17): shadow mode, every part, fourteen days,
 * the known harmless sources, and addresses cut to /24 and /48. Applied through the settings change
 * every other setting goes through, so it is logged with each old and new value (A5).
 */
export function demoProfileChanges(): Array<{ path: string; value: unknown }> {
  return [
    { path: 'usage_watch.mode', value: 'shadow' },
    { path: 'usage_watch.parts', value: '' },
    { path: 'usage_watch.retention_days', value: 14 },
    { path: 'usage_watch.known_sources', value: [...DEFAULT_KNOWN_SOURCES] },
    { path: 'security.ip_precision_v4', value: 24 },
    { path: 'security.ip_precision_v6', value: 48 },
    // Decision 2 of 2026-12-17: once live, the demo node itself only marks, slows, and blocks for a
    // day a network with no account behind its acts; every other step waits for a person.
    { path: 'usage_watch.auto_steps', value: 'mark,slow,block_source' },
    // Decision 4 of 2026-12-17: the demo node sends nothing of the watch to an outside AI.
    { path: 'usage_watch.model_assist', value: false },
  ];
}
