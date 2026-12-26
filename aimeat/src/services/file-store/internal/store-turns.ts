/**
 * @file src/services/file-store/internal/store-turns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A job over many file stores, in turns: each store is worked on for a while and then the
 *   next one has its turn, until all are done or the run's time is up. Some of the stores belong to
 *   people, so how long one takes is not the node's to decide, and a slow one must not hold the others.
 *   Moved out of file-store-sweep.ts, which had it first, when the return of files needed the same.
 * @structure STORE_TURN_MS · StoreWork · takeTurns
 * @usage const unfinished = await takeTurns(works, 3 * 60 * 60 * 1000);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: extracted from file-store-sweep.ts (security review portion 59).
 */

/** How long one store is worked on before the next store has its turn. */
export const STORE_TURN_MS = 5 * 60 * 1000;

/** One store's part of a job, which keeps where it stands between its turns. */
export interface StoreWork {
  done: boolean;
  /** Go on until the store is done or `endAt` has passed. The time is read after a step of work, never
   *  before the first, so every turn gets further. What this throws ends the work on this store. */
  turn(endAt: number): Promise<void>;
  failed(message: string): void;
}

/** Give every store its turns for at most `runMs` in all. Answers the ones that were not done by then. */
export async function takeTurns<T extends StoreWork>(all: readonly T[], runMs: number): Promise<T[]> {
  const runEnds = Date.now() + runMs;
  let open = [...all];
  while (open.length > 0 && Date.now() < runEnds) {
    for (const work of open) {
      if (Date.now() >= runEnds) break;
      try {
        await work.turn(Math.min(Date.now() + STORE_TURN_MS, runEnds));
      } catch (err) {
        work.failed(err instanceof Error ? err.message : String(err));
        work.done = true;
      }
    }
    open = open.filter(w => !w.done);
  }
  return open;
}
