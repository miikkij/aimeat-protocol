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
 *
 *   checkGuessedSecret is the whole check every guessed secret asks: the caller's hard limit, the
 *   secret's own wait, the comparison and the two counts on a miss. The share unlock, the secret-share
 *   pickup code and an app's access code (services/app-access/access-code.ts) call it.
 * @structure GUESS_DELAY_STEP_MS · GUESS_DELAY_MAX_MS · guessDelayMs · waitOutGuesses · GuessedSecret ·
 *   GuessOutcome · checkGuessedSecret
 * @usage
 *   const wrong = await counter.read(`share:${id}`);
 *   await waitOutGuesses(wrong, 10);            // 0 ms under the limit, then 250 ms per guess over, 2 s at most
 *   const out = await checkGuessedSecret({ kind, windowMs, item: { key, limit: 10 }, caller: { key: callerKey, limit: 10 } }, () => same(a, b));
 * @version-history
 *   v1.1.1 — 2026-12-16 — checkGuessedSecret takes the caller's and the secret's count before the
 *     comparison and gives both back on a match; read first and counted after, wrong guesses sent at
 *     the same moment were all compared and none waited (security review portion 22, change-prover).
 *   v1.1.0 — 2026-12-16 — checkGuessedSecret: the one check the share unlock, the pickup code and the
 *     app access code ask; the app access code had no count at all (security review portion 22,
 *     F-b23b94a075, Q2).
 *   v1.0.0 — 2026-12-12 — Initial (unit review 2026-12-10, round 9: F-02eef408e1, X-407c1294ba).
 */
import { windowCounter } from '../services/ephemeral-claims.js';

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

/** One check of a guessed secret, as checkGuessedSecret counts it. */
export interface GuessedSecret {
  /** The window counter kind (services/ephemeral-claims.ts) both counts are kept under. */
  kind: string;
  /** How long a wrong guess counts. */
  windowMs: number;
  /**
   * The secret's own count: wrong guesses from every caller. Past `limit` each check on it waits
   * before the comparison and none is refused. `countMiss` false: a miss is not counted (a target
   * that holds no secret to guess).
   */
  item: { key: string; limit: number; countMiss?: boolean };
  /** The caller's count: past `limit` wrong guesses that caller is refused until the window ends. Null: none. */
  caller: { key: string; limit: number } | null;
}

/** The answer: the secret matched, did not, or the caller is past its limit and nothing was compared. */
export type GuessOutcome = 'match' | 'wrong' | 'too-many';

/**
 * The one check of a secret a caller guesses (a share password, a pickup code, an app's access code):
 * the check is counted against the caller first, and a caller past its limit is refused before
 * anything is compared; then it is counted against the secret, whose earlier misses decide the wait
 * (waitOutGuesses), and `matches` compares. A match gives both counts back, so only misses stay
 * counted. A delay alone does not slow guesses sent in parallel, so the caller's hard limit is what
 * bounds them; the secret's count never refuses, so the right secret always opens for a caller under
 * its limit.
 */
export async function checkGuessedSecret(check: GuessedSecret, matches: () => boolean | Promise<boolean>): Promise<GuessOutcome> {
  const counter = windowCounter(check.kind);
  // Each count is taken BEFORE the comparison and given back on a match. Read first and counted
  // after, checks sent at the same moment all passed the read before any count landed: forty wrong
  // codes from one caller were all compared, and none of them waited (security review portion 22,
  // change-prover). The counter's bump is one atomic statement, so each check sees its own place.
  if (check.caller) {
    const mine = await counter.bump(check.caller.key, { windowMs: check.windowMs });
    if (mine.count > check.caller.limit) {
      await counter.release(check.caller.key);
      return 'too-many';
    }
  }
  const countsItem = check.item.countMiss !== false;
  const item = countsItem ? await counter.bump(check.item.key, { windowMs: check.windowMs }) : await counter.read(check.item.key);
  // The wait is that of the wrong guesses before this one, as when the count was read.
  await waitOutGuesses(item && countsItem ? { count: item.count - 1, expiresAt: item.expiresAt } : item, check.item.limit);
  if (await matches()) {
    if (countsItem) await counter.release(check.item.key);
    if (check.caller) await counter.release(check.caller.key);
    return 'match';
  }
  return 'wrong';
}
