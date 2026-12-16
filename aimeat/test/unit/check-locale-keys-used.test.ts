/**
 * @file test/unit/check-locale-keys-used.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof that `pnpm check:locale-keys-used` finds a t() call whose literal key
 *   locales/en.json lacks, on the line that put `common.remove` on screen (public/components/Mark.js,
 *   2026-12-16), and stays quiet on a key that exists, a key built at run time, a `t` that is a
 *   method of something else, and a call inside a comment or a string.
 * @usage cd aimeat && pnpm exec vitest run test/unit/check-locale-keys-used.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-16 -- Initial, with the gate (pitfall review 2026-12-16, group A item 1).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { literalKeys, missingKeys, stringLeaves } from '../../scripts/check-locale-keys-used.js';

const EN = { common: { cancel: 'Cancel', delete: 'Delete' }, offers: { title: 'Offers', empty: { line: 'None yet' } } };
const leaves = stringLeaves(EN);
const missing = (src: string): string[] => missingKeys('public/x.js', src, leaves).map(f => `${f.line} ${f.key}`);

describe('check:locale-keys-used', () => {
    it('finds the Mark.js line as it was before 2026-12-16', () => {
        expect(missing("const what = removeLabel || t('common.remove');")).toEqual(['1 common.remove']);
    });

    it('reads a key inside an htm template and a template literal with no substitution', () => {
        expect(missing('return html`<p>${t(`offers.nope`)}</p><b>${t("offers.title")}</b>`;')).toEqual(['1 offers.nope']);
    });

    it('takes only string leaves: an object key is a miss, a nested leaf is not', () => {
        expect(missing("t('offers.empty'); t('offers.empty.line');")).toEqual(['1 offers.empty']);
    });

    it('stays quiet on a runtime key, another object\'s t, a comment and a string', () => {
        const src = [
            "t(`offers.${kind}`);",
            't(key);',
            "i18n.t('nope.one');",
            "// t('nope.two')",
            "const s = \"t('nope.three')\";",
        ].join('\n');
        expect(literalKeys('public/x.js', src)).toEqual([]);
    });

    it('the real en.json has common.remove now', () => {
        const real = stringLeaves(JSON.parse(readFileSync(new URL('../../locales/en.json', import.meta.url), 'utf8')));
        expect(real.has('common.remove')).toBe(true);
    });
});
