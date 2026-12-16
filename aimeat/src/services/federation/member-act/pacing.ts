/**
 * @file src/services/federation/member-act/pacing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pacing of a forwarded call that paces: an app tool's toll, a capability's pacing
 *   (federation phase A.2). A member account holds no morsels of its own (its balance stays at home,
 *   member-account/account.ts), so a call that paces on the other server is paid from the person's
 *   home balance.
 *
 *   AT HOME, before the call leaves (holdForForward): the person's day limit for use on other servers
 *   (`federation.work.budget`, shared with agent work) and their balance decide how much is held, at
 *   most FORWARD_HOLD_MAX. The hold leaves the balance as `federation_use_hold` and travels in the
 *   signed call as `pacing_hold`. When the answer comes (settleForwardHold), the receipt the other
 *   server signed says what the call used (`paced`); the rest comes back as `federation_use_return`,
 *   and the used part stays out, owed to that server until the two settle. With no valid receipt the
 *   whole hold comes back, and the two servers' counters differ by that call when they settle.
 *
 *   ON THE OTHER SERVER (withLentHold): the room the settlement ceiling leaves that home server today
 *   is asked first (settlement-ceiling.ts), and a hold past it is refused 429 before anything moves.
 *   The hold is lent to the member account as `federation_use_lent` and counted in the use counter
 *   (use-counter.ts); the call runs on the node's own paths, which charge the member account as any
 *   caller; what is left is taken back as `federation_use_unused` and off the counter. Every forwarded
 *   call of one person, with a hold or without, runs one at a time in this process, so what is left is
 *   this call's alone.
 * @structure PACED_TOOLS · forwardSpentToday() · holdForForward() · settleForwardHold() · withLentHold()
 * @usage const hold = await holdForForward(deps, owner, tool, requestId, node);
 * @version-history
 *   v1.2.0 — 2026-12-16 — A board post and reply pace from home too (federation phase B.1).
 *   v1.1.0 — 2026-12-16 — Every forwarded call of an account waits in its queue, one without a hold too, and the take-back
 *     takes what the account still holds when its first debit fails (change-prover run of phase A.2).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase A.2).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { settlementRoom, settlementRefusalMessage, withSettlementRoom } from '../../settlement-ceiling.js';
import { addUse, utcDayOf } from './use-counter.js';
import { logger } from '../../../utils/logger.js';
import { FORWARD_HOLD_MAX } from './wire.js';


/** The forwarded tools whose run can pace the caller. */
export const PACED_TOOLS: ReadonlySet<string> = new Set([
  'aimeat_app_tool_invoke', 'aimeat_capabilities_invoke',
  // A post or reply on a board paces the writer (federation phase B.1).
  'aimeat_board_post', 'aimeat_board_reply',
]);

/** The person's own record that limits use on other servers: agent work and forwarded calls together. */
export const USE_BUDGET_KEY = 'federation.work.budget';

const startOfUtcDay = () => new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000).toISOString();

/** What forwarded calls of the person `ownerGhii` hold or used today: their holds less what came back. */
export async function forwardSpentToday(storage: Storage, ownerGhii: string): Promise<number> {
  const sums = await storage.sumTransactionsByType(startOfUtcDay(), ownerGhii);
  const total = (type: string) => sums.find(s => s.type === type)?.total ?? 0;
  return Math.max(0, -(total('federation_use_hold') + total('federation_use_return')));
}

/** The person's day limit in morsels, or null when they set none. */
export async function useBudgetOf(storage: Storage, ownerGhii: string): Promise<number | null> {
  const limit = ((await storage.getMemory(ownerGhii, USE_BUDGET_KEY))?.value as { morsels_per_day?: unknown } | undefined)?.morsels_per_day;
  return typeof limit === 'number' && Number.isInteger(limit) && limit >= 0 ? limit : null;
}

/**
 * Hold what a forwarded call of `tool` may pace, from the person's balance; 0 when the tool does not
 * pace, or nothing is left to hold (the other server then answers what the call needs). `workSpent`
 * is what the person's agent work on other servers holds or spent today (work/requester.ts).
 */
export async function holdForForward(
  deps: { storage: Storage }, a: { ownerGhii: string; tool: string; requestId: string; node: string; workSpent: () => Promise<number> },
): Promise<number> {
  if (!PACED_TOOLS.has(a.tool)) return 0;
  const { storage } = deps;
  return withSettlementRoom(async () => {
    const balance = (await storage.getGHII(a.ownerGhii))?.morselBalance ?? 0;
    const limit = await useBudgetOf(storage, a.ownerGhii);
    const room = limit === null ? FORWARD_HOLD_MAX : limit - (await a.workSpent()) - (await forwardSpentToday(storage, a.ownerGhii));
    const hold = Math.max(0, Math.min(FORWARD_HOLD_MAX, balance, room));
    if (hold <= 0) return 0;
    if (!await storage.debitBalance(a.ownerGhii, hold)) return 0;
    await storage.addTransaction({
      id: `tx-${randomUUID()}`, gaii: a.ownerGhii, type: 'federation_use_hold', amount: -hold,
      counterpartyGaii: a.node, trackingCode: a.requestId, timestamp: new Date().toISOString(),
    });
    return hold;
  });
}

/** Give back what the call did not use, and count what it used as owed to `node`. */
export async function settleForwardHold(
  deps: { storage: Storage }, a: { ownerGhii: string; node: string; requestId: string; hold: number; paced: number | null },
): Promise<void> {
  if (a.hold <= 0) return;
  const { storage } = deps;
  const used = a.paced === null ? 0 : Math.max(0, Math.min(a.hold, Math.trunc(a.paced)));
  const back = a.hold - used;
  try {
    if (back > 0 && await storage.creditBalance(a.ownerGhii, back)) {
      await storage.addTransaction({
        id: `tx-${randomUUID()}`, gaii: a.ownerGhii, type: 'federation_use_return', amount: back,
        counterpartyGaii: a.node, trackingCode: a.requestId, timestamp: new Date().toISOString(),
      });
    }
    if (used > 0) await addUse(storage, { peer: a.node, day: utcDayOf(), direction: 'out', morsels: used, calls: 1 });
  } catch (err) {
    logger.error('A forwarded call\'s hold could not be settled', { node: a.node, requestId: a.requestId, error: (err as Error).message });
  }
}

/** One person's lent calls at a time in this process. */
// process-local: A second process has its own queue, so two forwarded calls of one person running in two processes at once can each see the other's lent hold in the member account's balance and give back the wrong remainder; what the person pays at home is still capped by each hold.
const accountQueues = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = accountQueues.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  accountQueues.set(key, tail);
  void tail.then(() => { if (accountQueues.get(key) === tail) accountQueues.delete(key); });
  return run;
}

/**
 * Take `left` back off the account; what was taken. When something outside the queue spent from the
 * account meanwhile (the person signed in there themselves), take what it still holds of it, never more.
 */
async function takeBack(storage: Storage, accountGhii: string, left: number): Promise<number> {
  if (left <= 0) return 0;
  if (await storage.debitBalance(accountGhii, left)) return left;
  const still = Math.min(left, Math.max(0, (await storage.getGHII(accountGhii))?.morselBalance ?? 0));
  return still > 0 && await storage.debitBalance(accountGhii, still) ? still : 0;
}

export type LentRefusal = { refused: true; status: 429; code: 'QUOTA_EXCEEDED'; message: string };

/**
 * Run `call` for the member account `accountGhii` of a person of `home`, with `hold` morsels of
 * theirs lent for it. Answers what the call used beside its result, or a refusal when the ceiling
 * leaves no room for the hold. With no hold, `call` runs as it is.
 */
export async function withLentHold<T>(
  deps: { config: AimeatConfig; storage: Storage }, a: { accountGhii: string; home: string; hold: number; requestId: string },
  call: () => Promise<T>,
): Promise<{ refused: false; result: T; paced: number } | LentRefusal> {
  const { storage, config } = deps;
  // Every forwarded call of the account waits its turn, a call without a hold too: run beside a lent
  // call, it would spend that call's hold (change-prover run of phase A.2).
  return oneAtATime(a.accountGhii, async () => {
    if (a.hold <= 0) return { refused: false as const, result: await call(), paced: 0 };
    const day = utcDayOf();
    const lent = await withSettlementRoom(async (): Promise<LentRefusal | null> => {
      const room = await settlementRoom(config, storage, a.home, a.hold);
      if (!room.ok) return { refused: true, status: 429, code: 'QUOTA_EXCEEDED', message: settlementRefusalMessage(room, a.hold) };
      await addUse(storage, { peer: a.home, day, direction: 'in', morsels: a.hold });
      if (!await storage.creditBalance(a.accountGhii, a.hold)) {
        await addUse(storage, { peer: a.home, day, direction: 'in', morsels: -a.hold });
        throw new Error('The member account could not be credited the hold');
      }
      await storage.addTransaction({
        id: `tx-${randomUUID()}`, gaii: a.accountGhii, type: 'federation_use_lent', amount: a.hold,
        counterpartyGaii: a.home, trackingCode: a.requestId, timestamp: new Date().toISOString(),
      });
      return null;
    });
    if (lent) return lent;
    const before = (await storage.getGHII(a.accountGhii))?.morselBalance ?? 0;
    let result: T;
    let paced: number;
    try {
      result = await call();
    } finally {
      // What the call left of the hold goes back off the account and off the counter, whatever happened.
      const after = (await storage.getGHII(a.accountGhii))?.morselBalance ?? 0;
      const left = await takeBack(storage, a.accountGhii, Math.max(0, Math.min(a.hold, after - (before - a.hold))));
      if (left > 0) {
        await storage.addTransaction({
          id: `tx-${randomUUID()}`, gaii: a.accountGhii, type: 'federation_use_unused', amount: -left,
          counterpartyGaii: a.home, trackingCode: a.requestId, timestamp: new Date().toISOString(),
        });
      }
      paced = a.hold - left;
      // A call counts when it used something, as the home counts it from the receipt.
      await addUse(storage, { peer: a.home, day, direction: 'in', morsels: -left, calls: paced > 0 ? 1 : 0 });
    }
    return { refused: false, result, paced };
  });
}
