/**
 * @file test/unit/guess-delay.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description guessDelayMs (src/utils/guess-delay.ts): no wait under the limit or after the window,
 *   one step per wrong guess over it, never past the cap.
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (unit review 2026-12-10, round 9).
 */
import { describe, expect, it } from 'vitest';
import { GUESS_DELAY_MAX_MS, GUESS_DELAY_STEP_MS, guessDelayMs } from '../../src/utils/guess-delay.js';

const now = 1_000_000;
const live = (count: number) => ({ count, expiresAt: now + 60_000 });

describe('guessDelayMs', () => {
  it('waits nothing with no count, under the limit, or after the window ended', () => {
    expect(guessDelayMs(null, 10, now)).toBe(0);
    expect(guessDelayMs(live(9), 10, now)).toBe(0);
    expect(guessDelayMs({ count: 500, expiresAt: now }, 10, now)).toBe(0);
  });
  it('waits one step at the limit and one more per guess over it', () => {
    expect(guessDelayMs(live(10), 10, now)).toBe(GUESS_DELAY_STEP_MS);
    expect(guessDelayMs(live(12), 10, now)).toBe(3 * GUESS_DELAY_STEP_MS);
  });
  it('never waits past the cap', () => {
    expect(guessDelayMs(live(10_000), 10, now)).toBe(GUESS_DELAY_MAX_MS);
  });
});
