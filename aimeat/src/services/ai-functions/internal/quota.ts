/**
 * @file src/services/ai-functions/internal/quota.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The quota per caller of an AI function that its owner or the node pays for (spec
 *   section 9): at most `perCaller` runs per caller per day or month. One record per function and
 *   period in the owner's service namespace (`aifn-quota.<name>.<period>`), holding the count of each
 *   caller, changed with compare-and-set so two runs at the same moment both count. The record ends a
 *   few days after its period (ttlHours), so an account keeps at most a couple per function.
 *
 *   A turn is taken before the model is asked, and a run that fails after it still counts: the
 *   payer's AI may have been spent, and a failing input repeated cannot get past the quota for free.
 * @structure periodOf · takeQuotaTurn · giveBackQuotaTurn · quotaUsed · removeQuotaOf · clearQuotaCountsOf
 * @version-history
 *   v1.2.0 — 2026-12-22 — giveBackQuotaTurn: a run that waits for the daily budget before it asked the model uses no turn (security review portion 31, round 5).
 *   v1.1.0 — 2026-12-12 — A burst past the write's retries answers RATE_LIMITED; a deleted function's records and an erased account's counts go (change-prover, phase 3).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */
import type { Storage } from '../../../storage/interface.js';
import { serviceRecords } from '../../service-records.js';
import type { FunctionQuota } from '../../ai-functions-record/contract.js';
import { FunctionRunError } from '../../ai-functions-record/run-error.js';

interface QuotaRecord { counts: Record<string, number> }

const records = (storage: Storage) => serviceRecords<QuotaRecord>(storage, 'aifn-quota.', {
  parse: v => (v && typeof v === 'object' && v !== null && typeof (v as QuotaRecord).counts === 'object' ? v as QuotaRecord : null),
});

/** The period a run falls in: `2026-12-12` for a day, `2026-12` for a month (UTC). */
export function periodOf(period: FunctionQuota['period'], now = new Date()): string {
  const iso = now.toISOString();
  return period === 'day' ? iso.slice(0, 10) : iso.slice(0, 7);
}

/** Hours the period's record is kept: the period and two days more. */
const keepHours = (period: FunctionQuota['period']) => (period === 'day' ? 72 : 33 * 24);

/** Count one run for `caller`, or answer false when its quota is used up. */
export async function takeQuotaTurn(
  storage: Storage, ownerGhii: string, name: string, quota: FunctionQuota, caller: string,
): Promise<{ ok: boolean; used: number; limit: number; period: string }> {
  const period = periodOf(quota.period);
  const key = `${name}.${period}`;
  let used = 0;
  let ok = false;
  try {
    await records(storage).update(ownerGhii, key, live => {
      const counts = { ...(live?.counts ?? {}) };
      used = counts[caller] ?? 0;
      ok = used < quota.perCaller;
      if (ok) { counts[caller] = used + 1; used += 1; }
      return { counts };
    }, { ttlHours: keepHours(quota.period) });
  } catch (err) {
    // Many runs at the same moment can outlast the write's retries: the turn is not counted and not
    // taken, and the caller is told to try again rather than getting a bare error (change-prover, phase 3).
    throw new FunctionRunError('RATE_LIMITED', 429, `Many runs of ${name} were counted at the same moment, so this one was not started. Try again in a moment.`,
      { retry_after_seconds: 1, cause: String(err).slice(0, 200) });
  }
  return { ok, used, limit: quota.perCaller, period };
}

/** Take back the turn of a run that did not reach the model and is made again later. `period` is the one the turn was counted in. */
export async function giveBackQuotaTurn(
  storage: Storage, ownerGhii: string, name: string, quota: FunctionQuota, caller: string, period: string,
): Promise<void> {
  const key = `${name}.${period}`;
  // A record that is gone (the function was deleted, the caller's account erased) is not made again.
  if (!(await records(storage).get(ownerGhii, key))?.counts[caller]) return;
  await records(storage).update(ownerGhii, key, live => {
    const counts = { ...(live?.counts ?? {}) };
    if (counts[caller]) counts[caller] -= 1;
    return { counts };
  }, { ttlHours: keepHours(quota.period) });
}

/** A deleted function's quota records go with it, so one made again under the name starts with no runs counted. */
export async function removeQuotaOf(storage: Storage, ownerGhii: string, name: string): Promise<number> {
  const rows = (await records(storage).list(ownerGhii)).filter(r => r.key.startsWith(`${name}.`));
  for (const r of rows) await records(storage).delete(ownerGhii, r.key);
  return rows.length;
}

/** An erased account's counts come off a function's quota records (ai-functions/erasure.ts). Answers whether any did. */
export async function clearQuotaCountsOf(storage: Storage, ownerGhii: string, name: string, account: string): Promise<boolean> {
  const rows = (await records(storage).list(ownerGhii)).filter(r => r.key.startsWith(`${name}.`) && account in r.value.counts);
  for (const r of rows) {
    await records(storage).update(ownerGhii, r.key, live => {
      const counts = { ...(live?.counts ?? {}) };
      delete counts[account];
      return { counts };
    });
  }
  return rows.length > 0;
}

/** How many runs `caller` has used in this period. */
export async function quotaUsed(storage: Storage, ownerGhii: string, name: string, quota: FunctionQuota, caller: string): Promise<number> {
  const rec = await records(storage).get(ownerGhii, `${name}.${periodOf(quota.period)}`);
  return rec?.counts[caller] ?? 0;
}
