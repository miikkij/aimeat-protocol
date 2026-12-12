/**
 * @file src/services/ai-functions/quota.ts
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
 * @structure periodOf · takeQuotaTurn · quotaUsed
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */
import type { Storage } from '../../storage/interface.js';
import { serviceRecords } from '../service-records.js';
import type { FunctionQuota } from './contract.js';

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
  await records(storage).update(ownerGhii, key, live => {
    const counts = { ...(live?.counts ?? {}) };
    used = counts[caller] ?? 0;
    ok = used < quota.perCaller;
    if (ok) { counts[caller] = used + 1; used += 1; }
    return { counts };
  }, { ttlHours: keepHours(quota.period) });
  return { ok, used, limit: quota.perCaller, period };
}

/** How many runs `caller` has used in this period. */
export async function quotaUsed(storage: Storage, ownerGhii: string, name: string, quota: FunctionQuota, caller: string): Promise<number> {
  const rec = await records(storage).get(ownerGhii, `${name}.${periodOf(quota.period)}`);
  return rec?.counts[caller] ?? 0;
}
