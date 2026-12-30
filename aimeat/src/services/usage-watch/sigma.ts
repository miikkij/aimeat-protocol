/**
 * @file src/services/usage-watch/sigma.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch's rules as Sigma 2.1 rules and back (F4). A watch rule already has the
 *   shape of a Sigma detection (a selection, a filter, field modifiers after a `|`) and a Sigma
 *   correlation (event_count or value_count, group-by, timespan, a threshold), so the translation is
 *   one to one:
 *   - one rule becomes two YAML documents: the detection rule (logsource product `aimeat`, service
 *     `usage-watch`, its `name` the watch rule's id) and a correlation rule that names it;
 *   - `level` is the severity, the tags are Sigma's `attack.t1110.001` form plus `atlas.*`,
 *     `owasp.llm01`, `appsensor.*`, and the watch's own `aimeat.class.*` and `aimeat.kind.*`;
 *   - a Sigma id is a UUID: the export derives one from the rule id, so the same rule always gets
 *     the same id.
 *   Imported back, the two documents give a rule in the shape of usage_watch.custom_rules, checked by
 *   the same validation as a rule written by hand (rules-engine.ts validateRule).
 * @structure toSigma · rulesToSigma · fromSigma
 * @version-history
 *   2026-12-30 — The text is read by utils/read-yaml.ts, within its limits (security review portion 98, V8-1).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, slice 6).
 */
import { createHash } from 'node:crypto';
import { stringify } from 'yaml';
import { validateRule } from './rules-engine.js';
import { CLASSES, SEVERITIES, type WatchClass, type WatchRule, type WatchSeverity } from '../usage-watch-record/types.js';
import { readYamlStream } from '../../utils/read-yaml.js';
import { trimOf } from '../../utils/trim-end.js';

/** A UUID derived from a name, so one rule always exports with the same Sigma id. */
function uuidOf(name: string): string {
  const h = createHash('sha1').update(`aimeat-usage-watch:${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The Sigma tags of a rule. */
function tagsOf(r: WatchRule): string[] {
  return [
    ...(r.tags.attack ?? []).map(t => `attack.${t.toLowerCase()}`),
    ...(r.tags.atlas ?? []).map(t => `atlas.${t.toLowerCase()}`),
    ...(r.tags.owasp_llm ?? []).map(t => `owasp.${t.toLowerCase()}`),
    ...(r.tags.appsensor ?? []).map(t => `appsensor.${t.toLowerCase()}`),
    `aimeat.class.${r.class}`, `aimeat.kind.${r.kind}`,
  ];
}

/** One watch rule as two Sigma YAML documents: the detection and its correlation. */
export function toSigma(r: WatchRule): string {
  const detection: Record<string, unknown> = { selection: r.detection.selection };
  if (r.detection.filter && Object.keys(r.detection.filter).length) detection.filter = r.detection.filter;
  detection.condition = detection.filter ? 'selection and not filter' : 'selection';
  const base = {
    title: r.title, id: uuidOf(r.id), name: r.id, status: 'stable', description: r.reason,
    logsource: { product: 'aimeat', service: 'usage-watch' }, detection, level: r.severity, tags: tagsOf(r),
  };
  const c = r.correlation;
  const correlation = {
    title: `${r.title} (correlation)`, id: uuidOf(`${r.id}#correlation`), name: `${r.id}-correlation`, status: 'stable',
    correlation: {
      type: c.type, rules: [r.id], 'group-by': c.group_by, timespan: `${c.timespan}s`,
      condition: c.type === 'value_count' ? { field: c.field, gte: c.gte } : { gte: c.gte },
    },
    level: r.severity,
  };
  return `${stringify(base)}---\n${stringify(correlation)}`;
}

/** Many rules, one YAML stream. */
export function rulesToSigma(rules: readonly WatchRule[]): string {
  return rules.map(toSigma).join('---\n');
}

/** Seconds from a Sigma timespan: 600s, 10m, 1h, 1d. */
function seconds(v: unknown): number | null {
  const m = /^(\d+)\s*([smhd])$/.exec(String(v ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2] as 's' | 'm' | 'h' | 'd'];
}

export type SigmaImport = { ok: true; rule: WatchRule } | { ok: false; message: string };

/**
 * One rule from Sigma YAML: a detection document and, optionally, the correlation that names it
 * (without one, a single matching act makes a finding, counted per network). The watch rule's id is the
 * detection's `name`, else its title in lower case; class and kind come from the `aimeat.*` tags, else
 * suspicious and 0.
 */
export function fromSigma(text: string): SigmaImport {
  let docs: Array<Record<string, unknown>>;
  try {
    docs = readYamlStream(text).map(d => d as Record<string, unknown>).filter(d => d && typeof d === 'object');
  } catch (err) {
    return { ok: false, message: `The Sigma text is not YAML: ${String(err).slice(0, 200)}` };
  }
  const base = docs.find(d => d.detection && typeof d.detection === 'object');
  if (!base) return { ok: false, message: 'No Sigma document with `detection` was found.' };
  const det = base.detection as Record<string, unknown>;
  if (!det.selection || typeof det.selection !== 'object') return { ok: false, message: 'detection.selection is required; other selection names are not read.' };
  const cond = String(det.condition ?? 'selection').trim();
  if (!['selection', 'selection and not filter'].includes(cond)) return { ok: false, message: `condition "${cond}" is not one the watch reads: "selection" or "selection and not filter".` };
  const name = trimOf(String(base.name ?? base.title ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-'), '-').slice(0, 80);
  const tags = Array.isArray(base.tags) ? base.tags.map(t => String(t).toLowerCase()) : [];
  const pick = (prefix: string, up = true) => tags.filter(t => t.startsWith(prefix)).map(t => t.slice(prefix.length)).map(t => (up ? t.toUpperCase() : t));
  const cls = pick('aimeat.class.', false)[0];
  const kind = Number(pick('aimeat.kind.', false)[0] ?? 0);
  const level = String(base.level ?? 'medium');
  const corr = docs.find(d => d.correlation && typeof d.correlation === 'object')?.correlation as Record<string, unknown> | undefined;
  const condition = (corr?.condition ?? {}) as Record<string, unknown>;
  const rule: WatchRule = {
    id: name, title: String(base.title ?? name).slice(0, 200), kind: Number.isInteger(kind) ? kind : 0,
    class: CLASSES.includes(cls as WatchClass) ? cls as WatchClass : 'suspicious',
    severity: SEVERITIES.includes(level as WatchSeverity) ? level as WatchSeverity : 'medium',
    reason: String(base.description ?? base.title ?? name).slice(0, 500),
    tags: {
      ...(pick('attack.').length ? { attack: pick('attack.') } : {}),
      ...(pick('atlas.').length ? { atlas: pick('atlas.') } : {}),
      ...(pick('owasp.').length ? { owasp_llm: pick('owasp.') } : {}),
      ...(pick('appsensor.').length ? { appsensor: pick('appsensor.') } : {}),
    },
    detection: {
      selection: det.selection as WatchRule['detection']['selection'],
      ...(cond.includes('filter') && det.filter ? { filter: det.filter as WatchRule['detection']['selection'] } : {}),
    },
    correlation: corr ? {
      type: corr.type === 'value_count' ? 'value_count' : 'event_count',
      group_by: Array.isArray(corr['group-by']) ? (corr['group-by'] as unknown[]).map(String) : ['source'],
      timespan: seconds(corr.timespan) ?? 600,
      gte: Number(condition.gte ?? 1),
      ...(corr.type === 'value_count' ? { field: String(condition.field ?? '') } : {}),
    } : { type: 'event_count', group_by: ['source'], timespan: 60, gte: 1 },
  };
  const problem = validateRule(rule);
  return problem ? { ok: false, message: problem } : { ok: true, rule };
}
