/**
 * @file src/utils/guess-delay.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a check of one secret (a share password, a pickup code) waits once wrong
 *   guesses on that secret have passed their limit. The wait is taken BEFORE the comparison, so a
 *   guesser cannot learn the answer early by dropping a slow request, and the right secret is still
 *   accepted after it: the limit slows guessing on one target and never locks its rightful holder out
 *   (decision of 2026-12-11 on the unit review of 2026-12-10, items 28 and 29). The limit per address
 *   stays a hard refusal at its route.
 * @structure GUESS_DELAY_STEP_MS · GUESS_DELAY_MAX_MS · guessDelayMs · waitOutGuesses
 * @usage
 *   const wrong = await counter.read(`share:${id}`);
 *   await waitOutGuesses(wrong, 10);            // 0 ms under the limit, then 250 ms per guess over, 2 s at most
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (unit review 2026-12-10, round 9: F-02eef408e1, X-407c1294ba).
 */

/** The wait added for each wrong guess over the limit. */
export const GUESS_DELAY_STEP_MS = 250;
/** The longest wait: what the rightful holder waits at worst while their secret is being guessed. */
export const GUESS_DELAY_MAX_MS = 2000;

/** A window counter's reading: how many wrong guesses, and when the window ends. */
export interface WrongGuesses { count: number; expiresAt: number }

/**
 * The wait for a check, from the target's wrong-guess count in its window: none under `limit`, then
 * one step per guess over it, at most GUESS_DELAY_MAX_MS. An ended window counts as none.
 */
export function guessDelayMs(wrong: WrongGuesses | null, limit: number, now = Date.now()): number {
  if (!wrong || wrong.expiresAt <= now || wrong.count < limit) return 0;
  return Math.min(GUESS_DELAY_MAX_MS, (wrong.count - limit + 1) * GUESS_DELAY_STEP_MS);
}

/** Wait the time guessDelayMs gives, and answer how long that was. */
export async function waitOutGuesses(wrong: WrongGuesses | null, limit: number, now = Date.now()): Promise<number> {
  const ms = guessDelayMs(wrong, limit, now);
  if (ms > 0) await new Promise<void>(resolve => { setTimeout(resolve, ms); });
  return ms;
}
