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
 *   and the used part stays out, owed to that server until the two settle. While the home has no valid
 *   receipt the hold stays out, and the home asks for the receipt later (open-calls.ts).
 *
 *   ON THE OTHER SERVER (withLentHold): the room the settlement ceiling leaves that home server today
 *   is asked first (settlement/ceiling.ts), and a hold past it is refused 429 before anything moves.
 *   The hold is lent to the member account as `federation_use_lent` and counted in the use counter
 *   (use-counter.ts); the call runs on the node's own paths, which charge the member account as any
 *   caller; what is left is taken back as `federation_use_unused` and off the counter. Every forwarded
 *   call of one person, with a hold or without, runs one at a time on the node, whichever process runs
 *   it (onAccount), so what is left is this call's alone.
 * @structure PACED_TOOLS · forwardSpentToday() · holdForForward() · settleForwardHold() · ACCOUNT_QUEUE_MAX ·
 *   returnLeftHold() · withLentHold()
 * @usage const hold = await holdForForward(deps, owner, tool, requestId, node);
 * @version-history
 *   v1.4.0 — 2027-01-02 — One call of an account at a time on the whole node: a lock between the processes around the
 *     queue of each (Core 2027-01 FED-52). A balance and its ledger line are written in one transaction.
 *   v1.3.0 — 2026-12-23 — At most ACCOUNT_QUEUE_MAX calls of one account wait, a call whose home waits no more is not
 *     run, and a hold a stop of the process left lent goes back (security review portion 46, F-479b0b1ee5).
 *     What comes back of an earlier day's hold is `federation_use_return_earlier`; a data package's read may
 *     charge money and carries no morsel hold (NO_HOLD_TOOLS; change-prover runs of portion 46).
 *   v1.2.0 — 2026-12-16 — A board post and reply pace from home too (federation phase B.1).
 *   v1.1.0 — 2026-12-16 — Every forwarded call of an account waits in its queue, one without a hold too, and the take-back
 *     takes what the account still holds when its first debit fails (change-prover run of phase A.2).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase A.2).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { settlementRoom, settlementRefusalMessage, withSettlementRoom } from '../../settlement/ceiling.js';
import { addUse, utcDayOf } from '../../federation-record/use-counter.js';
import { takeLock } from '../../ephemeral-claims.js';
import { logger } from '../../../utils/logger.js';
import { FORWARD_HOLD_MAX } from './wire.js';


/**
 * The forwarded tools whose run can pace the caller or charge them money: every one that reaches the metered
 * code (services/metered/settlement.ts). The home takes a charge for no other tool (open-calls.ts).
 */
export const PACED_TOOLS: ReadonlySet<string> = new Set([
  'aimeat_app_tool_invoke', 'aimeat_capabilities_invoke',
  // The rows of a data package bought by contract are paid per read (services/datapackage/contract-read.ts).
  'aimeat_datapackage_export',
  // A post or reply on a board paces the writer (federation phase B.1).
  'aimeat_board_post', 'aimeat_board_reply',
]);

/**
 * Of those, the ones that may charge money and carry no morsel hold. Most package reads are of a shared
 * package and use nothing, and the home cannot tell which: a hold of the balance made such a read fail at the
 * other server's ceiling, and left nothing for an app tool call beside it (change-prover run of portion 46).
 * A contract whose read paces in morsels is read on the server that holds the package, as before.
 */
const NO_HOLD_TOOLS: ReadonlySet<string> = new Set(['aimeat_datapackage_export']);

/** The person's own record that limits use on other servers: agent work and forwarded calls together. */
export const USE_BUDGET_KEY = 'federation.work.budget';

const startOfUtcDay = () => new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000).toISOString();

/**
 * What forwarded calls of the person `ownerGhii` hold or used today: today's holds less what came back of
 * them. What comes back of an earlier day's hold has a type of its own (settleForwardHold), so it does not
 * make today's limit larger.
 */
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
  if (!PACED_TOOLS.has(a.tool) || NO_HOLD_TOOLS.has(a.tool)) return 0;
  const { storage } = deps;
  return withSettlementRoom(async () => {
    const balance = (await storage.getGHII(a.ownerGhii))?.morselBalance ?? 0;
    const limit = await useBudgetOf(storage, a.ownerGhii);
    const room = limit === null ? FORWARD_HOLD_MAX : limit - (await a.workSpent()) - (await forwardSpentToday(storage, a.ownerGhii));
    const hold = Math.max(0, Math.min(FORWARD_HOLD_MAX, balance, room));
    if (hold <= 0) return 0;
    const held = await moveWithLine(storage, { gaii: a.ownerGhii, type: 'federation_use_hold', amount: -hold, counterpartyGaii: a.node, trackingCode: a.requestId });
    return held ? hold : 0;
  });
}

/**
 * Move `amount` (negative: a debit) on a balance together with its ledger line: a stop of the process
 * between the two left morsels that no line named, and the day's sums and the repair of a stopped call read
 * the lines. False when the balance holds less, or there is no such account.
 */
function moveWithLine(storage: Storage, t: { gaii: string; type: string; amount: number; counterpartyGaii: string; trackingCode: string }): Promise<boolean> {
  return storage.transaction(async () => {
    if (!await (t.amount < 0 ? storage.debitBalance(t.gaii, -t.amount) : storage.creditBalance(t.gaii, t.amount))) return false;
    await storage.addTransaction({ id: `tx-${randomUUID()}`, ...t, timestamp: new Date().toISOString() });
    return true;
  }, { againOnDeadlock: true });
}

/** Give back what the call did not use, and count what it used as owed to `node`. */
export async function settleForwardHold(
  deps: { storage: Storage },
  a: {
    ownerGhii: string; node: string; requestId: string; hold: number; paced: number | null;
    /** The UTC day the call left, for a call settled later; today when left out. */
    day?: string;
  },
): Promise<void> {
  if (a.hold <= 0) return;
  const { storage } = deps;
  const used = a.paced === null ? 0 : Math.max(0, Math.min(a.hold, Math.trunc(a.paced)));
  const back = a.hold - used;
  try {
    if (back > 0) {
      await moveWithLine(storage, {
        gaii: a.ownerGhii, type: a.day && a.day !== utcDayOf() ? 'federation_use_return_earlier' : 'federation_use_return', amount: back,
        counterpartyGaii: a.node, trackingCode: a.requestId,
      });
    }
    if (used > 0) await addUse(storage, { peer: a.node, day: a.day ?? utcDayOf(), direction: 'out', morsels: used, calls: 1 });
  } catch (err) {
    logger.error('A forwarded call\'s hold could not be settled', { node: a.node, requestId: a.requestId, error: (err as Error).message });
  }
}

/** One person's calls at a time in this process, in the order they came. */
// process-local: nothing breaks: the queue orders and counts the calls that wait in this process, and the lock onAccount takes in each one's turn keeps one call of the account at a time on the node. ACCOUNT_QUEUE_MAX holds for each process, whose memory it protects.
const accountQueues = new Map<string, { tail: Promise<unknown>; size: number }>();
function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const queue = accountQueues.get(key) ?? { tail: Promise.resolve(), size: 0 };
  accountQueues.set(key, queue);
  queue.size++;
  const run = queue.tail.then(fn, fn);
  queue.tail = run.then(() => undefined, () => undefined).then(() => { if (--queue.size === 0) accountQueues.delete(key); });
  return run;
}

/** How long the lock of an account stands when its process stopped; while the call runs it is renewed. */
const ACCOUNT_STANDS_MS = 30_000;
/** How long a turn is waited for when nobody says: as long as a home waits for a call. */
const ACCOUNT_WAITS_MS = 15_000;

/**
 * Run `fn` alone among every call of the member account, in this process and the others: in its turn, with
 * the account's lock. Null, with nothing run, when the lock was not free before `until` (epoch ms).
 */
function onAccount<T>(accountGhii: string, until: number | undefined, fn: () => Promise<T>): Promise<T | null> {
  return oneAtATime(accountGhii, async () => {
    const waitMs = until === undefined ? ACCOUNT_WAITS_MS : Math.max(0, until - Date.now());
    const lock = await takeLock('federation-member-act', accountGhii, { standMs: ACCOUNT_STANDS_MS, waitMs, renew: true });
    if (!lock) return null;
    try {
      return await fn();
    } finally {
      // What the call did stands. A lock that could not be released ends by itself (ACCOUNT_STANDS_MS).
      await lock.release().catch((err: unknown) => logger.warn('The lock of a member account was not released and ends by itself', { error: String(err) }));
    }
  });
}

/**
 * The most calls of one account that run or wait at once. A home waits 15 seconds for a call, so a longer
 * queue would only hold calls nobody waits for any more; each one keeps its input in memory.
 */
export const ACCOUNT_QUEUE_MAX = 32;

/**
 * Take `left` back off the account, with its ledger line; what was taken. When something outside the queue
 * spent from the account meanwhile (the person signed in there themselves), take what it still holds of it,
 * never more.
 */
async function takeBack(storage: Storage, a: { accountGhii: string; home: string; requestId: string }, left: number): Promise<number> {
  const take = (n: number) => moveWithLine(storage, { gaii: a.accountGhii, type: 'federation_use_unused', amount: -n, counterpartyGaii: a.home, trackingCode: a.requestId });
  if (left <= 0) return 0;
  if (await take(left)) return left;
  const still = Math.min(left, Math.max(0, (await storage.getGHII(a.accountGhii))?.morselBalance ?? 0));
  return still > 0 && await take(still) ? still : 0;
}

/** What a call used, once `left` of its hold was taken back off the account and off the counter for its home. */
async function takeLeftBack(
  storage: Storage, a: { accountGhii: string; home: string; hold: number; requestId: string; day: string }, left: number,
): Promise<number> {
  const taken = await takeBack(storage, a, left);
  const paced = a.hold - taken;
  // A call counts when it used something, as the home counts it from the receipt.
  await addUse(storage, { peer: a.home, day: a.day, direction: 'in', morsels: -taken, calls: paced > 0 ? 1 : 0 });
  return paced;
}

/**
 * Give back what a call that a stop of the process cut off left of its hold (act-ledger.ts). A member
 * account holds no morsels of its own, so what it still has is the loan's. Answers what the call used, or
 * null when another call of the account kept it busy and nothing was given back.
 */
export async function returnLeftHold(
  storage: Storage, a: { accountGhii: string; home: string; hold: number; requestId: string; day: string },
): Promise<number | null> {
  if (a.hold <= 0) return 0;
  return onAccount(a.accountGhii, undefined, async () => {
    if (!await storage.findTransactionByTrackingCode(a.accountGhii, a.requestId, 'federation_use_lent')) return 0;
    const back = await storage.findTransactionByTrackingCode(a.accountGhii, a.requestId, 'federation_use_unused');
    return back ? a.hold + back.amount : takeLeftBack(storage, a, a.hold);
  });
}

export type LentRefusal = {
  refused: true; message: string;
} & ({ status: 429; code: 'QUOTA_EXCEEDED' | 'TOO_MANY_CALLS' } | { status: 504; code: 'CALL_EXPIRED' });

/**
 * Run `call` for the member account `accountGhii` of a person of `home`, with `hold` morsels of
 * theirs lent for it. Answers what the call used beside its result, or a refusal when the ceiling
 * leaves no room for the hold, too many calls of the account wait already, or its turn came after
 * `deadline` (epoch ms), when its home waits for it no more. With no hold, `call` runs as it is.
 */
export async function withLentHold<T>(
  deps: { config: AimeatConfig; storage: Storage },
  a: { accountGhii: string; home: string; hold: number; requestId: string; deadline?: number },
  call: () => Promise<T>,
): Promise<{ refused: false; result: T; paced: number } | LentRefusal> {
  const { storage, config } = deps;
  if ((accountQueues.get(a.accountGhii)?.size ?? 0) >= ACCOUNT_QUEUE_MAX) {
    return { refused: true, status: 429, code: 'TOO_MANY_CALLS', message: `${ACCOUNT_QUEUE_MAX} calls of this person already wait at ${config.nodeId}. Nothing ran; call again when some of them have been answered.` };
  }
  // Every forwarded call of the account waits its turn, a call without a hold too: run beside a lent
  // call, it would spend that call's hold (change-prover run of phase A.2).
  const late = (): LentRefusal => ({
    refused: true, status: 504, code: 'CALL_EXPIRED', message: `The call waited at ${config.nodeId} longer than its home waits for an answer, so it was not run. Call again.`,
  });
  return await onAccount(a.accountGhii, a.deadline, async () => {
    if (a.deadline !== undefined && Date.now() > a.deadline) return late();
    if (a.hold <= 0) return { refused: false as const, result: await call(), paced: 0 };
    const day = utcDayOf();
    const lent = await withSettlementRoom(async (): Promise<LentRefusal | null> => {
      const room = await settlementRoom(config, storage, a.home, a.hold);
      if (!room.ok) return { refused: true, status: 429, code: 'QUOTA_EXCEEDED', message: settlementRefusalMessage(room, a.hold) };
      await addUse(storage, { peer: a.home, day, direction: 'in', morsels: a.hold });
      if (!await moveWithLine(storage, { gaii: a.accountGhii, type: 'federation_use_lent', amount: a.hold, counterpartyGaii: a.home, trackingCode: a.requestId })) {
        await addUse(storage, { peer: a.home, day, direction: 'in', morsels: -a.hold });
        throw new Error('The member account could not be credited the hold');
      }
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
      paced = await takeLeftBack(storage, { ...a, day }, Math.max(0, Math.min(a.hold, after - (before - a.hold))));
    }
    return { refused: false as const, result, paced };
  }) ?? late();
}
