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
 * @structure OverQuota · accountsOverQuota(storage, config)
 * @usage const { accounts, principals, over } = await accountsOverQuota(storage, config);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { isPartyRef } from '../parties/contract.js';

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

/**
 * The name of the account of this node behind a principal, or null for a service, an extension, an app
 * space, a party, or an identity of another node.
 */
function accountOf(principal: string, nodeId: string): string | null {
  if (!principal.endsWith(`@${nodeId}`) || /^(svc|ext|app):/.test(principal) || isPartyRef(principal)) return null;
  return localAccountOf(principal) || null;
}

export async function accountsOverQuota(storage: Storage, config: AimeatConfig): Promise<OverQuota> {
  const limits = { memory_bytes: config.memoryQuotaMb * MB, storage_bytes: config.storageQuotaMb * MB };
  const [memory, files] = await Promise.all([
    storage.memoryTotalsOver(limits.memory_bytes, READ_LIMIT), storage.fileTotalsOver(limits.storage_bytes, READ_LIMIT),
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
  for (const m of memory) {
    // What is in the bin makes room at once, as the write's own check counts it (services/quota/quota.ts).
    const bytes = m.bytes - await storage.binnedMemoryBytes(m.ownerGaii);
    if (bytes > limits.memory_bytes) await note(m.ownerGaii, { memory_bytes: bytes });
  }
  for (const f of files) await note(f.ownerGaii, { storage_bytes: f.bytes });

  const all = [...found.values()];
  const total = (r: OverQuota['over'][number]): number => (r.memory_bytes ?? 0) + (r.storage_bytes ?? 0);
  return {
    accounts: new Set(all.map(r => r.account)).size, principals: all.length, limits,
    over: all.sort((a, b) => total(b) - total(a)).slice(0, NAMED),
  };
}
