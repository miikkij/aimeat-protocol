/**
 * @file test/unit/pacing-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The old names of a pacing amount work in the release that announces them and are gone in the
 *   next one (Core PACE-11, HTTP-07). Each case runs as a version before PACING_NAMES_REMOVED_IN and as it.
 * @structure taking an amount · answers · the code of a changed amount · a board's rules
 * @usage cd aimeat && pnpm exec vitest run test/unit/pacing-names.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const running = vi.hoisted(() => ({ version: '' }));
vi.mock('../../src/utils/version.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    getSoftwareVersion: () => running.version,
}));

import { PACING_NAMES_REMOVED_IN } from '../../src/config/pacing.js';
import { boardRulesBlock, normalizeBoardRules } from '../../src/services/boards/write.js';
import { PACING_NAMES, oldNamesAnswered, pacingChangedCode, takeAmount, withOldName } from '../../src/services/morsel/pacing-names.js';
import { requestContext } from '../../src/utils/logger.js';

/** What `run` answers and the response headers it set, as inside an HTTP request. */
const inRequest = <T>(run: () => T): { out: T; headers: Record<string, string> } => {
    const headers: Record<string, string> = {};
    const out = requestContext.run({ setHeader: (n: string, v: string) => { headers[n] = v; } } as never, run);
    return { out, headers };
};

describe('in the release that announces the change', () => {
    beforeEach(() => { running.version = '5.1.0'; });

    it('the new name is taken with no notice, and wins over the old one', () => {
        const { out, headers } = inRequest(() => takeAmount({ max_toll_morsels: 4, max_cost: 9 }, PACING_NAMES.postLimit));
        expect(out).toEqual({ ok: true, value: 4, used: 'max_toll_morsels' });
        expect(headers).toEqual({});
    });

    it('the old name is taken, and the response names the release that removes it', () => {
        const { out, headers } = inRequest(() => takeAmount({ max_cost: 9 }, PACING_NAMES.postLimit));
        expect(out).toEqual({ ok: true, value: 9, used: 'max_cost' });
        expect(headers).toMatchObject({ Deprecation: 'true', 'X-AIMEAT-Removed-In': PACING_NAMES_REMOVED_IN });
    });

    it('a request with no amount is no use of an old name', () => {
        const { out, headers } = inRequest(() => takeAmount({ title: 'x' }, PACING_NAMES.postLimit));
        expect(out).toMatchObject({ ok: true, value: undefined });
        expect(headers).toEqual({});
    });

    it('an answer carries both names, and a caller of the old name reads the code it knows', () => {
        expect(oldNamesAnswered()).toBe(true);
        expect(withOldName(PACING_NAMES.boardPost, 3)).toEqual({ toll_morsels: 3, post_cost: 3 });
        expect([pacingChangedCode(true), pacingChangedCode(false)]).toEqual(['PRICE_CHANGED', 'PACING_CHANGED']);
    });

    it("a board's rules take each name, and 0 is an amount", () => {
        for (const name of ['toll_morsels', 'post_cost', 'postCost']) {
            const r = normalizeBoardRules({ [name]: 0 });
            expect(r).toMatchObject({ ok: true, rules: { postCost: 0 } });
            expect(boardRulesBlock(r as never)).toEqual({ toll_morsels: 0, post_cost: 0 });
        }
        expect(normalizeBoardRules({ toll_morsels: -1 })).toMatchObject({ ok: false, status: 400 });
        expect(normalizeBoardRules({ toll_morsels: 'five' })).toMatchObject({ ok: false, status: 400 });
    });
});

describe('from the release that removes them', () => {
    beforeEach(() => { running.version = PACING_NAMES_REMOVED_IN; });

    it('a request with an old name is refused and told the new one', () => {
        for (const [field, old] of [[PACING_NAMES.postLimit, 'max_cost'], [PACING_NAMES.boardPost, 'post_cost'], [PACING_NAMES.contract, 'new_price_per_call']] as const) {
            const r = takeAmount({ [old]: 1 }, field);
            expect(r).toMatchObject({ ok: false, status: 400, code: 'MORSEL_PRICE_REMOVED' });
            expect((r as { message: string }).message).toContain(field.name);
        }
        expect(normalizeBoardRules({ post_cost: 1 })).toMatchObject({ ok: false, status: 400, code: 'MORSEL_PRICE_REMOVED' });
    });

    it('the new name works, and no answer carries an old one', () => {
        expect(takeAmount({ max_toll_morsels: 4 }, PACING_NAMES.postLimit)).toMatchObject({ ok: true, value: 4 });
        expect(boardRulesBlock(normalizeBoardRules({ toll_morsels: 3 }) as never)).toEqual({ toll_morsels: 3 });
        expect(oldNamesAnswered()).toBe(false);
        expect([pacingChangedCode(true), pacingChangedCode(false)]).toEqual(['PACING_CHANGED', 'PACING_CHANGED']);
    });
});
