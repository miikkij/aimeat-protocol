/**
 * @file src/routes/memory/batch-quota.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What POST /v1/memory/bulk and /import answer about the entries that did not fit: the figures of a
 *   full memory as values, and the words of another refusal. Moved unchanged out of bulk.ts, which was at the
 *   800-line limit.
 * @structure fullMemory() · otherReason()
 * @usage const quota = await fullMemory(storage, config, gaii, items, result);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Extracted from src/routes/memory/bulk.ts (max-file-lines), no behaviour change.
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { BulkWriteItem } from '../../services/db/memory-db-service.js';
import { binnedBytesOf, keysTogetherWords, memoryTotalsOf } from '../../services/quota-record/account-scope.js';
import { limitsFor } from '../../services/quota-record/own-limits.js';
import type { QuotaFigures } from '../../services/quota/full-words.js';

/**
 * Why entries of a batch did not fit, as values: `data.quota` of the answer, the figures a single write's
 * refusal has in `error.details.quota`, so a page says the cause once and in the reader's language. The
 * memory in use is read after the batch, so it counts the entries that did fit; `adding_bytes` is the size
 * of the `entries` that did not. Undefined when the quota refused none.
 */
export async function fullMemory(
  storage: Storage, config: AimeatConfig, gaii: string, items: BulkWriteItem[],
  result: { items: { key: string; reason?: string }[] },
): Promise<(QuotaFigures & { entries: number }) | undefined> {
  const refused = new Set(result.items.filter(i => i.reason === 'memory quota exceeded').map(i => i.key));
  if (refused.size === 0) return undefined;
  return {
    setting: 'quota.memory_mb',
    used_bytes: (await memoryTotalsOf({ storage, config }, gaii)).bytes - await binnedBytesOf({ storage, config }, gaii),
    quota_bytes: (await limitsFor({ storage, config }, gaii)).memoryQuotaMb * 1024 * 1024,
    adding_bytes: items.filter(i => refused.has(i.key)).reduce((sum, i) => sum + Buffer.byteLength(JSON.stringify(i.value ?? null), 'utf8'), 0),
    entries: refused.size,
  };
}

/** Why an entry failed for another cause than the byte quota. A full key limit says whose it is when an account is counted together. */
export function otherReason(config: AimeatConfig, gaii: string, reason: string | undefined): string {
  const words = reason === 'key quota reached' ? keysTogetherWords(config, gaii) : '';
  return words ? `${reason}.${words}` : reason ?? 'failed';
}
