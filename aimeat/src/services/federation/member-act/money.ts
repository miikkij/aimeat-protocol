/**
 * @file src/services/federation/member-act/money.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Money that a forwarded call is charged on another server (federation phase A.3). A
 *   member account holds no money of its own, and its person is billed at home. Money between servers
 *   is a signed statement, not a transfer (decision of 2026-12-15, Core FED-50).
 *
 *   ON THE SERVER THAT RUNS THE CALL (withMemberMoney). The call of a member account opens a collector
 *   for its account while it runs; every forwarded call of one account runs one at a time (pacing.ts),
 *   so the collector is that call's alone. The money chokepoint (metered/settlement.ts settleMoney)
 *   asks the collector before it charges (memberMoneyRefusal): the call carries the room the person's
 *   day limit leaves at home (`money_room`, per currency), and a charge past it is refused before
 *   anything is booked. A charge it books is noted (noteMemberMoney), and its payable entry names the
 *   home server (`billedVia`), so this server's seller invoices the home server's operator on the
 *   statement instead of the member account. The receipt signs the charges (`money`).
 *
 *   AT HOME (moneyRoomOf, recordMoneyOut). Before the call leaves, the person's limit
 *   (`federation.work.budget`, `money_per_day: { EUR: <micro-units> }`) less what they were charged
 *   today gives the room per currency; a currency the limit does not name has none set. When the
 *   receipt comes, each charge is added to the person's own tally (`federation.work.money.<day>`, under
 *   their account, kept two days) and to the server's counter (use-counter.ts).
 *
 *   Both servers write each charge as one usage row of the surface `federation` with the unit `money`
 *   and the charge's tracking code, which the money statement of the daily settlement lists
 *   (work/settlement.ts moneyRows).
 * @structure MoneyCharge · MoneyRoom · withMemberMoney() · memberMoneyRefusal() · noteMemberMoney() · moneyRoomOf() · recordMoneyOut()
 * @usage const out = await withMemberMoney(account, home, requestId, room, () => run());
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase A.3).
 */
import type { Storage } from '../../../storage/interface.js';
import { updateRecord } from '../../record-cas.js';
import { addMoneyUse, utcDayOf } from './use-counter.js';
import { USE_BUDGET_KEY } from './pacing.js';

/** One charge in money: its tracking code, the amount in micro-units and the currency. */
export interface MoneyCharge { id: string; amount: number; currency: string }
/** What the person's limit leaves per currency, in micro-units. */
export type MoneyRoom = Record<string, number>;

interface Collector { home: string; requestId: string; room: MoneyRoom | null; charges: MoneyCharge[] }

/** The member account's call that runs now, by the account's GHII. */
// process-local: the collector lives for one call that runs in this process; the money chokepoint that asks it runs in the same process (the call is dispatched in process, services/node/invoke.ts).
const open = new Map<string, Collector>();

/** Run `call` with a collector open for `accountGhii`; answers its result and the charges it booked. */
export async function withMemberMoney<T>(
  a: { accountGhii: string; home: string; requestId: string; room: MoneyRoom | null }, call: () => Promise<T>,
): Promise<{ result: T; charges: MoneyCharge[] }> {
  const c: Collector = { home: a.home, requestId: a.requestId, room: a.room, charges: [] };
  open.set(a.accountGhii, c);
  try {
    return { result: await call(), charges: c.charges };
  } finally {
    if (open.get(a.accountGhii) === c) open.delete(a.accountGhii);
  }
}

/** Why a charge of `amount` `currency` to `consumerGhii` is past its person's room at home, or null. */
export function memberMoneyRefusal(consumerGhii: string, amount: number, currency: string): string | null {
  const c = open.get(consumerGhii);
  if (!c || !c.room || c.room[currency] === undefined) return null;
  const used = c.charges.filter(x => x.currency === currency).reduce((n, x) => n + x.amount, 0);
  return used + amount > c.room[currency]! ? 'home_money_limit' : null;
}

/** Note a charge booked for `consumerGhii`; answers the home server when it was a forwarded call's. */
export function noteMemberMoney(consumerGhii: string, charge: MoneyCharge): string | null {
  const c = open.get(consumerGhii);
  if (!c) return null;
  c.charges.push(charge);
  return c.home;
}

const tallyKey = (day: string) => `federation.work.money.${day}`;
const parseTally = (v: unknown): MoneyRoom => (v && typeof v === 'object' ? { ...(v as MoneyRoom) } : {});

/** The room the person's money limit leaves today, per currency it names; null when they set none. */
export async function moneyRoomOf(storage: Storage, ownerGhii: string): Promise<MoneyRoom | null> {
  const limit = ((await storage.getMemory(ownerGhii, USE_BUDGET_KEY))?.value as { money_per_day?: unknown } | undefined)?.money_per_day;
  if (!limit || typeof limit !== 'object') return null;
  const spent = parseTally((await storage.getMemory(ownerGhii, tallyKey(utcDayOf())))?.value);
  const room: MoneyRoom = {};
  for (const [currency, n] of Object.entries(limit as Record<string, unknown>)) {
    if (/^[A-Z]{3}$/.test(currency) && typeof n === 'number' && Number.isInteger(n) && n >= 0) room[currency] = Math.max(0, n - (spent[currency] ?? 0));
  }
  return Object.keys(room).length ? room : null;
}

/** Add the charges a receipt signed to the person's tally and to the counter for `node`. */
export async function recordMoneyOut(storage: Storage, ownerGhii: string, node: string, charges: readonly MoneyCharge[]): Promise<void> {
  if (!charges.length) return;
  const day = utcDayOf();
  await updateRecord(storage, ownerGhii, tallyKey(day), parseTally, cur => {
    const next = { ...cur };
    for (const c of charges) next[c.currency] = (next[c.currency] ?? 0) + c.amount;
    return next;
  }, { tag: 'federation-money-tally', ttlHours: 48 });
  for (const c of charges) await addMoneyUse(storage, { peer: node, day, direction: 'out', currency: c.currency, amount: c.amount });
}
