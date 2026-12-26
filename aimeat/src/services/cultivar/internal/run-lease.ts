/**
 * @file src/services/cultivar/internal/run-lease.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One promise run at a time per account. A run holds one of the node's headless browser
 *   slots (headless/slots.ts, apps.renders_at_once, default 4) for up to PROMISE_RUN_DEADLINE_MS, and a
 *   promise script that never returns holds it that long. Without a share per account, one account that
 *   sent four tries at once every 90 seconds held every slot, and every other person's screenshots,
 *   Design Book bench runs and Cultivar runs answered busy (security review portion 71, F-34313d6537).
 *
 *   THE LEASE is a record under the node's system identity, made with createMemoryIfAbsent, so it holds
 *   across processes on one database. A lease older than twice the run deadline is from a process that
 *   stopped, and the next run takes it over on its version.
 * @structure RUN_BUSY_MESSAGE · takeRunLease(deps, account) → { release() } | null
 * @usage
 *   const lease = await takeRunLease(deps, account);
 *   if (!lease) return busyRun();
 *   try { await runPromises(...); } finally { await lease.release(); }
 * @version-history
 *   2026-12-26 — Initial (security review portion 71, F-34313d6537).
 */
import type { MemoryRecord } from '../../../storage/interface.js';
import { PROMISE_RUN_DEADLINE_MS } from './promise-run.js';
import { cultivarOwner, type CultivarDeps } from './store.js';

/** What a run answers when the same account runs promises already. */
export const RUN_BUSY_MESSAGE = 'Your account runs the promises of a part on this node already. One run of an account goes at a time: try again when that one has ended.';

const STALE_MS = 2 * PROMISE_RUN_DEADLINE_MS;
const leaseKey = (account: string): string => `cultivar.running.${account}`;

/** The account's run lease, or null while another run of the account holds it. */
export async function takeRunLease(deps: CultivarDeps, account: string): Promise<{ release(): Promise<void> } | null> {
  const owner = cultivarOwner(deps.config);
  const key = leaseKey(account);
  const now = new Date().toISOString();
  const record = (version: number, createdAt: string): MemoryRecord => ({
    key, ownerGaii: owner, value: { at: now }, visibility: 'private', tags: ['cultivar-run'], ttlHours: null, version, createdAt, updatedAt: now,
  });
  let held: MemoryRecord | null = await deps.storage.createMemoryIfAbsent(record(1, now));
  if (!held) {
    const cur = await deps.storage.getMemory(owner, key);
    const at = Date.parse(String((cur?.value as { at?: unknown } | null)?.at ?? ''));
    if (cur && Number.isFinite(at) && Date.now() - at < STALE_MS) return null;
    held = cur ? await deps.storage.setMemoryIfVersion(record(cur.version + 1, cur.createdAt), cur.version) : await deps.storage.createMemoryIfAbsent(record(1, now));
    if (!held) return null;
  }
  const version = held.version;
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      await deps.storage.deleteMemoryIfVersion(owner, key, version);
    },
  };
}
