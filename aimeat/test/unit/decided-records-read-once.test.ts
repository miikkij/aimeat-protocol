/**
 * @file test/unit/decided-records-read-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A public workspace read asks of each of its rows whether a moderator decided against it
 *   (services/classification/decided.ts). The decided records are read into one list and that list is used
 *   until the decisions are read again, so the cost of a row does not grow with the decisions of the node
 *   (security review portion 85, B-7).
 *
 *   USE KEPT: a decision, and its withdrawal, holds from the refresh that brings it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decided-records-read-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, B-7).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/storage/withheld-state.js', async original => {
    const real = await original<typeof import('../../src/storage/withheld-state.js')>();
    return { ...real, withheldForSql: vi.fn(real.withheldForSql) };
});
import { decidedRecordOwner } from '../../src/services/classification/decided.js';
import { memoryTarget } from '../../src/services/classification/label-rows.js';
import { setWithheldState, withheldForSql } from '../../src/storage/withheld-state.js';

const ALICE = 'alice@node';
const row = (i: number) => memoryTarget(ALICE, `organism.o1.ws.w1.docs.d${i}.latest`);
const decision = (i: number) => ({ targetType: 'memory', targetId: `${ALICE}::organism.o1.ws.w1.docs.d${i}.latest` });
const reads = () => vi.mocked(withheldForSql).mock.calls.length;

describe('the decided records of a list of rows', () => {
    beforeEach(() => { vi.mocked(withheldForSql).mockClear(); });
    afterEach(() => { setWithheldState([], [], [], false); });

    it('are read once for 1000 rows', () => {
        setWithheldState([], [decision(7), decision(12)]);
        const kept = Array.from({ length: 1000 }, (_, i) => i).filter(i => decidedRecordOwner(row(i)) === null);
        expect(kept).toHaveLength(998);
        expect(kept).not.toContain(7);
        expect(reads()).toBe(1);
    });

    it('are read once also when nothing is decided', () => {
        setWithheldState(['bob'], []);
        for (let i = 0; i < 1000; i++) expect(decidedRecordOwner(row(i))).toBeNull();
        expect(reads()).toBe(1);
    });

    it('follow every refresh: a new decision holds at once, and a withdrawn one no longer', () => {
        setWithheldState([], [decision(1)]);
        expect(decidedRecordOwner(row(1))).toBe(ALICE);
        expect(decidedRecordOwner(row(2))).toBeNull();
        setWithheldState([], [decision(2)]);
        expect(decidedRecordOwner(row(1))).toBeNull();
        expect(decidedRecordOwner(row(2))).toBe(ALICE);
        setWithheldState([], []);
        expect(decidedRecordOwner(row(2))).toBeNull();
    });
});
