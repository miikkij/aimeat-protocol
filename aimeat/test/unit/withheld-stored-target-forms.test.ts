/**
 * @file test/unit/withheld-stored-target-forms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A report an operator upheld before a target's id had one form still hides what it names, with
 *   moderation.hide_closed_content on: a post stored with its board, an action stored without its provider.
 *   An action id that several providers use names none of them, so it hides none.
 * @usage cd aimeat && pnpm exec vitest run test/unit/withheld-stored-target-forms.test.ts
 * @version-history
 *   2026-12-27 — Initial (consumer accounts phase 5).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { startWithheldSync, stopWithheldSync } from '../../src/services/moderation/withheld.js';
import { contentWithheld } from '../../src/storage/withheld.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';

const ALICE = 'alice@node-test', BOB = 'bob@node-test';
const stored = [
    { targetType: 'board_post', targetId: 'board-1::post-1' },
    { targetType: 'action', targetId: 'only-alice' },
    { targetType: 'action', targetId: 'both' },
    { targetType: 'action', targetId: `${ALICE}::named` },
];
const actions = [
    { id: 'only-alice', providerGaii: ALICE }, { id: 'named', providerGaii: ALICE }, { id: 'named', providerGaii: BOB },
    { id: 'both', providerGaii: ALICE }, { id: 'both', providerGaii: BOB },
];
const storage = {
    listDisabledOwnerNames: async () => [], listActionedTargets: async () => stored, listActions: async () => actions,
    listExtensions: async () => [], listExtensionInstances: async () => [],
} as unknown as Storage;

beforeAll(() => startWithheldSync(storage, { hideClosedContent: true, nodeId: 'node-test' }));
afterAll(() => { stopWithheldSync(); setWithheldState([], [], [], false); });

describe('a decision stored in an older form of the id', () => {
    it('hides the post it names with its board', () => {
        expect(contentWithheld(BOB, 'board_post', 'post-1')).toBe(true);
        expect(contentWithheld(BOB, 'board_post', 'post-2')).toBe(false);
    });
    it('hides the action of the one provider who has it, asked with or without the provider', () => {
        expect(contentWithheld(ALICE, 'action', 'only-alice')).toBe(true);
        expect(contentWithheld(ALICE, 'action', `${ALICE}::only-alice`)).toBe(true);
    });
    it('FAILURE: hides nobody\'s action by an id several providers use, and one named with its provider hides that one alone', () => {
        expect([contentWithheld(ALICE, 'action', 'both'), contentWithheld(BOB, 'action', 'both')]).toEqual([false, false]);
        expect([contentWithheld(ALICE, 'action', 'named'), contentWithheld(BOB, 'action', 'named')]).toEqual([true, false]);
    });
});
