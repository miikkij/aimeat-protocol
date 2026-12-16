/**
 * @file src/services/federation/member-act/use-counter.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The morsels a forwarded call paced between this server and another one, counted per
 *   UTC day and per other server (federation phase A.2).
 *
 *   WHY A COUNTER. A forwarded call that paces (an app tool's toll, a capability's pacing) is paid
 *   from a hold the person's home sends with the call (pacing.ts). The server that runs the call lends
 *   the hold to the member account for the call and takes back what the call left, so the morsels the
 *   call used were added on this server from nothing, the same as agent work a provider is credited
 *   for (federation_work_earned). They count against the other server's daily settlement ceiling
 *   (settlement-ceiling.ts), and the two servers compare them when they settle (work/settlement.ts).
 *   The wallet rows cannot give that number by a sum of positive amounts, so it is kept here.
 *
 *   `in` is what this server lent to the other server's people and they used; `out` is what this
 *   server's people used on the other server, as its signed receipts say. A hold that is lent counts
 *   in full while its call runs, and what the call left is taken off when it ends, so the counter
 *   never shows less than is out.
 *
 *   Record: system namespace `federation-settlement`, `use.<YYYY-MM>`, one per month, holding per day
 *   and per other server `{ in, out, calls_in, calls_out }`. Server bookkeeping without any person's
 *   identity, kept like the settlement records.
 * @structure UseDay · useMonthKey() · addUse() · addMoneyUse() · useInToday() · useOnDay()
 * @usage await addUse(storage, { peer, day, direction: 'in', morsels: 5, calls: 1 });
 * @version-history
 *   v1.1.0 — 2026-12-16 — Money per currency beside the morsels (addMoneyUse; federation phase A.3).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase A.2).
 */
import type { Storage } from '../../../storage/interface.js';
import { updateRecord } from '../../record-cas.js';

export const NS_USE = 'federation-settlement';
const TAG = 'federation-use-counter';

/**
 * One other server's use on one day, from this server's view. `money_in` and `money_out` are the money
 * forwarded calls were charged, per currency in micro-units (federation phase A.3).
 */
export interface UseDay {
  in: number; out: number; calls_in: number; calls_out: number;
  money_in?: Record<string, number>; money_out?: Record<string, number>;
}
type Month = { days: Record<string, Record<string, UseDay>> };

export const useMonthKey = (day: string): string => `use.${day.slice(0, 7)}`;
export const utcDayOf = (at: Date = new Date()): string => at.toISOString().slice(0, 10);

const EMPTY: UseDay = { in: 0, out: 0, calls_in: 0, calls_out: 0 };

function parseMonth(v: unknown): Month {
  const days = (v as Partial<Month> | null)?.days;
  return { days: days && typeof days === 'object' ? days : {} };
}

/**
 * Add `morsels` (which may be negative: what a lent hold left) and `calls` to `peer`'s `direction`
 * on `day`. Never below zero.
 */
export async function addUse(
  storage: Storage, a: { peer: string; day: string; direction: 'in' | 'out'; morsels: number; calls?: number },
): Promise<void> {
  if (a.morsels === 0 && !a.calls) return;
  await updateRecord(storage, NS_USE, useMonthKey(a.day), parseMonth, cur => {
    const day = { ...(cur.days[a.day] ?? {}) };
    const row = { ...EMPTY, ...(day[a.peer] ?? {}) };
    row[a.direction] = Math.max(0, row[a.direction] + a.morsels);
    const calls = a.direction === 'in' ? 'calls_in' : 'calls_out';
    row[calls] = row[calls] + (a.calls ?? 0);
    day[a.peer] = row;
    return { days: { ...cur.days, [a.day]: day } };
  }, { tag: TAG });
}

/** Add `amount` micro-units of `currency` to `peer`'s money `direction` on `day` (federation phase A.3). */
export async function addMoneyUse(
  storage: Storage, a: { peer: string; day: string; direction: 'in' | 'out'; currency: string; amount: number },
): Promise<void> {
  if (a.amount <= 0) return;
  await updateRecord(storage, NS_USE, useMonthKey(a.day), parseMonth, cur => {
    const day = { ...(cur.days[a.day] ?? {}) };
    const row = { ...EMPTY, ...(day[a.peer] ?? {}) };
    const key = a.direction === 'in' ? 'money_in' : 'money_out';
    const money = { ...(row[key] ?? {}) };
    money[a.currency] = (money[a.currency] ?? 0) + a.amount;
    row[key] = money;
    day[a.peer] = row;
    return { days: { ...cur.days, [a.day]: day } };
  }, { tag: TAG });
}

/** Each other server's use on `day`, from this server's view. */
export async function useOnDay(storage: Storage, day: string): Promise<Record<string, UseDay>> {
  const rec = await storage.getMemory(NS_USE, useMonthKey(day));
  return parseMonth(rec?.value).days[day] ?? {};
}

/** What this server lent today to `peer`'s people, or to every other server's when `peer` is left out. */
export async function useInToday(storage: Storage, peer?: string): Promise<number> {
  const day = await useOnDay(storage, utcDayOf());
  if (peer !== undefined) return day[peer]?.in ?? 0;
  return Object.values(day).reduce((n, d) => n + (d.in ?? 0), 0);
}
