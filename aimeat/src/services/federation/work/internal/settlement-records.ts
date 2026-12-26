/**
 * @file src/services/federation/work/internal/settlement-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What this server keeps of its settlements with other servers (settlement.ts), in the system
 *   namespace `federation-settlement`:
 *
 *   `work.<other server>.<YYYY-MM>`  the settlements whose id names that month, with both signed steps, and in a
 *                                    short form (keepMismatch) KEPT_MISMATCHES disagreements of that month and
 *                                    the reports of late rows, KEPT_LATE at most.
 *   `work.pending.<other server>`    the proposal that waits for its answer.
 *   `stated.<other server>`          the periods a money statement was signed for, so a period is stated once
 *                                    whatever month the settlement's id names; the period length the last
 *                                    agreement named, how far no money waits, what that server refused, and on
 *                                    the server that answers the periods it refused and the ones with money that
 *                                    no settlement states (`not_stated`), which go when the period is stated; and
 *                                    when its late rows were last read to the end.
 *   `round.last`                     when the job last read the money rows of every server, and when it first did.
 *   `received.<other server>`        how many settlements that server proposed today (countReceived).
 *
 *   They are the bookkeeping of the two servers and hold no person's identity (tracking codes, tolls and
 *   node ids), so nothing deletes the settlements. What another server can make this one keep is bounded:
 *   RECEIVED_PER_DAY settlements a day, and a disagreement keeps MISMATCH_ITEMS items at most (security
 *   review portion 47, F-25a26dacc6: each new id stored up to 1 MB, for ever).
 * @structure KeptSettlement · NamedRow · Mismatch · PendingProposal · keepSettlement() · keptSettlement() · proposedBody() ·
 *   keepMismatch() · Stated · readStated() · periodStated() · keepStated() · keepLate() · keepLateRead() ·
 *   keepNotStated() · refreshNotStated() · moneyOutside() · keepRefused() · keepPeriodState() · keepDiffered() ·
 *   statedRecords() · statedPeers() · lastRound() · keepRound() · readPending() · pendingPeers() · claimPending() ·
 *   dropPending() · countReceived() · settlementRecords()
 * @version-history
 *   v1.4.0 — 2026-12-23 — Each use a difference names is kept with its day, so it is counted once whatever is listed; a report
 *     of late rows neither counts as a disagreement nor gives way to one, and says when it was not kept; the reports of
 *     money in no statement follow the rows (security review portion 47, prover round 5).
 *   v1.3.0 — 2026-12-23 — A difference names this server's money rows the other one does not have, and only that money is
 *     left out of `not_stated`; when the late rows of a server were last read is kept for each server (security review
 *     portion 47, prover round 4).
 *   v1.2.0 — 2026-12-23 — A period no settlement states is one entry of the record of periods, written once and dropped
 *     when the period is stated or refused; the codes of the late rows that were shown are kept, not their number
 *     (security review portion 47, prover round 3).
 *   v1.1.0 — 2026-12-23 — A stated period keeps how many rows came after it (keepLate); proposedBody() moved here from
 *     settlement.ts (security review portion 47, prover round 2).
 *   v1.0.0 — 2026-12-23 — Split from settlement.ts; the stated periods, the daily count and the short form of a
 *     disagreement are new; a proposal's wait is ended by its id (security review portion 47).
 */
import { randomInt } from 'node:crypto';
import type { MemoryRecord, SignedWorkStep, Storage } from '../../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../../record-cas.js';
import { NS_SETTLEMENT } from '../../../settlement-ceiling.js';
import { logger } from '../../../../utils/logger.js';
import type { MoneyRow, SettlementBody, SettlementItem, WorkStep } from '../wire.js';

/** A settlement as one server keeps it: `net` and `money` from this server's view, and both signed steps. */
export interface KeptSettlement {
  id: string; at: string; proposed_by: string; items: number; net: number;
  money?: { period_start: string; period_end: string; rows: number; net: Record<string, number> };
  /** The proposal as its server signed it, then the answering server's ack. */
  steps: SignedWorkStep[];
}

/** One money row of this server by its tracking code and its UTC day, counted from 1970-01-01. */
export interface NamedRow { id: string; day: number }

/** What differed between the two books, as one server keeps it: the first items and rows only, and how many there were. */
export interface Mismatch {
  /** The settlement that was refused, or the one that stated the period of late rows. */
  id: string;
  /** `late_rows`: no proposal was refused; the money rows of `tracking_codes` came after settlement `id` stated their period, so no statement has them. */
  reason?: 'late_rows';
  /** The tracking codes that differ, the first MISMATCH_ITEMS: of the work items, then of this server's money rows. */
  tracking_codes: string[];
  /** The work items and the rows of `named`. A row only the other server has is not counted: `ours` and `theirs` hold both. */
  differing: number;
  /** The period of the money statement that was refused. */
  period?: { start: string; end: string };
  /** The money rows of this server that the refused statement does not have, the first NAMED_ROWS. More of them are not in `differing` and stay in the report of their period (moneyOutside). */
  named?: NamedRow[];
  ours: { items: SettlementItem[]; money?: MoneyRow[] };
  theirs: { items: SettlementItem[]; money?: MoneyRow[] } | { code: string; message: string } | null;
}

interface MonthRecord {
  peer: string; month: string; settlements: KeptSettlement[];
  /** One written before 2026-12-23 has `ours` and `theirs` as whole bodies and no codes. */
  mismatches: Array<{ at: string } & Partial<Mismatch>>;
}
export interface PendingProposal { id: string; at: string; body: SettlementBody }

/** Disagreements one month's record holds. */
const KEPT_MISMATCHES = 31;
/** Reports of late rows one month's record holds, beside the disagreements. */
export const KEPT_LATE = 366;
/** Items and money rows one kept disagreement holds. */
export const MISMATCH_ITEMS = 50;
/** Money rows of this server that one kept disagreement names (Mismatch.named). */
export const NAMED_ROWS = 200;
/** Settlements one other server may propose in a UTC day. A round proposes at most PROPOSALS_PER_ROUND (settlement.ts). */
export const RECEIVED_PER_DAY = 20;
/** How long after its end a money period is still stated: the longest period an agreement may name. */
export const STATED_BACK_DAYS = 366;
/** How much longer the answering server accepts it: a proposal may have waited for its answer. */
export const STATED_WAIT_DAYS = 31;
const TAG = 'federation-work-settlement';

const monthOfId = (id: string) => id.slice(3, 10);
const monthKey = (peer: string, month: string) => `work.${peer}.${month}`;
const PENDING = 'work.pending.';

export const parseMonth = (peer: string, month: string) => (v: unknown): MonthRecord => {
  const r = v as Partial<MonthRecord> | null;
  return { peer, month, settlements: Array.isArray(r?.settlements) ? r.settlements : [], mismatches: Array.isArray(r?.mismatches) ? r.mismatches : [] };
};
export const parsePending = (v: unknown): PendingProposal | null => {
  const p = v as Partial<PendingProposal> | null;
  return p && typeof p.id === 'string' && typeof p.at === 'string' && p.body && Array.isArray(p.body.items) ? p as PendingProposal : null;
};

/** Keep settlement `id` with `peer`, once; false when it was kept already. */
export async function keepSettlement(storage: Storage, peer: string, id: string, proposedBy: string, view: SettlementBody, steps: SignedWorkStep[]): Promise<boolean> {
  const month = monthOfId(id);
  const kept: KeptSettlement = {
    id, at: new Date().toISOString(), proposed_by: proposedBy, items: view.items.length, net: view.net,
    ...(view.money ? { money: { period_start: view.money.period_start, period_end: view.money.period_end, rows: view.money.rows.length, net: view.money.net } } : {}),
    steps,
  };
  let added = false;
  await updateRecord(storage, NS_SETTLEMENT, monthKey(peer, month), parseMonth(peer, month), cur => {
    added = !cur.settlements.some(s => s.id === id);
    return added ? { ...cur, settlements: [...cur.settlements, kept] } : UNCHANGED;
  }, { tag: TAG });
  return added;
}

export async function keptSettlement(storage: Storage, peer: string, id: string): Promise<KeptSettlement | null> {
  const month = monthOfId(id);
  const rec = await storage.getMemory(NS_SETTLEMENT, monthKey(peer, month));
  return parseMonth(peer, month)(rec?.value).settlements.find(s => s.id === id) ?? null;
}

/** The body a kept settlement's proposal carried, as its proposer signed it. */
export function proposedBody(k: KeptSettlement): SettlementBody | null {
  try {
    return (JSON.parse(k.steps[0]?.text ?? 'null') as WorkStep | null)?.settlement ?? null;
  } catch (err) {
    // The text was signed and read once, so this is a damaged record: the caller then refuses the same id.
    logger.warn('Work settlement: a kept proposal could not be read', { id: k.id, error: (err as Error).message });
    return null;
  }
}

/**
 * The disagreements of `all` that stay in a month's record, and every report of late rows. A refused proposal
 * comes again every day until the books agree, so the newest ones stay. Before the others stays the newest one of a
 * period when it names money: the later ones are of other periods and say nothing of that money. The newest one of
 * all stays whatever it names: it is how the two books differ now.
 */
function keptMismatches(all: MonthRecord['mismatches']): MonthRecord['mismatches'] {
  const newest = all.filter(m => !m.reason).reverse().sort((a, b) => b.at.localeCompare(a.at));
  const seen = new Set<string>();
  const first = newest.filter(m => {
    if (!m.period) return false;
    const period = `${m.period.start}|${m.period.end}`;
    const last = !seen.has(period);
    seen.add(period);
    return last && !!m.named?.length;
  });
  const kept = new Set([...new Set([...newest.slice(0, 1), ...first, ...newest])].slice(0, KEPT_MISMATCHES));
  return all.filter(m => m.reason || kept.has(m));
}

/** Keep what differed, in its short form, in this month's record; false for a report of late rows that has no place there. */
export async function keepMismatch(storage: Storage, peer: string, m: Mismatch): Promise<boolean> {
  const at = new Date().toISOString();
  const month = at.slice(0, 7);
  let kept = true;
  await updateRecord(storage, NS_SETTLEMENT, monthKey(peer, month), parseMonth(peer, month), cur => {
    kept = !m.reason || cur.mismatches.filter(x => x.reason).length < KEPT_LATE;
    return kept ? { ...cur, mismatches: keptMismatches([...cur.mismatches, { at, ...m }]) } : UNCHANGED;
  }, { tag: TAG });
  return kept;
}

/** What this server keeps of the money periods with one other server. */
export interface Stated {
  /**
   * The periods a settlement stated, with its id and when; no two of them overlap. `late`: the tracking codes of
   * the rows that came after it, as the operator was shown them. A code stays when the account of its person is
   * erased, as the codes in the signed settlements do: the row it names is gone, and it names nobody by itself.
   */
  periods: Array<{ start: string; end: string; id: string; at?: string; late?: string[] }>;
  /** The period length the last network agreement between the two named: it holds while no work waits that names one. */
  days?: number;
  /** Every period before this time was stated, or had no rows and gets none any more, so the next one starts here at the earliest. */
  clear_until?: string;
  /** The start of each period whose statement the other server refused, and when. */
  differed?: Array<{ start: string; at: string }>;
  /** On the server that answers: the periods with money that no settlement states: the first codes and how many rows, as of the last round. */
  not_stated?: Array<{ start: string; end: string; at: string; codes: string[]; rows: number }>;
  /** On the server that answers: the periods whose statement it refused because the rows differ, none of them overlapping, and when it first did. */
  refused?: Array<{ start: string; end: string; at: string }>;
  /** When the late rows of these periods were last read to the end (noteLateRows). */
  late_read?: string;
}
const parseStated = (v: unknown): Stated | null => {
  const s = v as Partial<Stated> | null;
  if (!s || !Array.isArray(s.periods)) return null;
  return {
    periods: s.periods, ...(typeof s.days === 'number' ? { days: s.days } : {}),
    ...(typeof s.clear_until === 'string' ? { clear_until: s.clear_until } : {}), ...(Array.isArray(s.differed) ? { differed: s.differed } : {}),
    ...(Array.isArray(s.not_stated) ? { not_stated: s.not_stated } : {}), ...(Array.isArray(s.refused) ? { refused: s.refused } : {}),
    ...(typeof s.late_read === 'string' ? { late_read: s.late_read } : {}),
  };
};
const STATED = 'stated.';
const overlaps = (a: { start: string; end: string }, start: string, end: string) => a.start < end && a.end > start;
const DAY_MS = 86_400_000;
const daysBefore = (now: number, days: number) => new Date(now - days * DAY_MS).toISOString();
/** What ended before this time is not in the record of periods any more. */
const oldestKept = (now: number) => daysBefore(now, STATED_BACK_DAYS + 2 * STATED_WAIT_DAYS);

/** The periods the month records name: what was stated before 2026-12-23, when no list of periods was kept. */
async function statedInMonths(storage: Storage, peer: string, now: number): Promise<Stated> {
  const periods: Stated['periods'] = [];
  const at = new Date(now);
  for (let back = 0; back <= Math.ceil(STATED_BACK_DAYS / 28); back++) {
    const month = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
    for (const s of parseMonth(peer, month)((await storage.getMemory(NS_SETTLEMENT, monthKey(peer, month)))?.value).settlements) {
      if (s.money) periods.push({ start: s.money.period_start, end: s.money.period_end, id: s.id, at: s.at });
    }
  }
  return { periods };
}

/** The money periods with `peer`; the first read makes the record from the settlements kept before it existed. */
export async function readStated(storage: Storage, peer: string, now = Date.now()): Promise<Stated> {
  const kept = parseStated((await storage.getMemory(NS_SETTLEMENT, `${STATED}${peer}`))?.value);
  if (kept) return kept;
  const first = await statedInMonths(storage, peer, now);
  return await updateRecord<Stated | null>(storage, NS_SETTLEMENT, `${STATED}${peer}`, parseStated, cur => (cur ? UNCHANGED : first), { tag: TAG }) ?? first;
}

/** Change the record of `peer`; what ended longer ago than a statement goes back is left out of it. */
async function changeStated(storage: Storage, peer: string, change: (cur: Stated) => Stated | typeof UNCHANGED): Promise<void> {
  await readStated(storage, peer);
  const oldest = oldestKept(Date.now());
  await updateRecord<Stated | null>(storage, NS_SETTLEMENT, `${STATED}${peer}`, parseStated, cur => {
    const next = change(cur ?? { periods: [] });
    if (next === UNCHANGED) return UNCHANGED;
    return {
      ...next, periods: next.periods.filter(p => p.end > oldest), ...(next.differed ? { differed: next.differed.filter(d => d.start > oldest) } : {}),
      ...(next.not_stated ? { not_stated: next.not_stated.filter(p => p.end > oldest) } : {}), ...(next.refused ? { refused: next.refused.filter(p => p.end > oldest) } : {}),
    };
  }, { tag: TAG });
}

/**
 * The settlement that already stated money for any part of [start, end) with `peer`, or null: a row is
 * stated once, whatever length the period has.
 */
export async function periodStated(storage: Storage, peer: string, start: string, end: string): Promise<string | null> {
  return (await readStated(storage, peer)).periods.find(p => overlaps(p, start, end))?.id ?? null;
}

/** `cur` without the reports and the refusals of any part of [start, end). What is left of a longer report is shown again if it is still in no statement. */
const without = (cur: Stated, start: string, end: string): Stated => ({
  ...cur,
  ...(cur.not_stated ? { not_stated: cur.not_stated.filter(p => !overlaps(p, start, end)) } : {}),
  ...(cur.refused ? { refused: cur.refused.filter(p => !overlaps(p, start, end)) } : {}),
});

/** Keep that settlement `id` stated [start, end), and drop what was reported of it; false when another settlement stated a part of it first. */
export async function keepStated(storage: Storage, peer: string, id: string, start: string, end: string): Promise<boolean> {
  let mine = true;
  await changeStated(storage, peer, cur => {
    const by = cur.periods.find(p => overlaps(p, start, end));
    mine = !by || by.id === id;
    if (by) return UNCHANGED;
    const differed = cur.differed?.filter(d => d.start < start || d.start >= end);
    return { ...without(cur, start, end), periods: [...cur.periods, { start, end, id, at: new Date().toISOString() }], ...(differed ? { differed } : {}) };
  });
  return mine;
}

/**
 * Keep that the rows with `codes` came after settlement `id` stated their period; false when the operator was
 * shown each of them before. Every transaction that writes a month record and this one writes the month first
 * (receiveSettlement, finishProposal, noteLateRows), so two of them never wait for each other.
 */
export async function keepLate(storage: Storage, peer: string, id: string, codes: string[]): Promise<boolean> {
  let more = false;
  await changeStated(storage, peer, cur => {
    const p = cur.periods.find(x => x.id === id);
    const all = [...new Set([...(p?.late ?? []), ...codes])];
    more = !!p && all.length > (p.late ?? []).length;
    return more ? { ...cur, periods: cur.periods.map(x => (x.id === id ? { ...x, late: all } : x)) } : UNCHANGED;
  });
  return more;
}

/** Keep that the late rows of `peer` were read to the end at `now` (a time only moves on). */
export async function keepLateRead(storage: Storage, peer: string, now: number): Promise<void> {
  const at = new Date(now).toISOString();
  await changeStated(storage, peer, cur => (cur.late_read && cur.late_read >= at ? UNCHANGED : { ...cur, late_read: at }));
}

/** Keep that no settlement states [start, end), which has these rows; false when a part of it was reported or stated before. */
export async function keepNotStated(storage: Storage, peer: string, start: string, end: string, rows: MoneyRow[]): Promise<boolean> {
  let added = false;
  await changeStated(storage, peer, cur => {
    added = ![...cur.periods, ...(cur.not_stated ?? [])].some(p => overlaps(p, start, end));
    if (!added) return UNCHANGED;
    return { ...cur, not_stated: [...(cur.not_stated ?? []), { start, end, at: new Date().toISOString(), ...reported(rows) }] };
  });
  return added;
}
const reported = (rows: MoneyRow[]) => ({ codes: rows.slice(0, MISMATCH_ITEMS).map(r => r.id), rows: rows.length });

/** Bring the reports of `now`'s periods up to the rows they have now: a row that came later is in its report, and a report without rows goes. */
export async function refreshNotStated(storage: Storage, peer: string, now: Array<{ start: string; end: string; rows: MoneyRow[] }>): Promise<void> {
  await changeStated(storage, peer, cur => {
    let changed = false;
    const next = (cur.not_stated ?? []).flatMap(p => {
      const rows = now.find(n => n.start === p.start && n.end === p.end)?.rows;
      if (!rows) return [p];
      const report = reported(rows);
      if (report.rows === p.rows && JSON.stringify(report.codes) === JSON.stringify(p.codes)) return [p];
      changed = true;
      return rows.length ? [{ ...p, ...report }] : [];
    });
    return changed ? { ...cur, not_stated: next } : UNCHANGED;
  });
}

/**
 * This server's money with one other server that is in no statement, each use once. `differences`: the kept ones.
 * `named`: those that name such uses, and their codes: the newest difference that names a use tells of it. `reports`:
 * the periods no settlement states, without the uses that `named` tells of. When a difference is no longer kept,
 * its uses are in the report of their period again. Who lists every one of `named` and `reports` leaves no use out.
 */
export function moneyOutside<T extends { at: string; named?: NamedRow[] }>(differences: T[], stated: Stated, now = Date.now()): {
  named: Map<T, string[]>; reports: Array<{ at: string; codes: string[]; rows: number }>;
} {
  const inStatement = new Set<number>();
  for (const p of stated.periods) for (let at = Date.parse(p.start); at < Date.parse(p.end); at += DAY_MS) inStatement.add(at / DAY_MS);
  const oldest = Date.parse(oldestKept(now)) / DAY_MS;
  const outside = new Set<string>();
  /** The codes of `outside` by their day, for the report of that day's period. */
  const toldOn = new Map<number, string[]>();
  const named = new Map<T, string[]>();
  for (const d of [...differences].reverse().sort((a, b) => b.at.localeCompare(a.at))) {
    // A call with two charges has two rows with one code: the second one is a use of its own.
    const times = new Map<string, number>();
    const uses: string[] = [];
    // A record in another form names nothing here, so its uses are in the report of their period.
    for (const r of Array.isArray(d.named) ? d.named : []) {
      const row = `${r.day}|${r.id}`;
      const nth = (times.get(row) ?? 0) + 1;
      times.set(row, nth);
      if (r.day <= oldest || inStatement.has(r.day) || outside.has(`${row}|${nth}`)) continue;
      outside.add(`${row}|${nth}`);
      toldOn.set(r.day, [...(toldOn.get(r.day) ?? []), r.id]);
      uses.push(r.id);
    }
    if (uses.length) named.set(d, uses);
  }
  const reports = (stated.not_stated ?? []).flatMap(p => {
    const start = Date.parse(p.start) / DAY_MS;
    const end = Date.parse(p.end) / DAY_MS;
    const told = [...toldOn].filter(([on]) => on >= start && on < end).flatMap(([, codes]) => codes);
    const left = [...told];
    const codes = p.codes.filter(c => {
      const at = left.indexOf(c);
      if (at >= 0) left.splice(at, 1);
      return at < 0;
    });
    // The report has the first codes only, so a use it does not name is taken off its count.
    const rows = Math.max(codes.length, p.rows - told.length);
    return rows > 0 ? [{ at: p.at, codes, rows }] : [];
  });
  return { named, reports };
}

/** On the server that answers: keep that it refused the statement `peer` proposed for [start, end), the first time. */
export async function keepRefused(storage: Storage, peer: string, start: string, end: string): Promise<void> {
  await changeStated(storage, peer, cur => ([...cur.periods, ...(cur.refused ?? [])].some(p => overlaps(p, start, end)) ? UNCHANGED
    : { ...cur, refused: [...(cur.refused ?? []), { start, end, at: new Date().toISOString() }] }));
}

/** Keep the period length of the agreement and how far no money waits (a time only moves on). */
export async function keepPeriodState(storage: Storage, peer: string, state: { days?: number; clear_until?: string }): Promise<void> {
  await changeStated(storage, peer, cur => {
    const clear = [cur.clear_until, state.clear_until].filter((x): x is string => !!x).sort().pop();
    const days = state.days ?? cur.days;
    return days === cur.days && clear === cur.clear_until ? UNCHANGED : { ...cur, ...(days ? { days } : {}), ...(clear ? { clear_until: clear } : {}) };
  });
}

/** Keep that `peer` refused the statement of the period that starts at `start`: periods not tried yet go before it. */
export async function keepDiffered(storage: Storage, peer: string, start: string, now: number): Promise<void> {
  await changeStated(storage, peer, cur => ({ ...cur, differed: [...(cur.differed ?? []).filter(d => d.start !== start), { start, at: new Date(now).toISOString() }] }));
}

/** The other servers this one keeps money periods with, each with its record. */
export async function* statedRecords(storage: Storage): AsyncGenerator<{ peer: string; stated: Stated }> {
  for await (const r of records(storage, STATED)) yield { peer: r.key.slice(STATED.length), stated: parseStated(r.value) ?? { periods: [] } };
}
export async function statedPeers(storage: Storage): Promise<string[]> {
  const out: string[] = [];
  for await (const r of statedRecords(storage)) out.push(r.peer);
  return out;
}

const LAST_ROUND = 'round.last';
export interface Rounds { at: string; first: string }
const parseRound = (v: unknown): Rounds | null => {
  const r = v as Partial<Rounds> | null | undefined;
  return typeof r?.at === 'string' ? { at: r.at, first: typeof r.first === 'string' ? r.first : r.at } : null;
};
/** When the job last read the money rows of every server, and when it did for the first time; null before that. */
export async function lastRound(storage: Storage): Promise<Rounds | null> {
  return parseRound((await storage.getMemory(NS_SETTLEMENT, LAST_ROUND))?.value);
}
export async function keepRound(storage: Storage, now: number): Promise<void> {
  const at = new Date(now).toISOString();
  await updateRecord<Rounds | null>(storage, NS_SETTLEMENT, LAST_ROUND, parseRound, cur => (cur && cur.at >= at ? UNCHANGED : { at, first: cur?.first ?? at }), { tag: TAG });
}

export async function readPending(storage: Storage, peer: string): Promise<PendingProposal | null> {
  return parsePending((await storage.getMemory(NS_SETTLEMENT, `${PENDING}${peer}`))?.value);
}

/**
 * Keep `fresh` as the proposal that waits; one that another round kept first is answered in its place, and
 * is not written again. Each record starts at a version of its own, so a delete decided on an earlier
 * proposal never matches a later one.
 */
export async function claimPending(storage: Storage, peer: string, fresh: PendingProposal): Promise<PendingProposal> {
  return await updateRecord<PendingProposal | null>(storage, NS_SETTLEMENT, `${PENDING}${peer}`, parsePending, cur => (cur ? UNCHANGED : fresh),
    { tag: TAG, firstVersion: randomInt(1, 1_000_000_000) }) ?? fresh;
}

/**
 * End the wait of proposal `id`. Another proposal in the record stays: a round beside this one made it, and
 * its answer may be the only word that the other server settled it. A proposal that waits is never
 * written again, so a version that changed since the read is another proposal.
 */
export async function dropPending(storage: Storage, peer: string, id: string): Promise<void> {
  const key = `${PENDING}${peer}`;
  const rec = await storage.getMemory(NS_SETTLEMENT, key);
  if (rec && parsePending(rec.value)?.id === id) await storage.deleteMemoryIfVersion(NS_SETTLEMENT, key, rec.version);
}

/** Every record under `prefix`, page by page. */
async function* records(storage: Storage, prefix: string): AsyncGenerator<MemoryRecord> {
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listMemory(NS_SETTLEMENT, { prefix, limit: 200, ...(after ? { after } : {}) });
    yield* rows;
    if (rows.length < 200) return;
    after = rows[rows.length - 1]!.key;
  }
}

/** The other servers a proposal of this one waits for. */
export async function pendingPeers(storage: Storage): Promise<string[]> {
  const out: string[] = [];
  for await (const r of records(storage, PENDING)) out.push(r.key.slice(PENDING.length));
  return out;
}

/** Every settlement record: a waiting proposal, or one server's month. */
export async function* settlementRecords(storage: Storage): AsyncGenerator<{ peer: string; pending: PendingProposal } | { peer: string; month: MonthRecord }> {
  for await (const r of records(storage, 'work.')) {
    if (r.key.startsWith(PENDING)) {
      const pending = parsePending(r.value);
      if (pending) yield { peer: r.key.slice(PENDING.length), pending };
      continue;
    }
    const m = r.value as Partial<MonthRecord> | null;
    if (typeof m?.peer === 'string') yield { peer: m.peer, month: parseMonth(m.peer, String(m.month ?? ''))(m) };
  }
}

/** Count one settlement `peer` proposes today; false when it proposed RECEIVED_PER_DAY already. A proposal that is acknowledged again is not counted. */
export async function countReceived(storage: Storage, peer: string, now = Date.now()): Promise<boolean> {
  const day = new Date(now).toISOString().slice(0, 10);
  let within = true;
  await updateRecord<{ day: string; n: number }>(storage, NS_SETTLEMENT, `received.${peer}`, v => {
    const r = v as Partial<{ day: string; n: number }> | null;
    return r?.day === day && typeof r.n === 'number' ? { day, n: r.n } : { day, n: 0 };
  }, cur => {
    within = cur.n < RECEIVED_PER_DAY;
    return within ? { day, n: cur.n + 1 } : UNCHANGED;
  }, { tag: TAG });
  return within;
}
