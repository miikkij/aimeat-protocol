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
 *   AT HOME (reserveMoneyRoom, settleMoneyRoom). Before the call leaves, the person's limit
 *   (`federation.work.budget`, `money_per_day: { EUR: <micro-units> }`) less what their tally
 *   (`federation.work.money.<day>`, under their account, kept two days) already holds gives the room per
 *   currency, and the whole room is added to the tally at once, so a second call at the same moment
 *   finds none; a currency the limit does not name has none set. When the receipt comes, the tally
 *   keeps what was charged and gives back the rest of the room, and each charge goes to the server's
 *   counter (use-counter.ts). What the receipt may charge is held to the room the call carried, and while
 *   there is no valid receipt the room stays taken until the home has asked for it (open-calls.ts).
 *
 *   Both servers write each charge as one usage row of the surface `federation` with the unit `money`
 *   and the charge's tracking code, which the money statement of the daily settlement lists
 *   (work/settlement.ts moneyRows).
 * @structure MoneyCharge · MoneyRoom · withMemberMoney() · memberMoneyRefusal() · noteMemberMoney() · noteMemberUse() · unnoteMemberMoney() ·
 *   reserveMoneyRoom() · settleMoneyRoom()
 * @usage const out = await withMemberMoney(account, home, requestId, room, () => run());
 * @version-history
 *   2026-12-24 — `noMoney`: a home computer's call in the person's account charges no money.
 *   v1.4.0 — 2026-12-23 — settleMoneyRoom takes the day the room was reserved on (security review portion 46, F-e8f42fc428).
 *   v1.3.0 — 2026-12-22 — isForwardedCall: the agent's daily purchase limit on a contract call does not ask a
 *     forwarded call, whose limit is the room its home sends (security review portion 36, F-987ece5bd2).
 *   v1.2.0 — 2026-12-16 — The collector also notes the offerings the call used (noteMemberUse), for use-from.ts (phase A.4).
 *   v1.1.0 — 2026-12-16 — The collector is the relay agent's, not the account's; a refunded charge leaves it; the home
 *     reserves the room before the call leaves and settles it on the receipt (change-prover run of phase A.3).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase A.3).
 */
import type { Storage } from '../../../storage/interface.js';
import { updateRecord } from '../../record-cas.js';
import { addMoneyUse, utcDayOf } from '../../federation-record/use-counter.js';
import { USE_BUDGET_KEY } from './pacing.js';

/** One charge in money: its tracking code, the amount in micro-units and the currency. */
export interface MoneyCharge { id: string; amount: number; currency: string }
/** What the person's limit leaves per currency, in micro-units. */
export type MoneyRoom = Record<string, number>;

interface Collector {
  home: string; requestId: string; room: MoneyRoom | null; charges: MoneyCharge[];
  /** A home computer's call: it charges no money at all. */
  noMoney: boolean;
  /** The offerings the call used, for the provider's view of where its users came from (use-from.ts, phase A.4). */
  uses: Array<{ provider: string; coordinate: string }>;
}

/**
 * The forwarded call that runs now, by the relay agent it runs as: an agent only a forwarded call
 * signs in as (relay-agent.ts), so a charge the person makes on this server themselves, as the member
 * account, never lands here (change-prover run of phase A.3).
 */
// process-local: the collector lives for one call that runs in this process; the money chokepoint that asks it runs in the same process (the call is dispatched in process, services/node/invoke.ts).
const open = new Map<string, Collector>();

/** Run `call` with a collector open for `accountGhii`; answers its result and the charges it booked. */
export async function withMemberMoney<T>(
  a: { relayGaii: string; home: string; requestId: string; room: MoneyRoom | null; noMoney?: boolean }, call: () => Promise<T>,
): Promise<{ result: T; charges: MoneyCharge[]; uses: Collector['uses'] }> {
  const c: Collector = { home: a.home, requestId: a.requestId, room: a.room, charges: [], uses: [], noMoney: a.noMoney === true };
  open.set(a.relayGaii, c);
  try {
    return { result: await call(), charges: c.charges, uses: c.uses };
  } finally {
    if (open.get(a.relayGaii) === c) open.delete(a.relayGaii);
  }
}

/** Is `caller` running a forwarded call now? Its person's limits are the home server's to hold, and the call carries them. */
export function isForwardedCall(caller: string): boolean {
  return open.has(caller);
}

/** Why a charge of `amount` `currency` to `caller` is past its person's room at home, or null. */
export function memberMoneyRefusal(caller: string, amount: number, currency: string): string | null {
  const c = open.get(caller);
  if (c?.noMoney && amount > 0) return 'home_computer_no_money';
  if (!c || !c.room || c.room[currency] === undefined) return null;
  const used = c.charges.filter(x => x.currency === currency).reduce((n, x) => n + x.amount, 0);
  return used + amount > c.room[currency]! ? 'home_money_limit' : null;
}

/** Note a charge booked for `caller`; answers the home server when it was a forwarded call's. */
export function noteMemberMoney(caller: string, charge: MoneyCharge): string | null {
  const c = open.get(caller);
  if (!c) return null;
  c.charges.push(charge);
  return c.home;
}

/** Note an offering of `provider` the forwarded call of `caller` used (federation phase A.4). */
export function noteMemberUse(caller: string, provider: string, coordinate: string): void {
  open.get(caller)?.uses.push({ provider, coordinate });
}

/** A charge the call refunded leaves the receipt: it is not owed (change-prover run of phase A.3). */
export function unnoteMemberMoney(caller: string, id: string): void {
  const c = open.get(caller);
  if (!c) return;
  const i = c.charges.findIndex(x => x.id === id);
  if (i >= 0) c.charges.splice(i, 1);
}

const tallyKey = (day: string) => `federation.work.money.${day}`;
const parseTally = (v: unknown): MoneyRoom => (v && typeof v === 'object' ? { ...(v as MoneyRoom) } : {});

/** The person's money limit, per currency it names; null when they set none. */
async function moneyLimitOf(storage: Storage, ownerGhii: string): Promise<MoneyRoom | null> {
  const limit = ((await storage.getMemory(ownerGhii, USE_BUDGET_KEY))?.value as { money_per_day?: unknown } | undefined)?.money_per_day;
  if (!limit || typeof limit !== 'object') return null;
  const out: MoneyRoom = {};
  for (const [currency, n] of Object.entries(limit as Record<string, unknown>)) {
    if (/^[A-Z]{3}$/.test(currency) && typeof n === 'number' && Number.isInteger(n) && n >= 0) out[currency] = n;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Reserve the room the person's money limit leaves today: answered per currency, and added to their
 * tally in the same write, so a second call at the same moment finds it taken. Null when they set none.
 */
export async function reserveMoneyRoom(storage: Storage, ownerGhii: string): Promise<MoneyRoom | null> {
  const limit = await moneyLimitOf(storage, ownerGhii);
  if (!limit) return null;
  let room: MoneyRoom = {};
  await updateRecord(storage, ownerGhii, tallyKey(utcDayOf()), parseTally, cur => {
    room = {};
    const next = { ...cur };
    for (const [currency, n] of Object.entries(limit)) {
      room[currency] = Math.max(0, n - (cur[currency] ?? 0));
      next[currency] = (cur[currency] ?? 0) + room[currency]!;
    }
    return next;
  }, { tag: 'federation-money-tally', ttlHours: 48 });
  return room;
}

/**
 * Settle a reservation on the receipt: the tally keeps what was charged and gives back the rest of
 * `room` (all of it when `charges` is null: the call did not run); each charge goes to the counter for
 * `node`. `day` is the UTC day the room was reserved on.
 */
export async function settleMoneyRoom(
  storage: Storage, ownerGhii: string, node: string, room: MoneyRoom | null, charges: readonly MoneyCharge[] | null,
  day: string = utcDayOf(),
): Promise<void> {
  const charged: MoneyRoom = {};
  for (const c of charges ?? []) charged[c.currency] = (charged[c.currency] ?? 0) + c.amount;
  // What goes on the tally beyond the reservation: a charge in a currency the limit does not name.
  const delta: MoneyRoom = {};
  for (const c of new Set([...Object.keys(room ?? {}), ...Object.keys(charged)])) {
    const d = (charged[c] ?? 0) - (room?.[c] ?? 0);
    if (d !== 0) delta[c] = d;
  }
  if (Object.keys(delta).length) {
    await updateRecord(storage, ownerGhii, tallyKey(day), parseTally, cur => {
      const next = { ...cur };
      for (const [c, d] of Object.entries(delta)) next[c] = Math.max(0, (cur[c] ?? 0) + d);
      return next;
    }, { tag: 'federation-money-tally', ttlHours: 48 });
  }
  for (const c of charges ?? []) await addMoneyUse(storage, { peer: node, day, direction: 'out', currency: c.currency, amount: c.amount });
}
