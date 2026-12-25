/**
 * @file test/unit/unit-choice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `pnpm test:changed` runs the tests that read a changed file and the ones that ran a changed
 *   function, beside the closest by import: what a test's source reads (scripts/lib/unit-reads.ts) and which
 *   of them run (scripts/lib/unit-choice.ts). The first case is the one main found red after a push: a new
 *   E2E suite, and the unit test that holds the suites to a list.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ORDINARY, SLOW_SECONDS, chooseUnitFiles, readerCap, runnerCap } from '../../scripts/lib/unit-choice.js';
import type { UseOnRecord } from '../../scripts/lib/unit-green.js';
import { readHits, unitReads, withoutImports } from '../../scripts/lib/unit-reads.js';
import { UNIT_CAP } from '../../scripts/lib/unit-use.js';

const unit = (name: string): string => `test/unit/${name}.test.ts`;

describe('what a test reads, from its source', () => {
    let root: string;
    let aimeat: string;
    const put = (path: string, text = ''): void => { mkdirSync(dirname(join(aimeat, path)), { recursive: true }); writeFileSync(join(aimeat, path), text); };
    /** The changed files that the test with this source reads; `graph` has what it imports. */
    const hits = (source: string, changed: string[], graph: Record<string, string[]> = {}): string[] => {
        put(unit('t'), source);
        return readHits(unitReads(aimeat, new Map(Object.entries(graph))), changed).get(unit('t')) ?? [];
    };
    beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'aimeat-unit-reads-')); aimeat = join(root, 'aimeat'); });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('holds a list that a module of the scripts reads for it, and a suite that joins the folder the module lists', () => {
        put('test/cli-lane-suites.txt');
        put('scripts/lib/suites.ts', "const TEST_DIR = join(process.cwd(), 'test');\nexport const suites = () => readdirSync(TEST_DIR);\nexport const lane = () => readFileSync(join(TEST_DIR, 'cli-lane-suites.txt'));");
        const graph = { [unit('t')]: ['scripts/lib/suites.ts'] };
        expect(hits('suites();', ['aimeat/test/e2e-new.ts', 'aimeat/test/cli-lane-suites.txt', 'aimeat/src/a.ts'], graph)).toEqual(['aimeat/test/e2e-new.ts', 'aimeat/test/cli-lane-suites.txt']);
    });

    it('holds a path built from parts, through the constants, a URL and a template', () => {
        const changed = ['aimeat/src/routes/orders.ts', 'aimeat/public/css/theme.css', 'aimeat/locales/fi.json', 'openapi.yaml'];
        expect(hits("const SRC = join(__dirname, '..', '..', 'src');\nreadFileSync(join(SRC, 'routes', 'orders.ts'));", changed)).toEqual([changed[0]]);
        expect(hits("const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));\nreadFileSync(path.join(PUBLIC, 'css', 'theme.css'));", changed)).toEqual([changed[1]]);
        expect(hits("readFileSync(`${process.cwd()}/locales/fi.json`);", changed)).toEqual([changed[2]]);
        expect(hits("const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');\nreadFileSync(path.join(REPO, 'openapi.yaml'));", changed)).toEqual([changed[3]]);
    });

    it('holds a folder under which it builds a path or which it lists, and the start of a name', () => {
        put('src/routes/keep.ts');
        const changed = ['aimeat/src/routes/orders.ts', 'aimeat/src/services/orders.ts', 'aimeat/test/e2e-orders-one.ts', 'aimeat/test/e2e-other.ts'];
        expect(hits("for (const f of names) readFileSync(join(process.cwd(), 'src', 'routes', f));", changed)).toEqual([changed[0]]);
        expect(hits("readdirSync(join(process.cwd(), 'src', 'routes'));", changed)).toEqual([changed[0]]);
        expect(hits("readFileSync(join(process.cwd(), 'test', `e2e-orders-${part}.ts`));", changed)).toEqual([changed[2]]);
    });

    it('holds nothing for the package folder alone, for a join of words and for a temporary folder', () => {
        const changed = ['aimeat/src/a.ts', 'aimeat/a/b.ts', 'package.json'];
        expect(hits("const at = join(process.cwd(), name);\nconst words = ['a', 'b'].join('/');\nconst dir = join(tmpdir(), 'src');\nreaddirSync(process.cwd());", changed)).toEqual([]);
    });

    it('leaves a file the test imports to the import graph', () => {
        const graph = new Map([[unit('t'), ['src/a.ts']], ['src/a.ts', ['src/b.ts']]]);
        expect(withoutImports(new Map([[unit('t'), ['aimeat/src/b.ts', 'aimeat/data/list.txt']], [unit('u'), ['aimeat/src/b.ts']]]), graph)).toEqual(new Map([[unit('t'), ['aimeat/data/list.txt']], [unit('u'), ['aimeat/src/b.ts']]]));
        expect(withoutImports(new Map([[unit('t'), ['aimeat/src/b.ts']]]), graph).size).toBe(0);
    });
});

describe('the unit files chosen for a change', () => {
    const many = (name: string, n: number): string[] => Array.from({ length: n }, (_, i) => unit(`${name}-${String(i).padStart(3, '0')}`));
    const use = (o: Partial<UseOnRecord>): UseOnRecord => ({ read: [], ran: [], loaded: 1, ...o });
    const LIST = 'aimeat/test/list.txt';
    const SRC = 'aimeat/src/a.ts';
    const choose = (o: { tests: string[]; changed: string[]; reached?: string[]; reads?: Record<string, string[]>; onRecord?: Record<string, UseOnRecord>; graph?: Record<string, string[]> }): ReturnType<typeof chooseUnitFiles> =>
        chooseUnitFiles({ graph: new Map(Object.entries(o.graph ?? {})), tests: o.tests, reached: o.reached ?? [], changed: o.changed, reads: new Map(Object.entries(o.reads ?? {})), onRecord: new Map(Object.entries(o.onRecord ?? {})) });

    it('hold the one test that reads a changed list, among many that read the whole source', () => {
        const all = many('reads-all', 100);
        const c = choose({ tests: [...all, unit('z-list')], changed: [SRC, LIST], onRecord: { ...Object.fromEntries(all.map(t => [t, use({ read: [SRC] })])), [unit('z-list')]: use({ read: [LIST] }) } });
        expect(c.readers[0]).toBe(unit('z-list'));
        expect(c.run).toHaveLength(ORDINARY);
        expect(c.left).toBe(101 - ORDINARY);
    });

    it('hold a test that ran a changed function, the one that loads the least first', () => {
        const servers = many('server', 100);
        const c = choose({ tests: [...servers, unit('z-small')], changed: [SRC], onRecord: Object.fromEntries([...servers, unit('z-small')].map(t => [t, use({ ran: [`${SRC}#f`], loaded: t === unit('z-small') ? 5 : 900 })])) });
        expect(c.runners[0]).toBe(unit('z-small'));
        expect(c.runners).toHaveLength(runnerCap(1));
    });

    it('ask the source of a test only when no record speaks for it', () => {
        const c = choose({ tests: [unit('recorded'), unit('new')], changed: [LIST], reads: { [unit('recorded')]: [LIST], [unit('new')]: [LIST] }, onRecord: { [unit('recorded')]: use({}) } });
        expect(c.run).toEqual([unit('new')]);
    });

    it('leave a slow reader and runner to CI, unless the change holds it or it is close by import', () => {
        const onRecord = { [unit('gates')]: use({ read: [LIST], seconds: SLOW_SECONDS + 1 }), [unit('quick')]: use({ read: [LIST], seconds: SLOW_SECONDS }) };
        const tests = Object.keys(onRecord);
        expect(choose({ tests, changed: [LIST], onRecord })).toMatchObject({ run: [unit('quick')], slow: [unit('gates')], left: 1 });
        expect(choose({ tests, changed: [LIST, `aimeat/${unit('gates')}`], onRecord })).toMatchObject({ run: tests, slow: [], left: 0 });
        expect(choose({ tests, changed: [LIST, SRC], onRecord, reached: [unit('gates')], graph: { 'src/a.ts': [], [unit('gates')]: ['src/a.ts'] } })).toMatchObject({ run: tests, slow: [] });
    });

    it('hold every test of the change itself and the closest by import, beside the readers', () => {
        const own = many('own', 60);
        const near = many('near', 30);
        const c = choose({ tests: [...own, ...near, unit('list')], changed: [SRC, LIST, ...own.map(t => `aimeat/${t}`)], reached: near, graph: { 'src/a.ts': [], ...Object.fromEntries(near.map(t => [t, ['src/a.ts']])) }, reads: { [unit('list')]: [LIST] } });
        for (const t of [...own, unit('list')]) expect(c.run).toContain(t);
        expect(c.near).toHaveLength(own.length + UNIT_CAP);
        expect(c.left).toBe(near.length - UNIT_CAP);
    });

    it('grow with the change, up to a ceiling', () => {
        expect([1, 60, 90, 500].map(readerCap)).toEqual([20, 20, 30, 50]);
        expect([1, 30, 500].map(runnerCap)).toEqual([10, 30, 50]);
    });
});
