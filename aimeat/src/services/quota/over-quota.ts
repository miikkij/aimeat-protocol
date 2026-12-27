/**
 * @file src/services/quota/over-quota.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many accounts hold more than their memory or file quota, for the operator. A write
 *   that adds is refused for them (services/quota/quota.ts), and what they hold stays, so the operator needs to
 *   see who they are and give more room or not (Jouni, 2026-12-22).
 *
 *   A quota is asked of each principal by itself: a person, each of their agents and each connected app.
 *   So this counts the principals over it and the accounts behind them. An app's own space has limits of
 *   its own, counted on the Apps page, and a service's or an extension's namespace has none of these.
 *
 *   With quota.per_account the quota is one for the account, so each account is one line, under the
 *   person's identity, with the sum the write's own check uses (../quota-record/account-scope.ts). The candidates come
 *   from the READ_LIMIT fullest principals of the node, so on a larger node an account that is over only
 *   through many small ones past that number is not listed; its writes are refused all the same.
 * @structure OverQuota · accountsOverQuota(storage, config)
 * @usage const { accounts, principals, over } = await accountsOverQuota(storage, config);
 * @version-history
 *   v1.2.0 — 2026-12-27 — An account is measured against its own limits when the operator gave it them (consumer accounts phase 6).
 *   v1.1.0 — 2026-12-27 — With quota.per_account each account is one line with its sum (consumer accounts
 *     phase 5). accountOf is in ../quota-record/account-scope.ts.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { accountOf, accountUsage, fileBytesOf } from '../quota-record/account-scope.js';
import { everyOwnLimit, withOwnLimits } from '../quota-record/own-limits.js';

const MB = 1024 * 1024;
/** One read takes at most this many principals. */
const READ_LIMIT = 10_000;
/** The answer names at most this many, the fullest first. */
const NAMED = 50;

export interface OverQuota {
  /** The accounts with at least one principal over a quota, and those principals. */
  accounts: number;
  principals: number;
  limits: { memory_bytes: number; storage_bytes: number };
  /** The fullest first, at most 50. A size is there only when it is over its quota. */
  over: Array<{ principal: string; account: string; memory_bytes?: number; storage_bytes?: number }>;
}

/** The accounts whose principals together may be past their limit: their GHIIs, for the exact question. */
function accountsPast(rows: ReadonlyArray<{ ownerGaii: string; bytes: number }>, limitOf: (account: string) => number, nodeId: string): string[] {
  const sums = new Map<string, number>();
  for (const r of rows) {
    const account = accountOf(r.ownerGaii, nodeId);
    if (account) sums.set(account, (sums.get(account) ?? 0) + r.bytes);
  }
  return [...sums].filter(([account, bytes]) => bytes > limitOf(account)).map(([account]) => `${account}@${nodeId}`);
}

export async function accountsOverQuota(storage: Storage, config: AimeatConfig): Promise<OverQuota> {
  const limits = { memory_bytes: config.memoryQuotaMb * MB, storage_bytes: config.storageQuotaMb * MB };
  const together = config.quotaPerAccount === true;
  const own = await everyOwnLimit({ storage, config });
  const memoryLimitOf = (account: string): number => withOwnLimits(config, own.get(account)).memoryQuotaMb * MB;
  const fileLimitOf = (account: string): number => withOwnLimits(config, own.get(account)).storageQuotaMb * MB;
  // The smallest limit anyone has, so an account with a smaller one is among the candidates.
  const smallest = (node: number, of: (account: string) => number): number => Math.min(node, ...[...own.keys()].map(of));
  const [memory, files] = await Promise.all([
    storage.memoryTotalsOver(together ? 0 : smallest(limits.memory_bytes, memoryLimitOf), READ_LIMIT),
    storage.fileTotalsOver(together ? 0 : smallest(limits.storage_bytes, fileLimitOf), READ_LIMIT),
  ]);

  // Asked once for each account that holds too much, never for the whole account list.
  const exists = new Map<string, boolean>();
  const found = new Map<string, OverQuota['over'][number]>();
  const note = async (principal: string, sizes: { memory_bytes?: number; storage_bytes?: number }): Promise<void> => {
    const account = accountOf(principal, config.nodeId);
    if (!account) return;
    if (!exists.has(account)) exists.set(account, (await storage.getOwner(account)) !== null);
    if (exists.get(account)) found.set(principal, { ...(found.get(principal) ?? { principal, account }), ...sizes });
  };
  if (together) {
    for (const ghii of accountsPast(memory, memoryLimitOf, config.nodeId)) {
      const bytes = (await accountUsage({ storage, config }, ghii))?.used_bytes ?? 0;
      if (bytes > memoryLimitOf(accountOf(ghii, config.nodeId)!)) await note(ghii, { memory_bytes: bytes });
    }
    for (const ghii of accountsPast(files, fileLimitOf, config.nodeId)) {
      const bytes = await fileBytesOf({ storage, config }, ghii);
      if (bytes > fileLimitOf(accountOf(ghii, config.nodeId)!)) await note(ghii, { storage_bytes: bytes });
    }
  } else {
    for (const m of memory) {
      // What is in the bin makes room at once, as the write's own check counts it (services/quota/quota.ts).
      const account = accountOf(m.ownerGaii, config.nodeId);
      if (account === null || m.bytes <= memoryLimitOf(account)) continue;
      const bytes = m.bytes - await storage.binnedMemoryBytes(m.ownerGaii);
      if (bytes > memoryLimitOf(account)) await note(m.ownerGaii, { memory_bytes: bytes });
    }
    for (const f of files) {
      const account = accountOf(f.ownerGaii, config.nodeId);
      if (account !== null && f.bytes > fileLimitOf(account)) await note(f.ownerGaii, { storage_bytes: f.bytes });
    }
  }

  const all = [...found.values()];
  const total = (r: OverQuota['over'][number]): number => (r.memory_bytes ?? 0) + (r.storage_bytes ?? 0);
  return {
    accounts: new Set(all.map(r => r.account)).size, principals: all.length, limits,
    over: all.sort((a, b) => total(b) - total(a)).slice(0, NAMED),
  };
}
