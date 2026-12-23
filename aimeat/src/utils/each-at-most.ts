/**
 * @file src/utils/each-at-most.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Runs one asynchronous function for each item of a list, at most `width` of them at the same time.
 *   A place that becomes free takes the next item, so one slow item holds only its own place.
 * @structure eachAtMost(items, width, run)
 * @usage await eachAtMost(peers, config.maxConcurrentSyncs, peer => send(peer));
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 39: the federation sync's peers).
 */

/** Run `run` for each of `items`, at most `width` at the same time (at least one). Rejects when a run rejects. */
export async function eachAtMost<T>(items: readonly T[], width: number, run: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const places = Math.min(items.length, Math.max(1, Math.floor(width) || 1));
  await Promise.all(Array.from({ length: places }, async () => {
    while (next < items.length) {
      const index = next++;
      await run(items[index]!, index);
    }
  }));
}
