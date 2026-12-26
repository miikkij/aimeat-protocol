/**
 * @file src/services/app-model-tools/internal/turns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many app tools of a data model one account runs at a time. Such a call reads the whole of
 *   every table its kind points at into this process, so the calls of one account past the number wait for
 *   the ones before them. A call is never refused for it, and another account's call does not wait.
 * @structure CALLS_AT_ONCE · inTurn(account, fn)
 * @usage const answer = await inTurn(account, () => readAndAnswer());
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-bb6d90d2f6).
 */
import { Semaphore } from '../../../utils/semaphore.js';

/**
 * Two, so that a call that reads a full table (about 2 seconds for 100 MB) does not hold back a small one
 * beside it, and an account holds at most two such tables in memory.
 */
export const CALLS_AT_ONCE = 2;

// process-local: it bounds the memory of this process; an account is in it only while a call of it runs or waits.
const accounts = new Map<string, { turns: Semaphore; calls: number }>();

/** Runs `fn` when fewer than CALLS_AT_ONCE calls of the account run. */
export async function inTurn<T>(account: string, fn: () => Promise<T>): Promise<T> {
  const held = accounts.get(account) ?? { turns: new Semaphore(CALLS_AT_ONCE), calls: 0 };
  accounts.set(account, held);
  held.calls++;
  try {
    return await held.turns.run(fn);
  } finally {
    held.calls--;
    if (!held.calls) accounts.delete(account);
  }
}
