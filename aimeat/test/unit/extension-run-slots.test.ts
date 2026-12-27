/**
 * @file test/unit/extension-run-slots.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node-wide pool of request-driven extension runs and one account's share
 *   (services/extension-record/run-slots.ts; secaudit2026oct22, lead 817):
 *     - past the account's share the next run is refused with a retryable answer naming
 *       extensions.run_slots_per_account, while another account still gets a slot;
 *     - past the node's pool every account is refused, naming extensions.run_slots;
 *     - a released slot is free again, and releasing twice frees it once;
 *     - 0 is no limit on either number;
 *     - on a full pool the free slot goes to the waiting account with the fewest runs in progress.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-run-slots.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-25 — requestExtensionRunSlot, on a controlled clock (Jouni, 2026-12-25).
 *   v1.1.0 — 2026-10-31 — waitExtensionRunSlot (secaudit2026oct31w2 round 10, W2-16).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22, lead 817).
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import {
    EXT_RUN_WAIT_MS, requestExtensionRunSlot, runSlotsInUse, takeExtensionRunSlot, visitorRunShareKey, waitExtensionRunSlot, type RunSlotTurn,
} from '../../src/services/extension-record/run-slots.js';

const cfg = (node: number, perAccount: number) => ({ extensionRunSlots: node, extensionRunSlotsPerAccount: perAccount }) as unknown as AimeatConfig;
type Held = { ok: true; release: () => void };

describe('request-driven extension run slots', () => {
    it('refuses past the account\'s share, naming the setting, and another account still runs', () => {
        const c = cfg(10, 2);
        const a1 = takeExtensionRunSlot(c, 'alice@node-1'), a2 = takeExtensionRunSlot(c, 'alice@node-1');
        expect(a1.ok && a2.ok).toBe(true);
        const a3 = takeExtensionRunSlot(c, 'alice@node-1');
        expect(a3.ok).toBe(false);
        if (!a3.ok) {
            expect(a3.code).toBe('EXTENSION_RUNS_BUSY');
            expect(a3.message).toContain('extensions.run_slots_per_account');
            expect(a3.retryAfterSec).toBeGreaterThan(0);
        }
        const b1 = takeExtensionRunSlot(c, 'bob@node-1');
        expect(b1.ok).toBe(true);
        (a1 as Held).release(); (a2 as Held).release(); (b1 as Held).release();
        expect(runSlotsInUse()).toBe(0);
    });

    it('refuses everyone past the node\'s pool, naming extensions.run_slots', () => {
        const c = cfg(2, 0);
        const held = [takeExtensionRunSlot(c, 'a@n'), takeExtensionRunSlot(c, 'b@n')];
        const third = takeExtensionRunSlot(c, 'c@n');
        expect(third.ok).toBe(false);
        if (!third.ok) expect(third.message).toContain('extensions.run_slots');
        for (const h of held) (h as Held).release();
    });

    it('a released slot is free again, and a second release frees nothing more', () => {
        const c = cfg(1, 1);
        const one = takeExtensionRunSlot(c, 'a@n') as Held;
        one.release(); one.release();
        expect(runSlotsInUse()).toBe(0);
        const two = takeExtensionRunSlot(c, 'a@n');
        expect(two.ok).toBe(true);
        expect(takeExtensionRunSlot(c, 'a@n').ok).toBe(false);
        (two as Held).release();
    });

    it('a visitor\'s share is keyed by IPv6 /64, as the visitor rate limiter keys it (secaudit2026oct26)', () => {
        const c = cfg(10, 1);
        const first = takeExtensionRunSlot(c, visitorRunShareKey('2001:db8:aa:1::1'));
        expect(first.ok).toBe(true);
        // Another host address of the same /64 is the same client.
        expect(takeExtensionRunSlot(c, visitorRunShareKey('2001:db8:aa:1:ffff::2')).ok).toBe(false);
        // Another /64, another IPv4 address and an IPv4-mapped address each keep a share of their own.
        const held = [
            takeExtensionRunSlot(c, visitorRunShareKey('2001:db8:bb:2::1')),
            takeExtensionRunSlot(c, visitorRunShareKey('198.51.100.7')),
            takeExtensionRunSlot(c, visitorRunShareKey('198.51.100.8')),
            takeExtensionRunSlot(c, visitorRunShareKey('::ffff:203.0.113.9')),
        ];
        expect(held.every(h => h.ok)).toBe(true);
        (first as Held).release();
        for (const h of held) (h as Held).release();
        expect(runSlotsInUse()).toBe(0);
    });

    it('0 is no limit on both numbers', () => {
        const c = cfg(0, 0);
        const held = Array.from({ length: 500 }, () => takeExtensionRunSlot(c, 'busy@n'));
        expect(held.every(h => h.ok)).toBe(true);
        for (const h of held) (h as Held).release();
        expect(runSlotsInUse()).toBe(0);
    });

    // secaudit2026oct31w2 round 10 (W2-16): an AI call on an extension provider waits for a slot.
    it('a waiting caller gets the slot when a run ends, and only then', async () => {
        const c = cfg(10, 1);
        const first = takeExtensionRunSlot(c, 'wait@n') as Held;
        let got = false;
        const waiting = waitExtensionRunSlot(c, 'wait@n', { maxWaitMs: 5000 }).then((t) => { got = true; return t; });
        await new Promise(r => setTimeout(r, 20));
        expect(got).toBe(false);
        expect(runSlotsInUse()).toBe(1);
        first.release();
        const turn = await waiting;
        expect(turn.ok).toBe(true);
        expect(runSlotsInUse()).toBe(1);
        (turn as Held).release();
        expect(runSlotsInUse()).toBe(0);
    });

    it('a waiting caller is refused after maxWaitMs, or at once when its signal aborts, naming the setting', async () => {
        const c = cfg(10, 1);
        const held = takeExtensionRunSlot(c, 'full@n') as Held;
        const late = await waitExtensionRunSlot(c, 'full@n', { maxWaitMs: 30 });
        expect(late.ok).toBe(false);
        if (!late.ok) expect(late.message).toContain('extensions.run_slots_per_account');
        const ac = new AbortController();
        const pending = waitExtensionRunSlot(c, 'full@n', { maxWaitMs: 60_000, signal: ac.signal });
        ac.abort();
        expect((await pending).ok).toBe(false);
        held.release();
        expect(runSlotsInUse()).toBe(0);
    });
});

describe('a full pool is handed out in turns between the accounts that wait', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    /** A requested run and what came of it so far. */
    const request = (c: AimeatConfig, account: string) => {
        const r: { account: string; turn: RunSlotTurn | null } = { account, turn: null };
        void requestExtensionRunSlot(c, account).then((t) => { r.turn = t; });
        return r;
    };
    const settle = () => vi.advanceTimersByTimeAsync(0);
    const free = (r: { turn: RunSlotTurn | null }) => { (r.turn as Held).release(); };

    it('four accounts hold all 64 slots and ask for more: the fifth, with nothing running, gets the next free slot', async () => {
        const c = cfg(64, 16);
        const heavy = ['a@n', 'b@n', 'c@n', 'd@n'];
        const running = heavy.flatMap(a => Array.from({ length: 16 }, () => ({ account: a, turn: takeExtensionRunSlot(c, a) as RunSlotTurn | null })));
        expect(runSlotsInUse()).toBe(64);
        const eve = request(c, 'eve@n');
        await settle();
        expect(eve.turn).toBeNull();
        // One of alice's runs ends and her client asks again in the same moment.
        free(running[0]!);
        const again = request(c, 'a@n');
        await settle();
        expect(eve.turn?.ok).toBe(true);
        expect(again.turn).toBeNull();
        // The next slot is hers: she is the only one who waits.
        free(running[1]!);
        await settle();
        expect(again.turn?.ok).toBe(true);
        for (const r of [...running.slice(2), eve, again]) free(r);
        expect(runSlotsInUse()).toBe(0);
    });

    it('the one with the fewest runs goes first, whoever asked first, and equals go in the order they came', async () => {
        const c = cfg(4, 4);
        const running = ['a@n', 'a@n', 'a@n', 'b@n'].map(a => ({ account: a, turn: takeExtensionRunSlot(c, a) as RunSlotTurn | null }));
        const order: string[] = [];
        const wait = (account: string) => requestExtensionRunSlot(c, account).then((t) => { order.push(account); return t; });
        const waits = [wait('a@n'), wait('b@n'), wait('eve@n'), wait('frank@n')];
        await settle();
        for (const r of running) { free(r); await settle(); }
        // alice's three have ended by the third release, so she then has none and came first.
        expect(order).toEqual(['eve@n', 'frank@n', 'a@n', 'b@n']);
        for (const w of waits) ((await w) as Held).release();
        expect(runSlotsInUse()).toBe(0);
    });

    it('a run waits 10 seconds for its turn and is then refused as before, naming extensions.run_slots', async () => {
        const c = cfg(1, 0);
        const held = takeExtensionRunSlot(c, 'a@n') as Held;
        const bob = request(c, 'b@n');
        await vi.advanceTimersByTimeAsync(EXT_RUN_WAIT_MS - 1);
        expect(bob.turn).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        expect(bob.turn).toMatchObject({ ok: false, code: 'EXTENSION_RUNS_BUSY', message: expect.stringContaining('(the operator setting extensions.run_slots)') as string });
        // The one who gave up holds no place: the slot is free for the next.
        held.release();
        expect(runSlotsInUse()).toBe(0);
        const next = request(c, 'c@n');
        await settle();
        free(next);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('an account past its own share is refused at once, and its waiting runs stay within the share', async () => {
        const c = cfg(3, 2);
        const running = ['a@n', 'a@n', 'b@n'].map(a => ({ account: a, turn: takeExtensionRunSlot(c, a) as RunSlotTurn | null }));
        const third = request(c, 'a@n');
        await settle();
        expect(third.turn).toMatchObject({ ok: false, message: expect.stringContaining('extensions.run_slots_per_account') as string });
        // bob has one running, so one of his may wait and the next is refused at once.
        const waits = request(c, 'b@n');
        const over = request(c, 'b@n');
        await settle();
        expect(waits.turn).toBeNull();
        expect(over.turn).toMatchObject({ ok: false });
        free(running[0]!);
        await settle();
        expect(waits.turn?.ok).toBe(true);
        for (const r of [running[1]!, running[2]!, waits]) free(r);
        expect(runSlotsInUse()).toBe(0);
    });

    it('a waiting run whose own share is full keeps its place and holds nobody else back', async () => {
        const c = cfg(2, 1);
        const alice = takeExtensionRunSlot(c, 'a@n') as Held;
        const bob = takeExtensionRunSlot(c, 'b@n') as Held;
        // An AI call of alice's waits on her own share.
        const ai = waitExtensionRunSlot(c, 'a@n', { maxWaitMs: 60_000 });
        const eve = request(c, 'eve@n');
        bob.release();
        await settle();
        expect(eve.turn?.ok).toBe(true);
        alice.release();
        const turn = await ai;
        expect(turn.ok).toBe(true);
        (turn as Held).release(); free(eve);
        expect(runSlotsInUse()).toBe(0);
    });
});
