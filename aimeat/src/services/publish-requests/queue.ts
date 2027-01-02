/**
 * @file src/services/publish-requests/queue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One filing or decision of an account's publish requests at a time, across the processes
 *   that share the database: a filing (store.ts), a decision (publish-decisions/decide.ts), a change that
 *   joins a grouped request (public-update.ts), and the settling of the requests on something removed.
 *
 *   Each reads the request, acts on its state and writes it whole. In one process the calls wait for each
 *   other in order. Two processes serve the account at once during a deploy without a gap, or on a node
 *   with several processes: an approval in one and a decline in the other both read the request as
 *   waiting, and both were carried out. The held lease `publish-requests.<owner>` (process-lease.ts) makes
 *   the other process wait, and it then reads the request as decided.
 *
 *   The work must not call another of these for the same account, which would wait for itself.
 * @structure inPublishQueue(ctx, ownerGhii, work, needed?)
 * @usage return inPublishQueue(ctx, ownerGhii, async () => { const r = await readPublishRequest(…); … });
 * @version-history
 *   v1.0.0 — 2027-01-02 — Moved from store.ts, where it ordered the calls of one process only.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { releaseHeldLease, waitForHeldLease } from '../process-lease.js';

/**
 * Run `work` when no other filing or decision of this account runs. With `needed`, the lease is taken
 * only when it answers true, and otherwise nothing runs and the answer is null: every deleted record
 * asks whether a request waits on it, and nearly always none does.
 */
export function inPublishQueue<T>(ctx: { storage: Storage; config: AimeatConfig }, ownerGhii: string, work: () => Promise<T>): Promise<T>;
export function inPublishQueue<T>(ctx: { storage: Storage; config: AimeatConfig }, ownerGhii: string, work: () => Promise<T>, needed: () => Promise<boolean>): Promise<T | null>;
export function inPublishQueue<T>(
  ctx: { storage: Storage; config: AimeatConfig }, ownerGhii: string, work: () => Promise<T>, needed?: () => Promise<boolean>,
): Promise<T | null> {
  const lease = `publish-requests.${ownerGhii}`;
  return serialByKey(lease, async () => {
    if (needed && !await needed()) return null;
    await waitForHeldLease(ctx.storage, ctx.config, lease);
    try {
      return await work();
    } finally {
      await releaseHeldLease(ctx.storage, ctx.config, lease);
    }
  });
}
