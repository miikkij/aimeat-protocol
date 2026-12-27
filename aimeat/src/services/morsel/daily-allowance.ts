/**
 * @file src/services/morsel/daily-allowance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The day's morsels: one day's amount per person per day, to the person and never per
 *   agent, with a ledger row every time. Morsels accrue to the human on their own, idle or not, and an
 *   agent's balance is always 0 (docs/coding-guidelines/identity-model.md, "Morsel pacing"). Both code
 *   paths that add the day's morsels call this: the daily job and POST /v1/wallet/request.
 *
 *   WHAT IT REPLACED (feature-list audit 135). The daily job credited once per AGENT, and a credit
 *   resolves to the owner, so a person with three agents got three days' worth and a person with none
 *   got nothing; it wrote no ledger row. The request route had no daily limit at all: every call
 *   added the day's amount until the balance reached the cap.
 *
 *   ONE DAY'S AMOUNT, BY THE LEDGER. The day's total is what the ledger holds under type `allowance`
 *   since midnight UTC, summed by the database, and it never passes the day's amount. A person asks
 *   once a day; a second ask adds nothing. When they asked for less than the day's amount, the daily
 *   job of the same day adds the rest: the first grant used to close the day, whatever its size, so an
 *   agent's request for one morsel took the other forty-nine from its owner (portion 43, F-a9c35fb385).
 *
 *   The sum, the credit and the row are three storage calls. One person's grants hold a lock that
 *   every process of the node sees, so two grants at the same moment cannot both read the sum before
 *   either has written, and the credit and its row are written together or not at all.
 * @structure allowanceDayCode(now) · grantDailyAllowance(storage, config, ghii, amount?) ·
 *   runDailyAllowance(storage, config)
 * @usage const { credited, already, rest } = await grantDailyAllowance(storage, config, ghii);
 * @version-history
 *   v1.1.0 — 2026-12-23 — The daily job adds what a smaller request left of the day's amount; the lock is
 *     the node's and not one process's; the credit and its row are one transaction; one person's failure
 *     does not stop the job for the others (security review portion 43, F-a9c35fb385).
 *   v1.0.2 — 2026-11-15 — The morsel rule is cited where it is now (identity-model.md); CLAUDE.md
 *     no longer holds it. Comment only.
 *   v1.0.1 — 2026-10-25 — One person's grants run one at a time, so overlapping requests credit the
 *     day once (secaudit2026oct22).
 *   v1.0.0 — 2026-10-15 — Initial (feature-list audit 135).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { takeLock } from '../ephemeral-claims.js';
import { logger } from '../../utils/logger.js';

/** How long one grant holds a person's day when its process stopped, and how long the next one waits. */
const HOLD = { standMs: 15_000, waitMs: 20_000 };

/** The tracking code of one day's grant, by the UTC date. */
export function allowanceDayCode(now: Date = new Date()): string {
  return `allowance-${now.toISOString().slice(0, 10)}`;
}

/** What one grant did. `rest` is there only when something of today's amount is still to come. */
export interface AllowanceGrant { credited: number; already: boolean; rest?: number }

/** What the person got of the day's amount since midnight UTC, summed by the database. */
async function grantedToday(storage: Storage, ghii: string, now: Date): Promise<number> {
  const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
  const sums = await storage.sumTransactionsByType(dayStart, ghii);
  return sums.find(s => s.type === 'allowance')?.total ?? 0;
}

/**
 * Add the day's morsels to this person on request, once a day and up to the cap. `already` says today's
 * grant was made before, so nothing was added; `credited` 0 without `already` means the balance is at
 * the cap. `rest` is what the daily job of the same day still adds.
 */
export async function grantDailyAllowance(
  storage: Storage, config: AimeatConfig, ghii: string, amount: number = config.dailyAllowance,
): Promise<AllowanceGrant> {
  return grant(storage, config, ghii, (granted) => (granted > 0 ? 0 : Math.min(amount, config.dailyAllowance)));
}

/** One grant under the person's lock: `share` answers how much of the open day it adds. */
async function grant(
  storage: Storage, config: AimeatConfig, ghii: string, share: (granted: number) => number,
): Promise<AllowanceGrant> {
  const lock = await takeLock('daily-allowance', ghii, HOLD);
  if (!lock) throw new Error('Today\'s morsels are being added to this balance right now. Try again in a moment.');
  try {
    // One moment for the sum, the code and the row, so a grant at midnight belongs to one day.
    const now = new Date();
    const granted = await grantedToday(storage, ghii, now);
    const add = share(granted);
    const open = (left: number) => (left > 0 ? { rest: left } : {});
    if (add <= 0) return { credited: 0, already: true, ...open(config.dailyAllowance - granted) };
    const credited = await storage.transaction(async () => {
      const got = await storage.creditBalanceCapped(ghii, add, config.dailyAllowanceCap);
      if (got > 0) {
        await storage.addTransaction({
          id: `tx-${randomUUID()}`, gaii: ghii, type: 'allowance', amount: got,
          trackingCode: allowanceDayCode(now), timestamp: now.toISOString(),
        });
      }
      return got;
    });
    // A grant the cap cut short leaves no rest to promise: the balance is full.
    return { credited, already: false, ...(credited === add ? open(config.dailyAllowance - granted - credited) : {}) };
  } finally {
    await lock.release();
  }
}

/** The daily job: every person gets what is left of today's amount, whether or not they have an agent. */
export async function runDailyAllowance(storage: Storage, config: AimeatConfig): Promise<{ people: number; credited: number }> {
  let people = 0;
  let credited = 0;
  for (const owner of await storage.listOwners()) {
    if (owner.name === 'anonymous') continue;
    try {
      const ghii = (await storage.getGHIIByOwner(owner.name))?.ghii;
      if (!ghii) continue;
      const out = await grant(storage, config, ghii, (granted) => config.dailyAllowance - granted);
      if (out.credited > 0) { people++; credited += out.credited; }
    } catch (err) {
      // The next run of the same day adds it; the others still get theirs now.
      logger.warn('[daily-allowance] one person\'s morsels were not added', { error: String(err) });
    }
  }
  return { people, credited };
}
