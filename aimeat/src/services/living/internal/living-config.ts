/**
 * @file src/services/living/internal/living-config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one reader of a living document's stored config, whether the document is due, and
 *   whose documents one run of the scheduled pulse takes.
 *
 *   WHY. A config is an ordinary memory record (`organism.<org>.w.<ws>.living.<doc>.latest`) with no
 *   schema, so any field can hold any JSON. The scheduled pulse reads the configs of every account in
 *   one pass, and a trigger that was no object ended the pass for the accounts after it. Each function
 *   here takes a field in its own type and leaves out what does not fit; none throws.
 *
 *   ONE ACCOUNT'S TURN. A run pulses a limited number of documents. takeTurns goes round the accounts,
 *   one document each, so an account with many due documents waits for the next run and not the others.
 *   The first account moves on from run to run, so with more accounts than places each has its turn.
 * @structure isLivingConfig · livingTitle · livingCharter · livingScope · livingSections · livingStops ·
 *   numberOf · readDueConfig · countsActivity · isDue · takeTurns
 * @usage const due = readDueConfig(rec.value); if (due && isDue(due, wsItems)) …
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial; the due rules moved here from ../pulse.ts (security review portion 98).
 */
import type { MemoryRecord } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';
import { cutText, listValue, objectValue } from '../../../utils/stored-value.js';
import { INPUT_LIMITS } from '../../../models/input-limits.js';

type Fields = Record<string, unknown>;

/** The slice of a memory row the due-evaluation reads: satisfied by full records and by meta rows. */
export type WsItem = Pick<MemoryRecord, 'key' | 'updatedAt'>;

/** The sections one pulse reads of a document. The author tool writes 6; each costs a search and a model call. */
const SECTIONS_MAX = 200;
/** The triggers, guards and stop conditions read of a charter. */
const RULES_MAX = 100;

/** A number, or a number written as text as a form sends it. Anything else is undefined. */
export function numberOf(raw: unknown): number | undefined {
  if (typeof raw !== 'number' && typeof raw !== 'string') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** Text or a number as words; empty for anything else. */
const words = (raw: unknown): string => (typeof raw === 'number' ? String(raw) : cutText(raw, INPUT_LIMITS.text) ?? '');

const objects = (raw: unknown, max: number): Fields[] => listValue(raw, max, objectValue) ?? [];

export function isLivingConfig(value: unknown): value is Fields {
  return objectValue(value)?.type === 'living-config';
}

export const livingTitle = (cfg: Fields): string => cutText(cfg.title, INPUT_LIMITS.title) || 'Living document';

export const livingCharter = (cfg: Fields): Fields => objectValue(cfg.charter) ?? {};

/** What the document is about, in the charter's own words. */
export const livingScope = (charter: Fields): string => words(charter.scope);

/** The charter's stop conditions. */
export const livingStops = (charter: Fields): Fields[] => objects(charter.stop, RULES_MAX);

/** A document's sections, each with its words as text; an entry whose slot names nothing is left out. */
export function livingSections(cfg: Fields): Fields[] {
  return listValue(cfg.template, SECTIONS_MAX, (item) => {
    const sec = objectValue(item);
    if (!sec || (sec.slot !== undefined && typeof sec.slot !== 'string' && typeof sec.slot !== 'number')) return undefined;
    return {
      ...sec, slot: String(sec.slot), section: words(sec.section), desc: words(sec.desc),
      agent: typeof sec.agent === 'string' ? sec.agent : undefined,
    };
  }) ?? [];
}

export interface DueConfig {
  /** Paused or retired: never due. */
  stopped: boolean;
  /** The time of the last pulse in milliseconds; 0 when there is none, or none that can be read. */
  lastMs: number;
  cadenceMs: number;
  triggers: Fields[];
  guards: Fields[];
}

const CADENCE_MINUTES: Record<string, number> = { hourly: 60, daily: 1440, weekly: 10080 };

function cadenceMs(charter: Fields): number {
  const mins = numberOf(charter.cadence_minutes);
  if (mins !== undefined && mins > 0) return mins * 60_000;
  return (typeof charter.cadence === 'string' && CADENCE_MINUTES[charter.cadence] || 1440) * 60_000;
}

/** What decides whether a document is due, or null when the value is no living config. */
export function readDueConfig(value: unknown): DueConfig | null {
  if (!isLivingConfig(value)) return null;
  const status = objectValue(value.status) ?? {};
  const charter = livingCharter(value);
  const last = status.last_pulse;
  const lastMs = typeof last === 'string' || typeof last === 'number' ? new Date(last).getTime() : 0;
  return {
    stopped: status.paused === true || status.health === 'retired',
    lastMs: Number.isFinite(lastMs) ? lastMs : 0,
    cadenceMs: cadenceMs(charter),
    triggers: objects(charter.triggers, RULES_MAX),
    guards: objects(charter.guards, RULES_MAX),
  };
}

/** Whether the due-evaluation counts workspace activity: an activity trigger, or a quiet-workspace guard. */
export function countsActivity(due: DueConfig): boolean {
  return due.triggers.some(t => t.kind === 'activity') || due.guards.some(g => typeof g.no_workspace_activity_for_h === 'number');
}

/** Count workspace activity (user content changed) since `lastMs`, ignoring living-doc machinery. */
function workspaceActivity(wsItems: WsItem[], lastMs: number): { changedSince: number; lastActivityMs: number } {
  let changedSince = 0, lastActivityMs = 0;
  for (const r of wsItems) {
    if (/\.living(-src|-slot|-ledger)?\./.test(r.key) || /\.meta\./.test(r.key)) continue;
    const u = r.updatedAt ? new Date(r.updatedAt).getTime() : 0;
    if (u > lastActivityMs) lastActivityMs = u;
    if (u > lastMs) changedSince++;
  }
  return { changedSince, lastActivityMs };
}

/**
 * Is this instance due for an unattended pulse right now? Honours the charter's triggers + guards:
 *   triggers: { kind:'schedule'|'cadence' } | { kind:'activity', changed_gte, since_last_pulse_h_gte? }
 *   guards:   { cadence_floor_h } | { no_workspace_activity_for_h }
 * With no `triggers` declared it falls back to the cadence. `wsItems` = the instance's workspace memory.
 */
export function isDue(due: DueConfig, wsItems: WsItem[], now = Date.now()): boolean {
  if (due.stopped) return false;
  const { lastMs } = due;
  const hoursSince = lastMs ? (now - lastMs) / 3.6e6 : Infinity;
  const { changedSince, lastActivityMs } = workspaceActivity(wsItems, lastMs);
  const hoursSinceActivity = lastActivityMs ? (now - lastActivityMs) / 3.6e6 : Infinity;

  // Guards suppress even when a trigger matches.
  for (const g of due.guards) {
    if (typeof g.cadence_floor_h === 'number' && hoursSince < g.cadence_floor_h) return false;
    if (typeof g.no_workspace_activity_for_h === 'number' && hoursSinceActivity > g.no_workspace_activity_for_h) return false;
  }

  if (!due.triggers.length) return (now - lastMs) >= due.cadenceMs;   // cadence fallback
  for (const tr of due.triggers) {
    if (tr.kind === 'schedule' || tr.kind === 'cadence') {
      if ((now - lastMs) >= due.cadenceMs) return true;
    } else if (tr.kind === 'activity') {
      const n = numberOf(tr.changed_gte) || 1;
      const ageH = numberOf(tr.since_last_pulse_h_gte) || 0;
      if (changedSince >= n && hoursSince >= ageH) return true;
    }
  }
  return false;
}

/**
 * The order a run takes due documents in: one of each account in turn, an account's longest waiting
 * one first. `places` is how many documents a run takes and `run` its number, so the round begins at
 * the account after the last one an earlier run of the same accounts reached.
 */
export function takeTurns<T extends { ownerGaii: string; lastMs: number }>(due: T[], places: number, run: number): T[] {
  const byAccount = new Map<string, T[]>();
  for (const d of due) {
    const account = localAccountName(d.ownerGaii);
    const held = byAccount.get(account);
    if (held) held.push(d); else byAccount.set(account, [d]);
  }
  const accounts = [...byAccount.keys()].sort();
  if (!accounts.length) return [];
  const first = (run * places) % accounts.length;
  let queues = [...accounts.slice(first), ...accounts.slice(0, first)].map(a => byAccount.get(a)!.sort((x, y) => x.lastMs - y.lastMs));
  const out: T[] = [];
  for (let round = 0; queues.length; round++) {
    for (const q of queues) out.push(q[round]!);
    queues = queues.filter(q => q.length > round + 1);
  }
  return out;
}
