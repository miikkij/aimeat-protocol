/**
 * @file test/unit/profile-links-name-a-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every `/v1/profile?tab=<id>` link the server writes (a notice, a mail, an answer) names a
 *   page of Settings & Controls. An id no page has opens the overview with no word about why: until
 *   2026-12-25 the notices of a consent and of a limit on the account did that.
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial. Red on `data-wallet`, `datawallet`, `inbox` and `connections`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const root = join(import.meta.dirname, '../..');

it('every link to a Settings & Controls page names a page there is', () => {
    const shell = readFileSync(join(root, 'public/views/profile.js'), 'utf8');
    const pages = new Set([...shell.matchAll(/^ {2}\{ id: '([^']+)'/gm)].map(m => m[1]));
    expect(pages.size).toBeGreaterThan(40);
    // Old ids lead to a page too, and the two files that read the address know the same ones.
    const aliasesOf = (file: string) => /const TAB_ALIASES = \{([^}]+)\}/.exec(readFileSync(join(root, 'public/views', file), 'utf8'))![1];
    expect(aliasesOf('profile/landing-page.js')).toBe(aliasesOf('profile.js'));
    for (const [, from, to] of aliasesOf('profile.js').matchAll(/'?([\w-]+)'?: '(\w+)'/g)) {
        expect(pages.has(to), `${from} leads to ${to}`).toBe(true);
        pages.add(from);
    }
    const wrong: string[] = [];
    for (const entry of readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })) {
        if (!/\.(ts|js)$/.test(entry) || /[\\/]dist[\\/]|generated/.test(entry)) continue;
        const text = readFileSync(join(root, 'src', entry), 'utf8').replace(/^\s*\*.*$/gm, '');
        for (const m of text.matchAll(/\/v1\/profile\?tab=([A-Za-z-]+)/g)) {
            if (!pages.has(m[1])) wrong.push(`${entry}: ${m[1]}`);
        }
    }
    expect(wrong).toEqual([]);
});
