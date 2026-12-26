/**
 * @file src/services/outbound/internal/daily-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The places one send holds in the rolling daily allowance while it runs, and the
 *   account's ceiling for what leaves through the node's shared sender address.
 *
 *   THE ALLOWANCE COUNTS WHAT WENT OUT: the rows with status 'sent' of the last 24 hours, of one
 *   company when the send names one, otherwise of the whole account. That row is written after the
 *   delivery, so a send that only read the count did not see the sends that had started and not
 *   finished. A send therefore takes a place first (a counter every process of the node shares),
 *   then reads the count, and goes on when both together fit. The place is given back when the send
 *   has ended: by then its row counts, or nothing went out.
 *
 *   BOTH NUMBERS ARE READ WHILE NEITHER CHANGES. A send that read between another send's row and the
 *   return of that send's place counted it twice, and a send being refused held a place until it had
 *   ended; each refused a mail the allowance had room for. So a place is taken, counted and, when
 *   refused, given back under one lock per account, and the row of a mail that went out is written and
 *   its place given back under the same lock (settle). A lock that stays taken for LOCK_WAIT_MS is not
 *   waited for longer: the order above still holds, so the limit is never passed, and the two early
 *   refusals can then happen.
 *
 *   A MAIL THAT LEFT HAS ITS ROW. After the delivery a failed call to the lock or the counter is logged
 *   and passed over: the row is written, and the caller is not told that the send failed. A place that
 *   could not be given back ends with its window (IN_FLIGHT_MS).
 *
 *   THE COMPANY IS COUNTED BY ITS ID. It was counted by the organism the company names, which its
 *   owner may set to any value, so the count started again with every change.
 *
 *   THE SHARED CEILING is per account, over all its companies, because the number of companies has
 *   no total and the node's shared address has one reputation. A send through a connected mailbox or
 *   a company's own mail server does not count on it.
 * @structure SHARED_SENDER_ALLOWANCES · DailyPlaces · dailyPlaces(config, storage)
 * @usage
 *   const places = dailyPlaces(config, storage);
 *   try {
 *     if (!await places.take(bookOwner, companyId)) refuse();
 *     ... places.sharedWentOut(); await places.settle(bookOwner, () => writeSentRow());
 *   } finally { await places.giveBack(); }
 * @version-history
 *   v1.1.0 — 2026-12-26 — A send is not refused while the allowance has room for it: the decision, and the
 *     row of a sent mail with the return of its place, run under one lock per account. A lock or a
 *     counter that fails after the delivery does not keep the row from being written.
 *   v1.0.1 — 2026-12-23 — Every place taken moves the end of the running sends' window, so the count of
 *     the sends under way does not start again beside them (security review portion 37, change-prover).
 *   v1.0.0 — 2026-12-22 — Initial: the place is taken before the send, a company is counted by its id
 *     and the shared sender has a ceiling per account (security review portion 37, F-db2cc5bd75,
 *     F-84e4a6d553).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { takeLock, windowCounter } from '../../ephemeral-claims.js';
import { errorFields } from '../../../utils/error-fields.js';
import { logger } from '../../../utils/logger.js';

/**
 * How many daily allowances one account may send through the node's shared address in 24 hours, over
 * all its companies. An account with ten companies that each send their full allowance is far above
 * any use seen, and an account that needs more has its own mail server or mailbox to send from.
 */
export const SHARED_SENDER_ALLOWANCES = 10;

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Longer than the slowest send, counted from the latest place taken. A place a stopped process left
 * behind is gone when the account has started no send for this long.
 */
const IN_FLIGHT_MS = 10 * 60 * 1000;

/** How long the account's lock stands when a stopped process left it, and how long a send waits for it. */
const LOCK_STANDS_MS = 5_000;
const LOCK_WAIT_MS = 10_000;

const inFlight = windowCounter('mail-daily-in-flight');
const sharedSent = windowCounter('mail-daily-shared');

const accountLock = (bookOwner: string) =>
  takeLock('mail-daily-book', bookOwner, { standMs: LOCK_STANDS_MS, waitMs: LOCK_WAIT_MS });

/** Run `work` while no other send of the account decides or settles (at the latest after LOCK_WAIT_MS). */
async function alone<T>(bookOwner: string, work: () => Promise<T>): Promise<T> {
  const lock = await accountLock(bookOwner);
  try { return await work(); } finally { if (lock) await lock.release(); }
}

/** One step of the count after the mail has left: its failure is logged, never passed to the caller. */
async function afterDelivery<T>(step: string, work: () => Promise<T>): Promise<T | null> {
  try { return await work(); } catch (err) {
    logger.warn('The daily mail count failed on one step after a delivery; the mail is logged as sent', { step, ...errorFields(err) });
    return null;
  }
}

export interface DailyPlaces {
  /** Take this send's place in the allowance. False when the allowance is used up. */
  take(bookOwner: string, companyId: string | null): Promise<boolean>;
  /** Take a place in the account's ceiling for the node's shared sender. False when it is used up. */
  takeShared(bookOwner: string): Promise<boolean>;
  /** The message left through the shared sender: its place there stays counted. */
  sharedWentOut(): void;
  /** Write the row of a mail that went out and give its place back, with no decision in between. */
  settle<T>(bookOwner: string, writeSentRow: () => Promise<T>): Promise<T>;
  /** Give back every place that only covered the send while it ran. Safe to call more than once. */
  giveBack(): Promise<void>;
}

/** The most messages one account may send through the node's shared address in 24 hours. */
export const sharedSenderCeiling = (config: AimeatConfig): number => config.outboundDailyLimit * SHARED_SENDER_ALLOWANCES;

export function dailyPlaces(config: AimeatConfig, storage: Storage): DailyPlaces {
  const running: string[] = [];
  let shared: string | null = null;
  const giveRunningBack = async (): Promise<void> => {
    for (const k of running.splice(0)) await inFlight.release(k);
  };
  const giveSharedBack = async (): Promise<void> => {
    if (shared) { const key = shared; shared = null; await sharedSent.release(key); }
  };
  return {
    take: (bookOwner, companyId) => alone(bookOwner, async () => {
      const own = `owner:${bookOwner}`;
      const key = companyId ? `company:${companyId}` : own;
      // The account's own count holds its companies' sends too, so a company's send is in both.
      let counted = 0;
      for (const k of companyId ? [own, key] : [own]) {
        const after = await inFlight.bump(k, { windowMs: IN_FLIGHT_MS, sliding: true });
        running.push(k);
        if (k === key) counted = after.count;
      }
      const since = new Date(Date.now() - DAY_MS).toISOString();
      const sent = await storage.countOutboundMessagesSince(bookOwner, since, companyId ?? undefined);
      if (sent + counted <= config.outboundDailyLimit) return true;
      await giveRunningBack();
      return false;
    }),
    takeShared: (bookOwner) => alone(bookOwner, async () => {
      const after = await sharedSent.bump(bookOwner, { windowMs: DAY_MS });
      shared = bookOwner;
      if (after.count <= sharedSenderCeiling(config)) return true;
      await giveSharedBack();
      return false;
    }),
    sharedWentOut() { shared = null; },
    async settle(bookOwner, writeSentRow) {
      const lock = await afterDelivery('take the lock', () => accountLock(bookOwner));
      try {
        const row = await writeSentRow();
        await afterDelivery('give the place back', giveRunningBack);
        return row;
      } finally { if (lock) await afterDelivery('release the lock', lock.release); }
    },
    async giveBack() {
      await giveRunningBack();
      await giveSharedBack();
    },
  };
}
