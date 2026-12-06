/**
 * @file test/unit/e2e-lane-midnight-wait.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The E2E runner starts no suite in the minute before or after 00:00 UTC, when the node's
 *   daily allowance changes every balance (test/run-e2e-lane.ts midnightJobsWaitMs).
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial: e2e-concurrency ran at 00:00:01 and read the allowance as a double-spend.
 */
import { describe, expect, it } from 'vitest';
import { midnightJobsWaitMs } from '../run-e2e-lane.js';

const at = (iso: string) => new Date(iso);

describe('the E2E runner waits out the daily jobs at 00:00 UTC', () => {
    it('a suite at 00:00:01 waits until 00:01:00', () => {
        expect(midnightJobsWaitMs(at('2026-12-06T00:00:01.000Z'))).toBe(59_000);
    });

    it('a suite at 23:59:30 waits until 00:01:00', () => {
        expect(midnightJobsWaitMs(at('2026-12-05T23:59:30.000Z'))).toBe(90_000);
    });

    it('a suite at any other time starts at once', () => {
        expect(midnightJobsWaitMs(at('2026-12-05T23:58:59.999Z'))).toBe(0);
        expect(midnightJobsWaitMs(at('2026-12-06T00:01:00.000Z'))).toBe(0);
        expect(midnightJobsWaitMs(at('2026-12-06T12:00:00.000Z'))).toBe(0);
    });
});
