/**
 * @file src/services/memory/key-refusal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two rules that every write of many records at once asks of one entry before it reads
 *   anything: whether the writer may write that key, and which visibility word a copy from outside
 *   this node can restore. The bulk write and the import (routes/memory/bulk.ts) and the records of a
 *   home move (services/identity/internal/moved-record.ts) ask them here, so a key refused by one is refused
 *   by all of them.
 * @structure batchKeyRefusal(roles, gaii, key) · restoredVisibility(word)
 * @usage const refused = batchKeyRefusal(['owner'], ghii, key);
 * @version-history
 *   2026-12-27 — A package's record list is refused with the tools that write it (security review portion 73).
 *   v1.0.0 — 2026-12-24 — Moved from routes/memory/batch-guards.ts and bulk.ts, unchanged, so that a
 *     service can ask them (security review portion 53).
 */
import type { MemoryRecord } from '../../storage/interface.js';
import { appMayWriteKey, isPackageListKey, isServerWrittenKey, reservedKeyRefusalText, serverWrittenKeyRefusal } from '../../utils/reserved-keys.js';
import { agentKeyRefusal } from '../../utils/agent-key-address.js';
import { isAnonymousGaii } from '../../utils/visibility-words.js';
import { isSecretRecordKey, secretRecordWriteRefusal } from '../secret/records.js';

/** Why a writer with `roles` may not write `key` under `gaii`, or null. An organism key is asked separately. */
export function batchKeyRefusal(roles: string[], gaii: string, key: string): string | null {
  if (isServerWrittenKey(key)) return serverWrittenKeyRefusal(key).message;
  const misaddressed = agentKeyRefusal(key);
  if (misaddressed) return misaddressed.message;
  if (!appMayWriteKey(roles, key)) return isPackageListKey(key) ? reservedKeyRefusalText(key) : 'reserved key — managed by the account owner';
  if (isSecretRecordKey(key)) return secretRecordWriteRefusal(key).message;
  if (isAnonymousGaii(gaii) && !key.startsWith('anonymous.')) return 'anonymous agents can only write anonymous.* keys';
  return null;
}

/** The visibility a copy restores: a word that names a group, a workspace or an organism of another
 *  node, or no known level, is stored private, which keeps the data with its owner. */
export function restoredVisibility(word: unknown): MemoryRecord['visibility'] {
  return (['private', 'owner', 'members', 'public'].includes(word as string) ? word : 'private') as MemoryRecord['visibility'];
}
