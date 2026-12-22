/**
 * @file src/services/outbound/daily-limit.ts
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
 *   A send that reads between another send's row and the return of that send's place counts it twice
 *   and can be refused one place early. The caller tries again; the limit is never passed.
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
 *   try { if (!await places.take(bookOwner, companyId)) refuse(); ... places.sharedWentOut(); }
 *   finally { await places.giveBack(); }
 * @version-history
 *   v1.0.1 — 2026-12-23 — Every place taken moves the end of the running sends' window, so the count of
 *     the sends under way does not start again beside them (security review portion 37, change-prover).
 *   v1.0.0 — 2026-12-22 — Initial: the place is taken before the send, a company is counted by its id
 *     and the shared sender has a ceiling per account (security review portion 37, F-db2cc5bd75,
 *     F-84e4a6d553).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { windowCounter } from '../ephemeral-claims.js';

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

const inFlight = windowCounter('mail-daily-in-flight');
const sharedSent = windowCounter('mail-daily-shared');

export interface DailyPlaces {
  /** Take this send's place in the allowance. False when the allowance is used up. */
  take(bookOwner: string, companyId: string | null): Promise<boolean>;
  /** Take a place in the account's ceiling for the node's shared sender. False when it is used up. */
  takeShared(bookOwner: string): Promise<boolean>;
  /** The message left through the shared sender: its place there stays counted. */
  sharedWentOut(): void;
  /** Give back every place that only covered the send while it ran. Safe to call more than once. */
  giveBack(): Promise<void>;
}

/** The most messages one account may send through the node's shared address in 24 hours. */
export const sharedSenderCeiling = (config: AimeatConfig): number => config.outboundDailyLimit * SHARED_SENDER_ALLOWANCES;

export function dailyPlaces(config: AimeatConfig, storage: Storage): DailyPlaces {
  const running: string[] = [];
  let shared: string | null = null;
  return {
    async take(bookOwner, companyId) {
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
      return sent + counted <= config.outboundDailyLimit;
    },
    async takeShared(bookOwner) {
      const after = await sharedSent.bump(bookOwner, { windowMs: DAY_MS });
      shared = bookOwner;
      return after.count <= sharedSenderCeiling(config);
    },
    sharedWentOut() { shared = null; },
    async giveBack() {
      for (const k of running.splice(0)) await inFlight.release(k);
      if (shared) { const key = shared; shared = null; await sharedSent.release(key); }
    },
  };
}
