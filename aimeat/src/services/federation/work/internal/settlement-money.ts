/**
 * @file src/services/federation/work/internal/settlement-money.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The money part of a settlement between two servers (settlement.ts): the period it covers, the
 *   usage between the two that was metered in money, and the sums per currency. Money and morsels are two
 *   separate sums, and nothing here reads or writes morsels.
 *
 *   A COMPLETE READ OR NO STATEMENT. The rows are read page by page to the end, from the hot usage table and
 *   from the archive (an operator may keep fewer days hot than a period has), and the calls this process has
 *   not written yet are added. A read that fails throws, and the caller then makes no statement. A period
 *   that ended less than SETTLE_AFTER_MS ago is not stated yet: its last calls may still wait to be written.
 *   Until 2026-12-23 one read of the newest 2000 federation calls, of every server and unit together, was
 *   taken for the whole period (security review portion 47, F-996a1caa48).
 *
 *   A LATE ROW. A person's home writes the charge of a call whose answer was lost when it learns of it from the
 *   receipt, days later, with the time of the charge (member-act/open-calls.ts). LATE_ROW_MS is the one number for
 *   how long after a time its rows may still come; the settlement closes nothing sooner (settlement-statements.ts).
 * @structure SETTLE_AFTER_MS · LATE_ROW_MS · periodOf() · moneyRowsAt() · moneyRows() · moneyNodes() · moneyNet() ·
 *   flip() · flipped() · sameRows() · rowsBeyond() · sameSums() · sameMoney()
 * @usage const rows = await moneyRows(storage, peer, period.previousStart, period.start);
 * @version-history
 *   v1.1.0 — 2026-12-23 — LATE_ROW_MS, rowsBeyond() and sameMoney() (security review portion 47, prover round 2).
 *   v1.0.0 — 2026-12-23 — Split from settlement.ts, and the read made complete (security review portion 47).
 */
import type { Storage, UsageCallRecord } from '../../../../storage/interface.js';
import { pendingUsageCalls } from '../../../usage/usage-buffer.js';
import { RECEIPT_ASKED_MS } from '../../member-act/open-calls.js';
import type { MoneyRow, SettlementBody } from '../wire.js';

const DAY_MS = 86_400_000;
const PAGE = 1000;
/** How long after a period's end its statement is made at the earliest: the usage buffer is written every few seconds. */
export const SETTLE_AFTER_MS = 5 * 60_000;
/**
 * How long after a time a money row of that time may still be written: the home asks for a receipt this long,
 * and the last answer, a stop of the server and the daily round come in the days of the margin.
 */
export const LATE_ROW_MS = RECEIPT_ASKED_MS + 3 * DAY_MS;

/** The period of `days` days that holds `now`, counted from 1970-01-01 UTC, and whether one ended today. */
export function periodOf(days: number, now = Date.now()): { start: string; end: string; previousStart: string; endedToday: boolean } {
  const day = Math.floor(now / DAY_MS);
  const startDay = day - (day % days);
  return {
    start: new Date(startDay * DAY_MS).toISOString(),
    end: new Date((startDay + days) * DAY_MS).toISOString(),
    previousStart: new Date((startDay - days) * DAY_MS).toISOString(),
    endedToday: day % days === 0,
  };
}

/** Every call between this server and others metered in money in [from, to), with `node` when given, page by page; one the archive takes meanwhile may come twice. Throws when a page is not read. */
async function* moneyCalls(storage: Storage, from: string, to: string, node?: string): AsyncGenerator<UsageCallRecord> {
  // The hot table before the archive: a row the archive sweep moves meanwhile is seen in one of them.
  for (const archive of [false, true]) {
    let after: { ts: string; id: string } | undefined;
    for (;;) {
      const rows = await storage.listFederationMoneyCalls({ ...(node ? { node } : {}), from, to, archive, ...(after ? { after } : {}), limit: PAGE });
      yield* rows;
      if (rows.length < PAGE) break;
      const last = rows[rows.length - 1]!;
      after = { ts: last.ts, id: last.id };
    }
  }
  for (const r of pendingUsageCalls({ surface: 'federation', from, to })) {
    if (r.unit === 'money' && r.chargedUnits > 0 && r.ts < to && (!node || r.coordinate.endsWith(`@${node}`))) yield r;
  }
}

/** The money rows of usage between this server and `peer` in [from, to), each once with its time, from the view of a step this server sends. */
export async function moneyRowsAt(storage: Storage, peer: string, from: string, to: string): Promise<Array<{ ts: string; row: MoneyRow }>> {
  const found = new Map<string, { ts: string; row: MoneyRow }>();
  for await (const c of moneyCalls(storage, from, to, peer)) {
    const meta = (c.meta ?? {}) as { request_id?: unknown; tracking_code?: unknown; direction?: unknown };
    const id = typeof meta.request_id === 'string' ? meta.request_id : typeof meta.tracking_code === 'string' ? meta.tracking_code : c.id;
    // A use this server's party made at the other server ('out') is owed by this server.
    found.set(c.id, { ts: c.ts, row: { id, owed_by: meta.direction === 'out' ? 'from' as const : 'to' as const, amount: c.chargedUnits, currency: c.currency || 'EUR' } });
  }
  return [...found.values()];
}
export async function moneyRows(storage: Storage, peer: string, from: string, to: string): Promise<MoneyRow[]> {
  return (await moneyRowsAt(storage, peer, from, to)).map(r => r.row);
}

/** The other servers this one has money rows with in [from, to): one with no work between the two gets a statement too. */
export async function moneyNodes(storage: Storage, from: string, to: string): Promise<string[]> {
  const nodes = new Set<string>();
  for await (const c of moneyCalls(storage, from, to)) nodes.add(c.coordinate.slice(c.coordinate.lastIndexOf('@') + 1));
  return [...nodes].filter(Boolean);
}

/** Per currency, what the receiver of a step owes its sender. */
export function moneyNet(rows: MoneyRow[]): Record<string, number> {
  const sums = new Map<string, number>();
  for (const r of rows) sums.set(r.currency, (sums.get(r.currency) ?? 0) + (r.owed_by === 'to' ? r.amount : -r.amount));
  return Object.fromEntries(sums);
}

export const flip = (o: 'from' | 'to') => (o === 'from' ? 'to' as const : 'from' as const);
/** Items or money rows as the other side of the step writes them. */
export const flipped = <T extends { owed_by: 'from' | 'to' }>(rows: T[]): T[] => rows.map(r => ({ ...r, owed_by: flip(r.owed_by) }));

const rowKey = (r: MoneyRow) => `${r.id}|${r.owed_by}|${r.amount}|${r.currency}`;

/** The same rows, each as many times: a call with two charges has two rows with one id. */
export const sameRows = (a: MoneyRow[], b: MoneyRow[]): boolean => JSON.stringify(a.map(rowKey).sort()) === JSON.stringify(b.map(rowKey).sort());

/** The rows of `own` that `stated` does not have, each as many times as it is missing there. */
export function rowsBeyond(own: MoneyRow[], stated: MoneyRow[]): MoneyRow[] {
  const left = new Map<string, number>();
  for (const r of stated) left.set(rowKey(r), (left.get(rowKey(r)) ?? 0) + 1);
  return own.filter(r => {
    const n = left.get(rowKey(r)) ?? 0;
    if (n) left.set(rowKey(r), n - 1);
    return !n;
  });
}

/** The same sum for every currency that either side names. */
export const sameSums = (a: Record<string, number>, b: Record<string, number>): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every(c => (Object.hasOwn(a, c) ? a[c] : 0) === (Object.hasOwn(b, c) ? b[c] : 0));

/**
 * The same statement, or none on both sides. Compared part by part, never as text: a proposal is stored
 * while it waits, and PostgreSQL gives the keys of a stored object back in an order of its own.
 */
export const sameMoney = (a: SettlementBody['money'] | null, b: SettlementBody['money'] | null): boolean =>
  (!a || !b ? !a && !b : a.period_start === b.period_start && a.period_end === b.period_end && sameRows(a.rows, b.rows) && sameSums(a.net, b.net));
