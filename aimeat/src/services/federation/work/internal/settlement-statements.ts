/**
 * @file src/services/federation/work/internal/settlement-statements.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which periods of money between two servers are still to be stated (settlement.ts, MONEY): the
 *   server that proposes cuts the time into periods, and the answering server says which period it accepts.
 *
 *   NO GAP AND NO OVERLAP. A period starts where the last stated one ended, or where the time before it had
 *   no money. Its length is what the network agreement of the work that waits names; without waiting work the
 *   length the last agreement named, and 30 days when none ever did. A length that changes gives a shorter
 *   piece before a period that is stated already, never a second statement of the same day. A period with more
 *   rows than one step carries is cut into shorter ones of whole days.
 *
 *   HOW FAR BACK. A period is stated up to STATED_BACK_DAYS (366, the longest an agreement may name) after it
 *   ended. So the first statement with a server starts at the first money of the last 366 days, and a statement
 *   the two did not agree on for that long is not proposed any more. The answering server accepts a period of
 *   whole UTC days that ended by its own clock, is at most 366 days long and is not stated yet, for
 *   STATED_WAIT_DAYS longer. Each side still counts the rows of that time itself.
 *
 *   ORDER. The oldest period goes first. One that the other server refused goes after those not tried yet,
 *   and one such period is tried again in a round, so a difference in one period never holds the later ones.
 *
 *   A ROW THAT COMES LATE. The home of a person writes the charge of a call whose answer was lost days after it,
 *   with the time of the charge (settlement-money.ts LATE_ROW_MS). A period without rows is not passed over
 *   before that time is out and no call to that server is open, so its money is stated when the row comes. A
 *   period with other rows differs until then, because the other server has the row from the start, and is
 *   stated afterwards. Only a row that neither side had when they signed the period comes after its statement:
 *   the signed statement stays, and each server shows the operator the rows it holds beyond it (noteLateRows).
 *   Money that only the answering server has is never proposed when the other has no row of that time at all: a
 *   receipt that did not come in those days, or a charge the home did not take. It is shown there (noteNotStated).
 *
 *   AN OTHER SERVER OF AN EARLIER VERSION accepts the period that ended last by its own count and no other,
 *   and names it when it refuses. That period is proposed to it at once when none of it is stated. What it
 *   missed before stays unstated between the two until it is updated, and is then stated, 366 days back.
 * @structure agreedTerms() · openPeriods() · refusedPeriod() · noteLateRows() · StatementPlan
 * @version-history
 *   v1.4.0 — 2026-12-23 — Late rows that could not be kept are shown in a later round; a report is brought up to the rows of
 *     its period each round (security review portion 47, prover round 5).
 *   v1.3.0 — 2026-12-23 — A report is made under an agreement of any length; late rows are read from the last complete read of
 *     that server, and written in the order of a settlement (security review portion 47, prover round 4).
 *   v1.2.0 — 2026-12-23 — Money in no statement is shown once a period, not while the other server states old periods, not for a
 *     period refused here, and by the length of the agreement; a late row is news by its code (security review portion 47,
 *     prover round 3).
 *   v1.1.0 — 2026-12-23 — A period without rows stays open while a late row may come; rows that came after their period
 *     was stated, and money in no statement, are shown to the operator (security review portion 47, prover round 2).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import type { Storage } from '../../../../storage/interface.js';
import { logger } from '../../../../utils/logger.js';
import { usableAgreements } from '../../network/agreement-member.js';
import { listMemberships } from '../../network/store.js';
import { oldestOpenCalls } from '../../member-act/open-calls.js';
import { LATE_ROW_MS, SETTLE_AFTER_MS, flipped, moneyNet, moneyRows, moneyRowsAt, rowsBeyond } from './settlement-money.js';
import {
  MISMATCH_ITEMS, STATED_BACK_DAYS, STATED_WAIT_DAYS, keepDiffered, keepLate, keepLateRead, keepMismatch, keepNotStated, keepPeriodState,
  keptSettlement, periodStated, proposedBody, readStated, refreshNotStated, type Rounds, type Stated,
} from './settlement-records.js';
import type { MoneyRow, SettlementBody } from '../wire.js';

const DAY_MS = 86_400_000;
export const DEFAULT_PERIOD_DAYS = 30;

type Statement = NonNullable<SettlementBody['money']>;
interface Period { start: string; end: string }

const iso = (day: number) => new Date(day * DAY_MS).toISOString();
const dayOf = (at: string) => Math.floor(Date.parse(at) / DAY_MS);

/** The settlement terms agreement `id` names (the default length when it names none); null when this server has no such agreement in use. */
export async function agreedTerms(storage: Storage, id: string): Promise<{ period_days: number; cap_morsels?: number } | null> {
  for (const m of await listMemberships(storage)) {
    const a = (await usableAgreements(m)).find(x => x.id === id);
    if (a) return a.document.settlement ?? { period_days: DEFAULT_PERIOD_DAYS };
  }
  return null;
}

/** The ended periods of `days` days that are in none of `stated.periods`, oldest first. */
export function openPeriods(stated: Pick<Stated, 'clear_until'> & { periods: Period[] }, days: number, now: number): Period[] {
  const oldest = Math.floor(now / DAY_MS) - STATED_BACK_DAYS;
  // The first periods are counted from 1970-01-01, as a server of an earlier version counts every one of them.
  let at = Math.max(oldest - (oldest % days), stated.clear_until ? dayOf(stated.clear_until) : 0);
  const out: Period[] = [];
  for (const p of [...stated.periods].sort((a, b) => a.start.localeCompare(b.start))) {
    if (dayOf(p.end) <= at) continue;
    for (const until = dayOf(p.start); at < until;) {
      const end = Math.min(at + days, until);
      out.push({ start: iso(at), end: iso(end) });
      at = end;
    }
    at = dayOf(p.end);
  }
  for (const until = Math.floor((now - SETTLE_AFTER_MS) / DAY_MS); at + days <= until; at += days) out.push({ start: iso(at), end: iso(at + days) });
  return out;
}

/** Why this server states no money for the period [start, end) at `now`, or null. */
export function refusedPeriod(start: string, end: string, now: number): string | null {
  const from = Date.parse(start), to = Date.parse(end);
  const wholeDay = (ms: number, at: string) => Number.isInteger(ms / DAY_MS) && iso(ms / DAY_MS) === at;
  if (!wholeDay(from, start) || !wholeDay(to, end) || to <= from || to - from > STATED_BACK_DAYS * DAY_MS) {
    return `A money period is whole UTC days, at most ${STATED_BACK_DAYS} of them.`;
  }
  if (to > now) return 'The money period has not ended yet.';
  if (to < now - (STATED_BACK_DAYS + STATED_WAIT_DAYS) * DAY_MS) return `The money period ended more than ${STATED_BACK_DAYS} days ago.`;
  return null;
}

const statement = (p: Period, rows: MoneyRow[]): Statement => ({ period_start: p.start, period_end: p.end, rows, net: moneyNet(rows) });

/** The statements of `p`: one, or one for each run of days that fits in `maxChars`. */
function statementsOf(peer: string, p: Period, rows: Array<{ ts: string; row: MoneyRow }>, maxChars: number): Statement[] {
  const size = (r: MoneyRow[]) => JSON.stringify(r).length + 400;
  if (size(rows.map(r => r.row)) <= maxChars) return [statement(p, rows.map(r => r.row))];
  const out: Statement[] = [];
  let start = p.start;
  let held: MoneyRow[] = [];
  for (let day = dayOf(p.start); day < dayOf(p.end); day++) {
    const next = iso(day + 1);
    const today = rows.filter(r => r.ts >= iso(day) && r.ts < next).map(r => r.row);
    if (held.length && size([...held, ...today]) > maxChars) {
      out.push(statement({ start, end: iso(day) }, held));
      start = iso(day); held = [];
    }
    if (size(today) > maxChars) {
      logger.error('Work settlement: one day has more money rows than one step carries; no statement of it is made', { peer, rows: today.length, day: iso(day) });
      start = next; held = [];
      continue;
    }
    held = [...held, ...today];
  }
  if (held.length) out.push(statement({ start, end: p.end }, held));
  return out;
}

const shown = (rows: MoneyRow[]) => ({ tracking_codes: rows.slice(0, MISMATCH_ITEMS).map(r => r.id), differing: rows.length, ours: { items: [] }, theirs: null });

/**
 * Show the operator the money rows that came after a settlement stated their period: no statement has them,
 * and none will. A row is news once, by its tracking code: a count would hide a new one when an earlier one went
 * with the account of its person.
 *
 * Read are the stated periods that a row may have come to since this was last read to the end for `peer`. That
 * time is kept for each server, after the read, so a read that failed is made again from the same time, however
 * long this server is stopped after it, and it makes the read of no other server longer. `last`: the rounds
 * before this one; until the first complete read, the time counts from the first round. The record of a month
 * holds KEPT_LATE reports: with no place left the read ends there, incomplete, and a round of the next month
 * shows the rest.
 */
export async function noteLateRows(storage: Storage, nodeId: string, peer: string, last: Rounds, now: number): Promise<void> {
  const stated = await readStated(storage, peer);
  if (!stated.periods.length) return;
  const since = [last.at, stated.late_read ?? last.first].sort()[0]!;
  const from = new Date(Date.parse(since) - LATE_ROW_MS).toISOString();
  for (const p of stated.periods) {
    if (p.end <= from) continue;
    const kept = await keptSettlement(storage, peer, p.id);
    const signed = kept && proposedBody(kept)?.money?.rows;
    if (!kept || !signed) continue;
    const late = rowsBeyond(await moneyRows(storage, peer, p.start, p.end), kept.proposed_by === nodeId ? signed : flipped(signed));
    if (late.every(r => p.late?.includes(r.id))) continue;
    let place = true;
    try {
      // The month record before the record of periods, as receiveSettlement writes them (keepLate).
      await storage.transaction(async () => {
        place = await keepMismatch(storage, peer, { id: p.id, reason: 'late_rows', ...shown(late) });
        if (place && !await keepLate(storage, peer, p.id, late.map(r => r.id))) throw new ShownBefore();
      });
    } catch (err) {
      if (err instanceof ShownBefore) continue;
      throw err;
    }
    if (!place) {
      logger.warn('Work settlement: this month\'s record holds no more reports of late money rows; the rest is shown next month', { peer, id: p.id });
      return;
    }
    logger.warn('Work settlement: money rows came after their period was stated; no statement has them', { peer, id: p.id, start: p.start, rows: late.length });
  }
  await keepLateRead(storage, peer, now);
}

/** Another round showed the same late rows since they were read: this report is taken back with its transaction. */
class ShownBefore extends Error {}

/**
 * The most days a report waits for the length of the agreement (noteNotStated). openPeriods() gives a period for
 * STATED_BACK_DAYS after its end, so STATED_WAIT_DAYS of nights are left to show it, whatever the length is.
 */
const MOST_EXTRA_DAYS = STATED_BACK_DAYS - LATE_ROW_MS / DAY_MS - STATED_WAIT_DAYS;

/** Period `p` was stated or refused in the last LATE_ROW_MS, and had ended long before: its server is working through old periods. */
const catchingUp = (p: { end: string; at?: string }, now: number): boolean =>
  !!p.at && Date.parse(p.at) > now - LATE_ROW_MS && Date.parse(p.end) < Date.parse(p.at) - LATE_ROW_MS;

/** The statements one round may propose to `peer`, read once in the round, when the first is asked for. */
export class StatementPlan {
  private list: Statement[] | null = null;
  private readonly left = new Set<string>();
  /** Rows of a time before this are all here (read()). */
  private waits = '';
  /** The period length an agreement gave, 0 when none ever did (read()). */
  private agreedDays = 0;

  /** `agreement`: the network agreement of the work that waits between the two, when there is one. */
  constructor(private readonly storage: Storage, private readonly peer: string, private readonly now: number, private readonly maxChars: number,
    private readonly agreement: () => Promise<string | undefined>) {}

  /** The next statement of this round, or null. */
  async next(): Promise<Statement | null> {
    this.list ??= await this.read().catch((err: unknown) => {
      // No statement from a part of the rows: the items are settled now, and the statement is tried in the next round.
      logger.error('Work settlement: the money rows were not all read; no statement is made', { peer: this.peer, error: (err as Error).message });
      return [];
    });
    for (const s of this.list) {
      if (!this.left.has(s.period_start) && !await periodStated(this.storage, this.peer, s.period_start, s.period_end)) return s;
    }
    return null;
  }

  /** The other server refused the statement of the period that starts at `start`: it is left out of this round. */
  async refused(start: string): Promise<void> {
    this.left.add(start);
    await keepDiffered(this.storage, this.peer, start, this.now);
  }

  /** The statement of the period the other server names as the one it accepts; null when it is stated in part, not acceptable here or without money. */
  async named(p: Period): Promise<Statement | null> {
    if (refusedPeriod(p.start, p.end, this.now - SETTLE_AFTER_MS) || await periodStated(this.storage, this.peer, p.start, p.end)) return null;
    const rows = await moneyRows(this.storage, this.peer, p.start, p.end);
    return rows.length && JSON.stringify(rows).length <= this.maxChars ? statement(p, rows) : null;
  }

  /**
   * On the server that answers: show the operator the money that is in no statement, once a period, when late
   * rows are not to be expected any more. This server cannot know why: the other one has no row of that time,
   * or it was away. The report goes when the period is stated later, and has the rows its period has now. Nothing
   * new is shown while a statement may still come in the ordinary way: while the other server states old periods,
   * PROPOSALS_PER_ROUND a round, and, when an agreement gave the length, until a period of that length ended after
   * it, because the other server may cut the time at other days (MOST_EXTRA_DAYS at most). A period whose statement
   * was refused here is kept as any other; the money which a listed difference names is left out where the reports
   * are listed (moneyOutside).
   */
  async noteNotStated(): Promise<void> {
    const { storage, peer, now } = this;
    const before = (await readStated(storage, peer, now)).not_stated ?? [];
    const rows: Array<Period & { rows: MoneyRow[] }> = [];
    for (const { start, end } of before) rows.push({ start, end, rows: await moneyRows(storage, peer, start, end) });
    if (rows.length) await refreshNotStated(storage, peer, rows);
    const stated = await readStated(storage, peer, now);
    if ([...stated.periods, ...(stated.refused ?? [])].some(p => catchingUp(p, now))) return;
    const found = await this.read(stated.not_stated);
    for (const s of found) {
      if (Date.parse(s.period_end) + Math.min(this.agreedDays, MOST_EXTRA_DAYS) * DAY_MS > Date.parse(this.waits)) continue;
      if (await keepNotStated(storage, peer, s.period_start, s.period_end, s.rows)) {
        logger.warn('Work settlement: money rows of a period that ended are in no statement', { peer, start: s.period_start, end: s.period_end, rows: s.rows.length });
      }
    }
  }

  /** The statements of the periods that are open. `taken`: periods to leave out beside the stated ones. */
  private async read(taken: Period[] = []): Promise<Statement[]> {
    const { storage, peer, now } = this;
    const stated = await readStated(storage, peer, now);
    const agreement = await this.agreement();
    const terms = agreement ? await agreedTerms(storage, agreement) : null;
    this.agreedDays = terms?.period_days ?? stated.days ?? 0;
    const periods = openPeriods({ clear_until: stated.clear_until, periods: [...stated.periods, ...taken] }, this.agreedDays || DEFAULT_PERIOD_DAYS, now);
    // A row of a time after `waits` may still come (LATE_ROW_MS), and one of a call that is still open whatever its
    // age: a period without rows that ended later stays open to it.
    const open = (await oldestOpenCalls(storage)).get(peer);
    this.waits = new Date(Math.min(now - LATE_ROW_MS, open ? Date.parse(open) - SETTLE_AFTER_MS : now)).toISOString();
    const found: Statement[] = [];
    let clear: string | undefined;
    let empty = true;
    // Periods that follow each other are read together: one read, not one for each day of a year.
    for (let i = 0; i < periods.length;) {
      let j = i + 1;
      while (j < periods.length && periods[j]!.start === periods[j - 1]!.end) j++;
      const rows = await moneyRowsAt(storage, peer, periods[i]!.start, periods[j - 1]!.end);
      for (const p of periods.slice(i, j)) {
        const own = rows.filter(r => r.ts >= p.start && r.ts < p.end);
        if (own.length) { empty = false; found.push(...statementsOf(peer, p, own, this.maxChars)); }
        // `taken` has money that waits, so the time before the first of them is as far as it goes.
        else if (empty && p.end <= this.waits && taken.every(t => t.start >= p.end)) clear = p.end;
      }
      i = j;
    }
    if (clear || terms) await keepPeriodState(storage, peer, { ...(clear ? { clear_until: clear } : {}), ...(terms ? { days: terms.period_days } : {}) });
    const refusedAt = new Map((stated.differed ?? []).map(d => [d.start, d.at]));
    const again = found.filter(s => refusedAt.has(s.period_start)).sort((a, b) => refusedAt.get(a.period_start)!.localeCompare(refusedAt.get(b.period_start)!));
    return [...found.filter(s => !refusedAt.has(s.period_start)), ...again.slice(0, 1)];
  }
}
