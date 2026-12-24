/**
 * @file test/unit/list-cuts-defined.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every column cut a page gives the List component (cols="name-desc-doors") has its columns
 *   in a stylesheet. A cut with no rule is no error anywhere: the grid falls back to one column, and
 *   every cell takes a line of its own in any window. Seven lists on four pages were drawn so.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PUBLIC = join(import.meta.dirname, '../../public');
const files = (dir: string, ext: string): string[] => readdirSync(join(PUBLIC, dir), { recursive: true, encoding: 'utf8' })
    .filter(f => f.endsWith(ext)).map(f => join(dir, f));

/** The cuts that have columns: .listing--<cut> in a rule that sets grid-template-columns. */
function definedCuts(css: string): Set<string> {
    const cuts = new Set<string>();
    for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, '').split('}')) {
        const [selector, body] = rule.split('{').slice(-2);
        if (!body?.includes('grid-template-columns')) continue;
        for (const m of selector.matchAll(/\.listing--([a-z0-9-]+)/g)) cuts.add(m[1]);
    }
    return cuts;
}

describe('the column cuts of the List component', () => {
    it('each cut a page names has its columns in a stylesheet', () => {
        const defined = definedCuts(files('css', '.css').map(f => readFileSync(join(PUBLIC, f), 'utf8')).join('\n'));
        const missing: string[] = [];
        let named = 0;
        for (const f of [...files('views', '.js'), ...files('components', '.js')]) {
            for (const m of readFileSync(join(PUBLIC, f), 'utf8').matchAll(/<\$\{List\}[^>]*?\scols="([a-z0-9-]+)"/g)) {
                named++;
                if (!defined.has(m[1])) missing.push(`${f}: ${m[1]}`);
            }
        }
        expect(named).toBeGreaterThan(100);
        expect(missing).toEqual([]);
    });

    it('a cut that is only hidden or padded somewhere does not count as defined', () => {
        expect([...definedCuts('.listing--a-b > div { padding: 0; } @media (x) { .listing--c-d { grid-template-columns: 1fr; } }')]).toEqual(['c-d']);
    });
});
