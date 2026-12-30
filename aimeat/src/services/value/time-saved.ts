/**
 * @file src/services/value/time-saved.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The time the value report counts as saved, and where each minute comes from. Two
 *   sources: a goal's baseline (what the person said the work takes without AI, services/goals/), and
 *   a default per kind of result for work that has no goal. The defaults are ONE record in the
 *   person's own namespace, `value.baseline.kinds`: a map of kind to minutes, each with who set the
 *   number (the AI's proposal or the person) and when. The person's AI writes it with
 *   aimeat_memory_write (owner_scope) and the person changes it the same way or by telling their AI;
 *   no route, tool or table of its own. A default counts at once: nobody approves a number first, and
 *   the report always says the date and the source of the defaults so the person can judge them.
 *
 *   A KIND is a key family of results (utils/key-family.ts, the word the value report's `by_family`
 *   rows use and the daily counts carry), or a start of one ending in `*`. The key families split a
 *   two-part key per record (`notes.meeting-0`, `notes.meeting-1` are two families), so a default
 *   names a kind by its start: `notes.meeting-*` or `notes.*` covers them all, and the longest kind
 *   that fits a family counts (defaultFor). Results no default covers are listed grouped the same way
 *   (suggestedKind), so the person's AI proposes one number for the group and not one per record. An
 *   entry may carry `label`, what the person calls the kind ("Meeting notes"); the pages show it.
 *
 *   THE REPORTS' OWN SETTINGS (this defaults record, a report subscription) are not results: they
 *   count no time, are not listed as lacking a default, and an entry that names them is not read.
 *
 *   WHAT IS COUNTED. Results an AI made in the span, minus those deleted within the rejection window
 *   (a deletion counts on the day it happened). A result delivered to a goal that has a baseline is
 *   counted by that baseline and never by a default as well. A kind without a default counts no time
 *   and is listed, so the person's AI can propose a number. With neither a baseline nor a default the
 *   minutes are null, not zero: zero would say nothing was saved, and the node does not know that.
 *
 *   THE NODE'S SUM (the operator's report) adds every person's minutes and shows a number only when
 *   at least `minOwners` people are behind it; a split is shown only when no part of it would tell
 *   one small group's share by subtraction.
 *
 *   HOW IT GOES STALE. A default is an estimate with a date. The report gives the latest date and the
 *   number of defaults by source on every read; a default the person no longer believes is changed or
 *   removed in the record, and the next read counts with the record as it then is.
 * @structure KIND_DEFAULTS_KEY · kindCovers · defaultFor · suggestedKind · KindDefault · KindDefaults ·
 *   parseKindDefaults · FamilyCount · KindWithoutDefault · OwnerTime · ownerTime · TimeSaved · ownTimeSaved · NodeTimeSaved · readNodeTimeSaved · isoWeek ·
 *   formatMinutes
 * @usage const t = await ownTimeSaved(storage, ownerGhii, goals, counts, { from, to });
 * @version-history
 *   v1.1.1 — 2026-12-30 — A goal's result in a place the goal's owner may not read counts no time
 *     (internal/goal-results.ts).
 *   v1.1.0 — 2026-12-05 — A default's kind may be a start of a family ending in `*` and may carry a
 *     `label`; results without a default are grouped by suggestedKind (three records notes.meeting-0,
 *     -1 and -2 were three kinds, each asking for its own default); the reports' own settings records
 *     count no time (the defaults record took time when its family had a default).
 *   v1.0.0 — 2026-12-05 — Initial (wish-hy-tyraportti-kerran-kuussa-s-stetty-aika-ja-raportti-omista).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { goalResultStates } from './internal/goal-results.js';
import type { ValueDailySum } from '../../storage/types/value.js';
import type { GoalRecord } from '../goals/goals-types.js';
import { listGoals } from '../goals/goals-store.js';
import { classifyKey } from '../../utils/key-family.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { valueRecordOf, REJECTION_WINDOW_DAYS } from './signal-buffer.js';
import { KIND_DEFAULTS_KEY, isReportSettingsFamily } from './internal/report-settings-keys.js';

/** The person's own record of default minutes per kind of result (report-settings-keys.ts). */
export { KIND_DEFAULTS_KEY };
/** The most kinds one record is read for; the rest are named in `problems`. */
export const MAX_KIND_DEFAULTS = 200;
/** The same ceiling a goal's baseline has (services/goals/internal/goals-create.ts BaselineSchema). */
const MAX_MINUTES = 100_000;

/**
 * Whether a default's kind covers a key family: the family itself, or a start of it when the kind
 * ends in `*` (`notes.*` covers `notes.meeting-0` and `notes.weekly.*`; `*` alone covers everything).
 */
export function kindCovers(kind: string, family: string): boolean {
  if (kind === family) return true;
  return kind.endsWith('*') && family.startsWith(kind.slice(0, -1));
}

/** The default that counts for a family: the family's own, or else the longest kind that covers it. */
export function defaultFor(family: string, defaults: KindDefault[]): KindDefault | null {
  let best: KindDefault | null = null;
  for (const d of defaults) {
    if (d.kind === family) return d;
    if (kindCovers(d.kind, family) && (!best || d.kind.length > best.kind.length)) best = d;
  }
  return best;
}

/** A counter or a date at the end of a record's name: `meeting-0`, `standup-2026-12-05`, `invoice_17`. */
const TRAILING_NUMBERS = /(?:[-_]\d+)+$/;

/**
 * The kind a family is listed under while no default covers it. A family that already stands for many
 * records (`crews.writer.*`) is its own kind. A family that is ONE record's whole key is grouped with
 * its siblings, because the key families (utils/key-family.ts) split a two-part key per record: a
 * counter or a date at the end of the name becomes `*` (`notes.meeting-0` and `notes.meeting-1` are
 * `notes.meeting-*`), and a name without one is listed under what stands before its last part
 * (`context.holiday` under `context.*`). A one-part key stays as it is.
 */
export function suggestedKind(family: string): string {
  if (family.endsWith('*')) return family;
  const cut = Math.max(family.lastIndexOf('.'), family.lastIndexOf('/'));
  const last = family.slice(cut + 1);
  const stem = last.replace(TRAILING_NUMBERS, '');
  // The separator before the first number stays, so the kind covers the families it was made from.
  if (stem && stem !== last) return `${family.slice(0, cut + 1)}${stem}${last[stem.length]}*`;
  return cut > 0 ? `${family.slice(0, cut + 1)}*` : family;
}

export interface KindDefault {
  kind: string;
  /** What the person calls this kind of result ("Meeting notes"), when the record says. */
  label?: string;
  minutes: number;
  /** Who set the number, as the record says: the AI's proposal, or the person. */
  setBy: 'ai' | 'owner';
  /** YYYY-MM-DD, from the entry or else from the record's last write. */
  setAt: string | null;
  note?: string;
}

export interface KindDefaults {
  /** Whether a record exists and holds at least one usable default. */
  set: boolean;
  /** When the record was last written. */
  updatedAt: string | null;
  kinds: KindDefault[];
  /** What in the record could not be read, in words the person's AI can act on. */
  problems: string[];
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

/**
 * A stored value as the defaults, read leniently: an entry is `{ minutes, set_by?, set_at?, note? }`
 * or a bare number; an entry that does not say who set it is read as the AI's proposal, because a
 * number nobody claims is not the person's own. A bad entry is skipped and named.
 */
export function parseKindDefaults(value: unknown, updatedAt: string | null): KindDefaults {
  const out: KindDefaults = { set: false, updatedAt, kinds: [], problems: [] };
  if (value === null || value === undefined) return out;
  const map = (value as { kinds?: unknown }).kinds;
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    out.problems.push('the record needs `kinds`: a map of kind to { minutes, set_by: "ai" | "owner", set_at: "YYYY-MM-DD" }');
    return out;
  }
  const fallbackDay = updatedAt && ISO_DAY.test(updatedAt) ? updatedAt.slice(0, 10) : null;
  const entries = Object.entries(map as Record<string, unknown>);
  if (entries.length > MAX_KIND_DEFAULTS) out.problems.push(`only the first ${MAX_KIND_DEFAULTS} kinds are read`);
  for (const [kind, raw] of entries.slice(0, MAX_KIND_DEFAULTS)) {
    const e = (raw && typeof raw === 'object' ? raw : { minutes: raw }) as Record<string, unknown>;
    const minutes = e.minutes;
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0 || minutes > MAX_MINUTES) {
      out.problems.push(`${kind}: minutes is a number above 0 and at most ${MAX_MINUTES}`);
      continue;
    }
    if (isReportSettingsFamily(kind)) {
      out.problems.push(`${kind}: the reports' own settings records count no time; the entry is not read`);
      continue;
    }
    if (e.set_by !== undefined && e.set_by !== 'ai' && e.set_by !== 'owner') {
      out.problems.push(`${kind}: set_by is "ai" or "owner"; read as "ai"`);
    }
    out.kinds.push({
      kind, minutes,
      ...(typeof e.label === 'string' && e.label.trim() ? { label: e.label.trim().slice(0, 80) } : {}),
      setBy: e.set_by === 'owner' ? 'owner' : 'ai',
      setAt: typeof e.set_at === 'string' && ISO_DAY.test(e.set_at) ? e.set_at.slice(0, 10) : fallbackDay,
      ...(typeof e.note === 'string' && e.note.trim() ? { note: e.note.trim().slice(0, 300) } : {}),
    });
  }
  out.set = out.kinds.length > 0;
  return out;
}

/** The Monday of an instant's week, YYYY-MM-DD. */
export function isoWeek(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** Minutes as a person reads them: "45 min", "3 h", "4 h 20 min". */
export function formatMinutes(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  return m % 60 === 0 ? `${m / 60} h` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** One kind's counts in the span: results an AI made, and those deleted within the rejection window. */
export interface FamilyCount { made: number; rejected: number }

/** Daily sums grouped by family and signal (and nothing else), as counts per kind. */
export function familyCounts(rows: ValueDailySum[]): Map<string, FamilyCount> {
  const out = new Map<string, FamilyCount>();
  for (const r of rows) {
    if (r.signal !== 'produced' && r.signal !== 'refined' && r.signal !== 'rejected') continue;
    const c = out.get(r.family ?? '') ?? { made: 0, rejected: 0 };
    if (r.signal === 'rejected') c.rejected += r.count; else c.made += r.count;
    out.set(r.family ?? '', c);
  }
  return out;
}

export interface GoalTime {
  goal_id: string;
  title: string;
  per: 'result' | 'week' | 'month';
  minutes_each: number;
  /** Results standing in the span (per result), or the weeks or months that had one. */
  counted: number;
  minutes: number;
}

export interface KindTime {
  /** The default's kind as the record names it: a key family, or a start of one ending in `*`. */
  kind: string;
  /** What the person calls this kind, when the record says. */
  label?: string;
  /** How many key families with results in the span this default covered. */
  families: number;
  minutes_each: number;
  set_by: 'ai' | 'owner';
  set_at: string | null;
  note?: string;
  /** Results of this kind an AI made in the span. */
  made: number;
  /** Of those and earlier ones, deleted within the rejection window during the span. */
  rejected: number;
  /** Standing results a goal's baseline already counts. */
  under_goal: number;
  /** Results the default is multiplied by: made, minus rejected, minus those under a goal. */
  counted: number;
  minutes: number;
}

/** Results that count no time because no default covers them, grouped by suggestedKind. */
export interface KindWithoutDefault {
  /** The kind a default would name to cover them. */
  kind: string;
  /** Results of the kind standing in the span, outside a goal with a baseline. */
  standing: number;
  /** How many key families are grouped here, and one of them as the example. */
  families: number;
  example: string;
}

/** One person's counted time in a span, before it is worded for them or added into the node's sum. */
export interface OwnerTime {
  hasGoalBaseline: boolean;
  goalMinutes: number;
  kindMinutes: number;
  /** The kind minutes by who set the default. */
  kindMinutesBy: { ai: number; owner: number };
  goals: GoalTime[];
  kinds: KindTime[];
  /** Kinds with standing results and no default. */
  withoutDefault: KindWithoutDefault[];
  /** Minutes that belong to one kind: its default's, and those of goals counted per result. */
  byKind: Map<string, { goals: number; kinds: number }>;
}

/**
 * Count one person's time in a span from their goals, their defaults and their counts per kind.
 * Reads only the per-record state of the goals' results (to place them in the span and in a kind), and
 * only of those the person may know of (internal/goal-results.ts, which asks `config` for the workspace gate).
 */
export async function ownerTime(
  storage: Storage, ownerGhii: string, goals: GoalRecord[], defaults: KindDefaults,
  counts: Map<string, FamilyCount>, span: { from: string; to: string }, config?: AimeatConfig,
): Promise<OwnerTime> {
  const out: OwnerTime = {
    hasGoalBaseline: false, goalMinutes: 0, kindMinutes: 0, kindMinutesBy: { ai: 0, owner: 0 },
    goals: [], kinds: [], withoutDefault: [], byKind: new Map(),
  };
  const kindOf = (k: string): { goals: number; kinds: number } => {
    let v = out.byKind.get(k);
    if (!v) { v = { goals: 0, kinds: 0 }; out.byKind.set(k, v); }
    return v;
  };
  const underGoal = new Map<string, number>();
  // A record delivered to two goals is taken out of its kind's count once.
  const placed = new Set<string>();

  for (const goal of goals) {
    const b = goal.baseline;
    if (!b) continue;
    out.hasGoalBaseline = true;
    const pairs = new Map<string, { ownerGaii: string; key: string }>();
    for (const m of goal.material) {
      if (m.kind !== 'result' || !m.ref || !m.by) continue;
      const p = valueRecordOf(m.by, m.ref);
      pairs.set(`${p.ownerGaii}\u0000${p.key}`, p);
    }
    const states = await goalResultStates({ storage, config }, ownerGhii, [...pairs.values()]);
    let standing = 0;
    const periods = new Set<string>();
    for (const s of states) {
      const day = s.producedAt.slice(0, 10);
      if (day < span.from || day > span.to) continue;
      standing++;
      periods.add(b.per === 'month' ? day.slice(0, 7) : isoWeek(day));
      const family = classifyKey(s.key).family;
      if (b.per === 'result') kindOf(family).goals += b.minutes;
      const id = `${s.ownerGaii}\u0000${s.key}`;
      // The kind counts are of what this person's AI made; a result another person's agent
      // delivered is in that person's counts, so there is nothing to take out here.
      if (!placed.has(id) && ownerGhiiOf(s.producer) === ownerGhii) {
        placed.add(id);
        underGoal.set(family, (underGoal.get(family) ?? 0) + 1);
      }
    }
    const counted = b.per === 'result' ? standing : periods.size;
    const minutes = b.minutes * counted;
    out.goalMinutes += minutes;
    out.goals.push({ goal_id: goal.id, title: goal.title, per: b.per, minutes_each: b.minutes, counted, minutes });
  }

  // One row per default, so a default whose kind had no result in the span is still shown and the
  // person sees every number they keep. A default covers every family its kind fits (defaultFor).
  const rows = new Map<string, KindTime>(defaults.kinds.map(d => [d.kind, {
    kind: d.kind, ...(d.label ? { label: d.label } : {}), families: 0,
    minutes_each: d.minutes, set_by: d.setBy, set_at: d.setAt, ...(d.note ? { note: d.note } : {}),
    made: 0, rejected: 0, under_goal: 0, counted: 0, minutes: 0,
  }]));
  const open = new Map<string, KindWithoutDefault>();
  for (const [family, c] of counts) {
    // The reports' own settings records are not results (report-settings-keys.ts).
    if (isReportSettingsFamily(family)) continue;
    const standing = Math.max(0, c.made - c.rejected);
    const under = Math.min(standing, underGoal.get(family) ?? 0);
    const counted = standing - under;
    const d = defaultFor(family, defaults.kinds);
    const row = d ? rows.get(d.kind) : undefined;
    if (!d || !row) {
      if (counted <= 0) continue;
      const kind = suggestedKind(family);
      const o = open.get(kind) ?? { kind, standing: 0, families: 0, example: family };
      o.standing += counted; o.families++;
      open.set(kind, o);
      continue;
    }
    const minutes = round1(d.minutes * counted);
    out.kindMinutes += minutes;
    out.kindMinutesBy[d.setBy] += minutes;
    if (minutes) kindOf(family).kinds += minutes;
    row.families++; row.made += c.made; row.rejected += c.rejected; row.under_goal += under;
    row.counted += counted; row.minutes = round1(row.minutes + minutes);
  }
  out.kinds = [...rows.values()];
  out.withoutDefault = [...open.values()];
  out.kinds.sort((a, b) => b.minutes - a.minutes || a.kind.localeCompare(b.kind));
  out.withoutDefault.sort((a, b) => b.standing - a.standing || a.kind.localeCompare(b.kind));
  out.goalMinutes = round1(out.goalMinutes);
  out.kindMinutes = round1(out.kindMinutes);
  return out;
}

export type TimeBasis = 'goals-and-kinds' | 'goals-only' | 'kinds-only' | 'none';

/** The person's own time block of the value report. */
export interface TimeSaved {
  /** Minutes counted in the span; null when neither a goal baseline nor a default exists. */
  minutes: number | null;
  from_goal_baselines: number;
  from_kind_defaults: number;
  /** What the count rests on. */
  basis: TimeBasis;
  /** The same in one sentence, for a reader who does not know the fields. */
  says: string;
  defaults: {
    /** The memory key the defaults are in, in the person's own namespace. */
    key: string;
    set: boolean;
    /** When the record was last written, and the latest date an entry names. */
    updated_at: string | null;
    last_set_at: string | null;
    /** How many of the defaults are the AI's proposals and how many the person set. */
    by_ai: number;
    by_owner: number;
    problems?: string[];
  };
  goals: GoalTime[];
  kinds: KindTime[];
  /** Kinds with standing results and no default: what the person's AI can propose a number for. */
  without_default: KindWithoutDefault[];
}

function sayOwn(basis: TimeBasis, t: OwnerTime, d: TimeSaved['defaults']): string {
  const source = `${d.by_ai} proposed by the AI, ${d.by_owner} set by the person, latest ${d.last_set_at ?? 'date unknown'}`;
  const open = t.withoutDefault.length ? ` ${t.withoutDefault.length} kind(s) of result have no default and count no time.` : '';
  if (basis === 'none') {
    return 'Time saved is not counted: no goal has a baseline and no default minutes per kind of result are set. The number is left out because the node has nothing to count it from.';
  }
  if (basis === 'goals-only') {
    return `Time is counted from goals only: ${formatMinutes(t.goalMinutes)} from the goals' baselines. No default minutes per kind of result are set, so results outside a goal count no time.`;
  }
  if (basis === 'kinds-only') {
    return `Time is counted from the default minutes per kind of result only: ${formatMinutes(t.kindMinutes)} (${source}). No goal has a baseline.${open}`;
  }
  return `${formatMinutes(t.goalMinutes + t.kindMinutes)} counted: ${formatMinutes(t.goalMinutes)} from the goals' baselines and ${formatMinutes(t.kindMinutes)} from the default minutes per kind of result (${source}).${open}`;
}

/** The person's own time block: reads their defaults record and counts with ownerTime. */
export async function ownTimeSaved(
  storage: Storage, ownerGhii: string, goals: GoalRecord[], counts: Map<string, FamilyCount>,
  span: { from: string; to: string }, config?: AimeatConfig,
): Promise<TimeSaved> {
  const rec = await storage.getMemory(ownerGhii, KIND_DEFAULTS_KEY);
  const defaults = parseKindDefaults(rec?.value, rec?.updatedAt ?? null);
  const t = await ownerTime(storage, ownerGhii, goals, defaults, counts, span, config);
  const basis: TimeBasis = t.hasGoalBaseline && defaults.set ? 'goals-and-kinds'
    : t.hasGoalBaseline ? 'goals-only' : defaults.set ? 'kinds-only' : 'none';
  const dates = defaults.kinds.map(k => k.setAt).filter((x): x is string => !!x).sort();
  const d: TimeSaved['defaults'] = {
    key: KIND_DEFAULTS_KEY, set: defaults.set, updated_at: defaults.updatedAt,
    last_set_at: dates.length ? dates[dates.length - 1] : null,
    by_ai: defaults.kinds.filter(k => k.setBy === 'ai').length,
    by_owner: defaults.kinds.filter(k => k.setBy === 'owner').length,
    ...(defaults.problems.length ? { problems: defaults.problems } : {}),
  };
  return {
    minutes: basis === 'none' ? null : round1(t.goalMinutes + t.kindMinutes),
    from_goal_baselines: t.goalMinutes, from_kind_defaults: t.kindMinutes,
    basis, says: sayOwn(basis, t, d), defaults: d,
    goals: t.goals, kinds: t.kinds, without_default: t.withoutDefault,
  };
}

/** The node's time block of the operator's value report: sums, each behind at least `min_owners` people. */
export interface NodeTimeSaved {
  /** Minutes counted for everyone in the span; null when hidden or when nobody has any. */
  minutes: number | null;
  /** The split by source; null when it is hidden. */
  from_goal_baselines: number | null;
  from_kind_defaults: number | null;
  /** The default minutes by who set the default: the AI's proposal, or the person. */
  kind_defaults_set_by: { ai: number | null; owner: number | null };
  /** How many people have counted time; null when fewer than `min_owners` and more than none. */
  owners: number | null;
  /** True when a sum exists and fewer than `min_owners` people are behind it. */
  hidden: boolean;
  /** True when the sum is shown and a split of it is not, because one part has too few people. */
  split_hidden: boolean;
  min_owners: number;
  says: string;
}

export interface NodeFamilyTime {
  /** Minutes that belong to this kind; null when fewer than the minimum of people are behind them. */
  saved_minutes: number | null;
  saved_from: { goal_baselines: number; kind_defaults: number } | null;
}

/**
 * Whether a sum's parts may be shown beside it: every part has nobody or enough people behind it, so
 * no part can be told from the others by subtraction.
 */
function partsShow(owners: number[], min: number): boolean {
  return owners.every(n => n === 0 || n >= min);
}

/**
 * The node's time: every person who had AI results in the span is counted as in their own report,
 * and only the sums leave this function. Reads the day counts once, every person's defaults in one
 * query, and the goals of each person who had results in the span.
 */
export async function readNodeTimeSaved(
  storage: Storage, span: { from: string; to: string }, minOwners: number, config?: AimeatConfig,
): Promise<{ time: NodeTimeSaved; byFamily: Map<string, NodeFamilyTime> }> {
  const rows = await storage.sumValueDaily({ from: span.from, to: span.to }, ['ownerGhii', 'family', 'signal']);
  const perOwner = new Map<string, ValueDailySum[]>();
  for (const r of rows) {
    if (!r.ownerGhii) continue;
    const list = perOwner.get(r.ownerGhii) ?? [];
    list.push(r);
    perOwner.set(r.ownerGhii, list);
  }
  // Only a person's own record counts; a copy in an agent's namespace is the agent's note.
  const defaultsOf = new Map<string, KindDefaults>();
  for (const rec of perOwner.size ? await storage.getMemoryByKeysAnyOwner([KIND_DEFAULTS_KEY]) : []) {
    if (ownerGhiiOf(rec.ownerGaii) !== rec.ownerGaii) continue;
    defaultsOf.set(rec.ownerGaii, parseKindDefaults(rec.value, rec.updatedAt));
  }

  let goals = 0, kinds = 0, ai = 0, own = 0;
  const behind = { any: 0, goals: 0, kinds: 0, ai: 0, own: 0 };
  const families = new Map<string, { goals: number; kinds: number; owners: number; goalOwners: number; kindOwners: number }>();
  for (const [ownerGhii, list] of perOwner) {
    const withBaseline = (await listGoals({ storage }, ownerGhii)).filter(g => !!g.baseline);
    const defaults = defaultsOf.get(ownerGhii) ?? parseKindDefaults(null, null);
    if (!withBaseline.length && !defaults.set) continue;
    const t = await ownerTime(storage, ownerGhii, withBaseline, defaults, familyCounts(list), span, config);
    goals += t.goalMinutes; kinds += t.kindMinutes; ai += t.kindMinutesBy.ai; own += t.kindMinutesBy.owner;
    if (t.goalMinutes + t.kindMinutes > 0) behind.any++;
    if (t.goalMinutes > 0) behind.goals++;
    if (t.kindMinutes > 0) behind.kinds++;
    if (t.kindMinutesBy.ai > 0) behind.ai++;
    if (t.kindMinutesBy.owner > 0) behind.own++;
    for (const [family, m] of t.byKind) {
      if (m.goals + m.kinds <= 0) continue;
      const f = families.get(family) ?? { goals: 0, kinds: 0, owners: 0, goalOwners: 0, kindOwners: 0 };
      f.goals += m.goals; f.kinds += m.kinds; f.owners++;
      if (m.goals > 0) f.goalOwners++;
      if (m.kinds > 0) f.kindOwners++;
      families.set(family, f);
    }
  }

  const shown = behind.any >= minOwners;
  const split = shown && partsShow([behind.goals, behind.kinds], minOwners);
  const setters = split && partsShow([behind.ai, behind.own], minOwners);
  const total = round1(goals + kinds);
  const time: NodeTimeSaved = {
    minutes: shown ? total : null,
    from_goal_baselines: split ? round1(goals) : null,
    from_kind_defaults: split ? round1(kinds) : null,
    kind_defaults_set_by: { ai: setters ? round1(ai) : null, owner: setters ? round1(own) : null },
    owners: behind.any === 0 ? 0 : shown ? behind.any : null,
    hidden: behind.any > 0 && !shown,
    split_hidden: shown && !split,
    min_owners: minOwners,
    says: behind.any === 0
      ? 'No time is counted in this span: nobody with AI results has a goal baseline or default minutes per kind of result that a result fell under. The number is left out because there is nothing to count it from.'
      : !shown
        ? `Time is counted for fewer than ${minOwners} people, so the sum is left out.`
        : split
          ? `${formatMinutes(total)} counted for ${behind.any} people: ${formatMinutes(goals)} from goals' baselines and ${formatMinutes(kinds)} from default minutes per kind of result.`
          : `${formatMinutes(total)} counted for ${behind.any} people. The split by source is left out: one part has fewer than ${minOwners} people behind it.`,
  };
  const byFamily = new Map<string, NodeFamilyTime>();
  for (const [family, f] of families) {
    const ok = f.owners >= minOwners;
    byFamily.set(family, {
      saved_minutes: ok ? round1(f.goals + f.kinds) : null,
      saved_from: ok && partsShow([f.goalOwners, f.kindOwners], minOwners) ? { goal_baselines: round1(f.goals), kind_defaults: round1(f.kinds) } : null,
    });
  }
  return { time, byFamily };
}

/** The sentence the report's `rules` carry about how time is counted. */
export const TIME_RULE = `results an AI made in the span, minus those deleted within ${REJECTION_WINDOW_DAYS} days (a deletion counts on the day it happened); a result delivered to a goal that has a baseline is counted by that baseline, any other by the default minutes of its kind in the person's record ${KIND_DEFAULTS_KEY}, where a kind is a family of by_family or a start of one ending in * (notes.* covers every family that starts with notes.), and the longest kind that fits counts; a result no kind covers counts no time; the reports' own settings records (${KIND_DEFAULTS_KEY}, reports.sub.*) are not results`;
