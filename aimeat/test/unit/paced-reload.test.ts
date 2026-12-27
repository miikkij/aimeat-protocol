/**
 * @file test/unit/paced-reload.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a page that shows many lists reads them again after live events (public/js/paced-reload.js):
 *   soon after the first event, also when events keep coming, and with a pause after each read.
 * @usage cd aimeat && pnpm exec vitest run test/unit/paced-reload.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { pacedReload } from '../../public/js/paced-reload.js';

describe('pacedReload', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    /** A read that takes `ms`, and the times it began. */
    const reader = (ms: number) => {
        const began: number[] = [];
        const start = Date.now();
        return { began, read: () => { began.push(Date.now() - start); return new Promise<void>(r => { setTimeout(r, ms); }); } };
    };
    const every = async (ms: number, times: number, act: () => void) => {
        for (let i = 0; i < times; i++) { act(); await vi.advanceTimersByTimeAsync(ms); }
    };

    it('reads once for a burst of events', async () => {
        const { began, read } = reader(100);
        const reload = pacedReload(read, { waitMs: 1500, pauseMs: 10_000 });
        await every(100, 5, reload.soon);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(began).toEqual([1500]);
    });

    it('reads although an event comes every second, and pauses after each read', async () => {
        const { began, read } = reader(2000);
        const reload = pacedReload(read, { waitMs: 1500, pauseMs: 10_000 });
        await every(1000, 40, reload.soon);
        expect(began.length).toBeGreaterThanOrEqual(3);
        expect(began[0]).toBe(1500);
        for (let i = 1; i < began.length; i++) expect(began[i]! - began[i - 1]!).toBeGreaterThanOrEqual(12_000);
    });

    it('an event during a read gives one more read, never two at a time', async () => {
        let open = 0; let most = 0; let reads = 0;
        const reload = pacedReload(async () => {
            reads++; open++; most = Math.max(most, open);
            await new Promise<void>(r => { setTimeout(r, 5000); });
            open--;
        }, { waitMs: 1500, pauseMs: 10_000 });
        reload.soon();
        await vi.advanceTimersByTimeAsync(2000);
        reload.soon();
        await vi.advanceTimersByTimeAsync(60_000);
        expect({ reads, most }).toEqual({ reads: 2, most: 1 });
    });

    it('goes on after a read that failed', async () => {
        let reads = 0;
        const reload = pacedReload(async () => { reads++; throw new Error('no answer'); }, { waitMs: 1500, pauseMs: 10_000 });
        reload.soon();
        await vi.advanceTimersByTimeAsync(2000);
        reload.soon();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(reads).toBe(2);
    });

    it('stop() ends it, also while a read is open', async () => {
        const { began, read } = reader(1000);
        const reload = pacedReload(read, { waitMs: 1500, pauseMs: 10_000 });
        reload.soon();
        await vi.advanceTimersByTimeAsync(2000);
        reload.soon();
        reload.stop();
        reload.soon();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(began).toEqual([1500]);
    });
});
