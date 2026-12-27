/**
 * @file src/services/ai/budget-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's daily AI budget and an app's daily cap, counting the calls in flight.
 *
 *   assertWithinBudget (call-guards.ts) reads what is already recorded, and a call is recorded only
 *   when it has answered, so calls started side by side all saw the same spend and all ran (security
 *   review portion 31, F-f82774d1d0). Each call now holds its estimate while it runs, per account and
 *   per app (the app's one canonical name, app-id.ts), as an agent's cap does (ai/agent-keys.ts
 *   holdAgentCap). The rule is the agent cap's too: a call starts while today's spend and the calls
 *   in flight are under the limit, so one call alone may still pass it by its own cost, as before.
 *
 *   A DIRECT CALL IS REFUSED, UNATTENDED WORK WAITS. An estimate is at the most a call may cost, so a
 *   fan-out of 100 cheap calls can hold the whole budget and spend one per cent of it. A person or an
 *   app that asks gets the 402 at once and can ask again. A workflow step, a background job and a
 *   schedule's fire have nobody to ask again, so they run through `inBudgetTurn`: refused only
 *   because of calls in flight, the work waits for one to end and is made again from the start, on
 *   what is recorded by then. Money really spent refuses it as before.
 *
 *   A WAIT HOLDS NOTHING, AND ENDS WITH ITS WORK. The caller of `inBudgetTurn` takes its slot, its
 *   lock and its files inside `call`, so all of them are given back before the wait. `work.ended` is
 *   read from the store before a call that waited is sent, so nothing is sent for a run that was
 *   cancelled or timed out meanwhile, in this process or another.
 *
 *   WORK THAT CANNOT WAIT IS PLANNED BESIDE THE CALLS IN FLIGHT (`BudgetStanding.beside`, set by
 *   completion.ts `besideRunning`): a check made under a run's lock, a run a person asked for and waits
 *   on, and a loop that takes the owners in turn, where a long wait would stop everybody else. Such a call
 *   is measured against what is really spent today and what the other calls of its kind hold. What it costs
 *   is still held for the ordinary calls.
 *
 *   THESE CALLS WAIT FOR EACH OTHER, SHORTLY (`inBesideTurn`). One that has no room only beside others of
 *   its kind waits for them inside completeForOwner, holding nothing, in the order of the first refusals, at
 *   most BESIDE_WAIT_MS, and is then planned again on what is really spent. An account far from its limit
 *   never waits. When the time runs out the call GOES AHEAD: a check that nobody asked, or a paid first
 *   answer that is lost, costs the person more than the price of one call. Only a caller that has paid for
 *   nothing yet and can say so asks to be refused instead ("Run now").
 *
 *   HOW FAR THESE CALLS PASS THE LIMIT. Quick ones run one after another near the limit and pass it by at most
 *   the price of one. A call that goes ahead does not count the AHEAD_MAX dearest calls of its kind in flight,
 *   and counts the rest and the money really spent as any call does. So slow ones pass the limit by at most the
 *   price of 1 + AHEAD_MAX calls in all, however many start and for however long. Beyond that the refusal
 *   stands, and the caller does what it does when the budget is spent. A price is the estimate a call holds.
 *   What the ordinary calls in flight still cost comes on top, because these calls do not count them.
 * @structure BudgetStanding · budgetStandingOf · budgetStandingWith · BudgetHeldError · UnattendedWork · WorkEndedError ·
 *   mustGoOn · inBudgetTurn · BesideWork · inBesideTurn · holdBudget
 * @usage
 *   const held = holdBudget(plan.budget); try { … } finally { held.release(); }
 *   const r = await inBudgetTurn({ account: watchAccount(storage, payer), ended }, () => completeForOwner(…));
 * @version-history
 *   v1.5.0 — 2026-12-22 — budgetStandingWith: the standing on a day read again, for a call that others ended
 *     beside while it was planned (call-run.ts; security review portion 31, round 12).
 *   v1.4.0 — 2026-12-22 — The `beside` calls of an account count what each other hold and wait for each other
 *     shortly (`inBesideTurn`). Twelve of them at once spent nine times the budget (security review portion 31,
 *     rounds 6 and 7).
 *   v1.3.0 — 2026-12-22 — A wait ends with the work it is made for (`UnattendedWork.ended`), holds nothing,
 *     and a woken call that does not run always passes its turn on; `beside` for work that cannot wait
 *     (security review portion 31, round 5).
 *   v1.1.0 — 2026-12-22 — `inBudgetTurn`: work nobody waits on is not refused for calls still running. A
 *     fan-out of 100 branches lost one to a budget it had hardly used (security review portion 31).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, F-f82774d1d0).
 */
import { AiCompletionError } from '../ai-record/errors.js';
import { appQuotaFor, appSpentToday, canonicalAiAppId } from './app-id.js';
import { logger } from '../../utils/logger.js';
import type { AccountWatch } from './account-watch.js';
import type { UsageRecord } from './usage-record.js';

/** Where the owner's daily budget, and the app's cap, stood when a call was planned, and what the
 *  call holds against both while it runs. */
export interface BudgetStanding {
  account: string;
  spentUsd: number;
  capUsd: number;
  holdUsd: number;
  app?: { id: string; name: string; spentUsd: number; capUsd: number };
  /** Measured against what is really spent and what the other `beside` calls hold: work that cannot wait. */
  beside?: true;
  /** A `beside` call whose wait for the others ran out: it leaves the dearest of them out (inFlight). */
  ahead?: true;
}

// process-local: the estimates of an account's calls in flight, held per process as the node-key and
// agent-cap holds are (services/ai/node-key-hold.ts); a second process does not see this one's calls.
const heldUsd = new Map<string, number>();
// process-local: the holds in heldUsd that the calls planned beside the others took (`beside`), one entry each, per process as heldUsd is.
const besideHolds = new Map<string, Set<{ usd: number }>>();

/** How many of the calls in flight a call that goes `ahead` does not count. */
const AHEAD_MAX = 3;

/** What one more call must count as held: every call in flight, for a `beside` call only the others of its
 *  kind, and for one that goes `ahead` those without the AHEAD_MAX dearest. */
function inFlight(s: BudgetStanding, key: string): number {
  if (!s.beside) return heldUsd.get(key) ?? 0;
  const holds = [...besideHolds.get(key) ?? []].map(h => h.usd).sort((a, b) => b - a);
  return holds.slice(s.ahead ? AHEAD_MAX : 0).reduce((sum, usd) => sum + usd, 0);
}

const appKey = (account: string, id: string): string => `${account}\n${id}`;

/** The standing of one planned call, from the usage and settings the plan already read. */
export function budgetStandingOf(
  account: string, usage: UsageRecord, prefs: Record<string, unknown>, dailyBudgetUsd: number, appId: string | undefined, holdUsd: number,
  beside: boolean | 'ahead' = false,
): BudgetStanding {
  const id = canonicalAiAppId(appId, account);
  return {
    account, spentUsd: usage.total_cost_usd, capUsd: dailyBudgetUsd, holdUsd,
    ...(appId && id ? { app: {
      id, name: appId, spentUsd: appSpentToday(usage.per_app, appId, account),
      capUsd: appQuotaFor(prefs.app_quotas as Record<string, { daily_usd?: number }> | undefined, appId, account, dailyBudgetUsd),
    } } : {}),
    ...(beside ? { beside: true as const } : {}), ...(beside === 'ahead' ? { ahead: true as const } : {}),
  };
}

/** The same standing on the day's record as it is now. */
export const budgetStandingWith = (s: BudgetStanding, usage: UsageRecord): BudgetStanding => ({
  ...s, spentUsd: usage.total_cost_usd,
  ...(s.app ? { app: { ...s.app, spentUsd: appSpentToday(usage.per_app, s.app.name, s.account) } } : {}),
});

const hit = (what: string, spent: number, held: number, cap: number): string =>
  `${what} hit ($${spent.toFixed(4)} spent and $${held.toFixed(4)} held by calls still running / $${cap}). `
  + 'Wait for the running calls to finish, or raise it in Settings.';

function add(held: Map<string, number>, key: string, usd: number): void {
  const left = (held.get(key) ?? 0) + usd;
  if (left > 1e-12) held.set(key, left); else held.delete(key);
}

/** A refusal that the calls in flight cause, not the money spent: it ends when they do. */
export class BudgetHeldError extends AiCompletionError {
  constructor(code: string, message: string, readonly standing: BudgetStanding) { super(code, 402, message); }
}

/** Is there room for one more call beside those in flight, with the spend `s` was planned on? */
function hasRoom(s: BudgetStanding): boolean {
  return s.spentUsd + inFlight(s, s.account) < s.capUsd
    && (!s.app || s.app.spentUsd + inFlight(s, appKey(s.account, s.app.id)) < s.app.capUsd);
}

/** What a woken call has: the right to run now, or the duty to wake the next one. */
interface Turn { account: string; pass: number }
interface Waiter { ticket: number; standing: BudgetStanding; wake: (turn: Turn) => void }

// process-local: the calls that wait for a hold of this process to end (inBudgetTurn), per account in
// the order they came. A hold is this process's own, so nothing outside it could wake them. `lastPass`
// numbers the latest wake of the account.
const waiting = new Map<string, { list: Waiter[]; lastPass: number }>();
// process-local: orders the waits and the wakes above among themselves, and means nothing outside this process.
let serial = 0;

/** Wake the first waiting call of the account that has room now. One at a time: the hold it takes, or
 *  passing its turn on, wakes the next. */
function wakeNext(account: string): void {
  const queue = waiting.get(account);
  const at = queue ? queue.list.findIndex(w => hasRoom(w.standing)) : -1;
  if (!queue || at < 0) return;
  const [next] = queue.list.splice(at, 1);
  queue.lastPass = ++serial;
  if (!queue.list.length) waiting.delete(account);
  next.wake({ account, pass: queue.lastPass });
}

/** The work an unattended call is made for: who pays, and what ends the wait. */
export interface UnattendedWork {
  /** The payer's account: erased meanwhile, the wait ends with ACCOUNT_GONE (account-watch.ts). */
  account: AccountWatch;
  /** Has the work ended, for any reason and in any process? Reads the stored state. Asked before a
   *  call that waited is sent, and every fifteen seconds while it waits. */
  ended: () => Promise<boolean>;
  /** Ends the wait at once, with the refusal the call got. */
  signal?: AbortSignal;
  /** The call must wait: a job writes that it does. */
  onWait?: (why: BudgetHeldError) => Promise<void>;
}

/** The code of a call that was not sent, because the work it was made for ended while it waited. */
export const WORK_ENDED = 'WORK_ENDED';
export class WorkEndedError extends AiCompletionError {
  constructor() { super(WORK_ENDED, 409, 'The work this call was made for ended while the call waited for the daily AI budget, so it was not sent.'); }
}

/** How long unattended work waits for the calls in flight before their refusal stands. */
const TURN_WAIT_MS = 10 * 60_000;
/** How often a waiting call asks whether its work and its account are still there. */
const LOOK_MS = 15_000;
/**
 * How long a `beside` call waits for the others of its kind. It may hold a run's lock (a check) or be one
 * turn of a loop over every account (the watchdog, the monthly answer test), so a cancel of that run, or the
 * next account, waits as long. Fifteen seconds lets the quick calls end, a check answers in a few seconds,
 * and is less than one slow model answer already takes in the same place.
 */
const BESIDE_WAIT_MS = 15_000;

/** A failed read ends nothing: the work is taken to go on, and is asked again. */
async function hasEnded(work: UnattendedWork): Promise<boolean> {
  try { return await work.ended(); } catch (err) {
    logger.warn('[ai] whether the work of a waiting call has ended could not be read; it goes on', { error: String(err) });
    return false;
  }
}

/** Before one more call is sent for unattended work: throws ACCOUNT_GONE or WORK_ENDED when nothing waits for it. */
export async function mustGoOn(work: UnattendedWork): Promise<void> {
  await work.account.mustBeThere();
  if (await hasEnded(work)) throw new WorkEndedError();
}

/** Wait until there may be room for `s` ('go', with the turn of a woken call), the work or its account
 *  has ended ('go' too: the caller asks), or the signal or the time ends the wait ('stop'). */
function roomFor(s: BudgetStanding, ticket: number, leftMs: number, lookMs: number, work: UnattendedWork): Promise<{ stop: boolean; turn: Turn | null }> {
  if (work.signal?.aborted) return Promise.resolve({ stop: true, turn: null });
  // A call ended between the refusal and here.
  if (hasRoom(s)) return Promise.resolve({ stop: false, turn: null });
  if (leftMs <= 0) return Promise.resolve({ stop: true, turn: null });
  return new Promise(resolve => {
    const queue = waiting.get(s.account) ?? { list: [], lastPass: 0 };
    waiting.set(s.account, queue);
    const end = (stop: boolean, turn: Turn | null): void => {
      clearTimeout(timer);
      clearInterval(look);
      work.signal?.removeEventListener('abort', abort);
      resolve({ stop, turn });
    };
    const leave = (stop: boolean): void => {
      const mine = waiting.get(s.account);
      const at = mine?.list.indexOf(entry) ?? -1;
      // Woken at the same moment: that ended the wait.
      if (!mine || at < 0) return;
      mine.list.splice(at, 1);
      if (!mine.list.length) waiting.delete(s.account);
      end(stop, null);
    };
    const entry: Waiter = { ticket, standing: s, wake: turn => end(false, turn) };
    const abort = (): void => leave(true);
    const timer = setTimeout(() => leave(true), leftMs);
    timer.unref();
    // process-local: one timer for each call that waits in this process; it asks the store, and ends with the wait.
    const look = setInterval(() => {
      void (async () => { if (await work.account.gone() || await hasEnded(work)) leave(false); })();
    }, lookMs);
    look.unref();
    work.signal?.addEventListener('abort', abort, { once: true });
    // In the order of the first refusal, so a call that was woken and refused again keeps its place.
    const before = queue.list.findIndex(w => w.ticket > ticket);
    queue.list.splice(before < 0 ? queue.list.length : before, 0, entry);
  });
}

/**
 * Do work of one AI call that nobody waits on. Refused only because the account's calls in flight hold
 * the rest of the daily budget or of the app's cap, `call` is made again when one of them ends. It plans
 * and sends one call, so a repeat reads the spend anew and nothing was sent before it; whatever it
 * holds (a slot, a file) it takes and gives back itself, so the wait holds nothing.
 *
 * A woken call that takes no hold wakes the next one when it ends, whatever the reason, so a call that
 * can run never sleeps behind one that cannot. `call` gets `passTurn` for the same when it must first
 * wait for something else.
 */
export async function inBudgetTurn<T>(work: UnattendedWork, call: (passTurn: () => void) => Promise<T>, waitMs = TURN_WAIT_MS): Promise<T> {
  const ticket = ++serial;
  let waitedMs = 0;
  let turn: Turn | null = null;
  const passTurn = (): void => {
    const mine = turn;
    turn = null;
    // Another wake of the account came after this one (its hold was taken, or another call ended): the
    // duty is the later one's.
    if (mine && waiting.get(mine.account)?.lastPass === mine.pass) wakeNext(mine.account);
  };
  for (;;) {
    let held: BudgetHeldError;
    try {
      return await call(passTurn);
    } catch (e) {
      if (!(e instanceof BudgetHeldError)) throw e;
      held = e;
    } finally {
      passTurn();
    }
    if (work.onWait) await work.onWait(held);
    const from = Date.now();
    const next = await roomFor(held.standing, ticket, waitMs - waitedMs, Math.min(LOOK_MS, waitMs / 5), work);
    waitedMs += Date.now() - from;
    turn = next.turn;
    try {
      if (!next.stop) await mustGoOn(work); else await work.account.mustBeThere();
      if (next.stop || work.signal?.aborted) throw held;
    } catch (e) {
      passTurn();
      throw e;
    }
  }
}

/** What a `beside` call says about its work (completion.ts `besideRunning`). */
export interface BesideWork {
  /** Has the work ended? As UnattendedWork.ended: nothing is sent for it then (WORK_ENDED). */
  ended?: () => Promise<boolean>;
  /** Refuse the call with its BudgetHeldError when the wait runs out, instead of going ahead: nothing is
   *  paid for yet, and somebody hears that it did not run. */
  refuse?: boolean;
}

/**
 * Do one `beside` call: when it has no room only for the others of its kind, wait for them, at most
 * BESIDE_WAIT_MS, and then go ahead of them (`call('ahead')`). The caller may hold a lock, so nothing it
 * waits for may need that lock: a hold ends inside the call that took it, whatever its caller holds.
 */
export async function inBesideTurn<T>(work: UnattendedWork & BesideWork, call: (how: true | 'ahead') => Promise<T>): Promise<T> {
  try {
    return await inBudgetTurn(work, () => call(true), BESIDE_WAIT_MS);
  } catch (err) {
    if (!(err instanceof BudgetHeldError) || work.refuse || work.signal?.aborted) throw err;
  }
  await mustGoOn(work);
  return call('ahead');
}

/** What a call holds. `raise` sets the amount to what the call has cost so far and what its next
 *  attempt may cost; `spent(usd)` says whether the limits are reached with that much really spent. */
export interface BudgetHold { release(): void; raise(usd: number): void; reachedWith(spentUsd: number): boolean }

/**
 * Hold one call's estimate against the budget and the app's cap. Synchronous, so the check and the
 * hold are one step: of calls sent at the same moment, each sees the ones before it.
 */
export function holdBudget(s: BudgetStanding | undefined): BudgetHold {
  if (!s) return { release: () => {}, raise: () => {}, reachedWith: () => false };
  const keys = [s.account, ...(s.app ? [appKey(s.account, s.app.id)] : [])];
  const held = inFlight(s, s.account);
  const spent = s.spentUsd >= s.capUsd || (!!s.app && s.app.spentUsd >= s.app.capUsd);
  const refuse = (code: string, message: string): AiCompletionError =>
    (spent ? new AiCompletionError(code, 402, message) : new BudgetHeldError(code, message, s));
  if (s.spentUsd + held >= s.capUsd) {
    throw refuse('QUOTA_EXHAUSTED', hit('Daily AI budget', s.spentUsd, held, s.capUsd));
  }
  if (s.app) {
    const heldApp = inFlight(s, keys[1]);
    if (s.app.spentUsd + heldApp >= s.app.capUsd) {
      throw refuse('APP_QUOTA_EXHAUSTED', hit(`Daily AI quota for "${s.app.name}"`, s.app.spentUsd, heldApp, s.app.capUsd));
    }
  }
  const mine = { usd: 0 };
  const set = (usd: number): void => {
    for (const k of keys) add(heldUsd, k, usd - mine.usd);
    mine.usd = usd;
  };
  if (s.beside) for (const k of keys) besideHolds.set(k, (besideHolds.get(k) ?? new Set()).add(mine));
  const drop = (): void => {
    set(0);
    for (const k of keys) if (besideHolds.get(k)?.delete(mine) && !besideHolds.get(k)?.size) besideHolds.delete(k);
  };
  set(s.holdUsd);
  wakeNext(s.account);
  let done = false;
  return {
    release: () => { if (!done) { done = true; drop(); wakeNext(s.account); } },
    raise: (usd) => { if (!done && usd > mine.usd) set(usd); },
    reachedWith: (spentUsd) => s.spentUsd + spentUsd >= s.capUsd || (!!s.app && s.app.spentUsd + spentUsd >= s.app.capUsd),
  };
}
