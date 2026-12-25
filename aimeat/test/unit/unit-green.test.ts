/**
 * @file test/unit/unit-green.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a unit file may be left out of a run (scripts/lib/unit-green.ts): only when nothing
 *   it ran or read has changed since it was green. The names the parser gives to functions are held to
 *   the names V8 reports, because a name the two spell differently would hide a change.
 * @version-history
 *   v1.1.0 — 2026-12-25 — What a record says a test used of a change (usesOnRecord), and how long it is kept.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changeBetween, kindOf, pruneGreen, saveGreen, selectUnproven, unitsOf, usesOnRecord, type RawRecord } from '../../scripts/lib/unit-green.js';

const FORMS = `
    export function declared() { return 1; }
    export async function asynchronous() { return 1; }
    export function* generator() { yield 1; }
    export const arrow = () => 1;
    const expression = function () { return 1; };
    const named = function own() { return 1; };
    export class Thing {
        field = 1;
        constructor() { this.field = 2; }
        method() { return this.#hidden(); }
        static make() { return new Thing(); }
        #hidden() { return 1; }
        get value() { return 1; }
        set value(v: number) { this.field = v; }
        async 'quoted name'() { return 1; }
    }
    export const table = { short() { return 1; }, long: () => 1, old: function () { return 1; }, get got() { return 1; } };
    export const run = () => { declared(); void asynchronous(); [...generator()]; arrow(); expression(); named();
        const t = Thing.make(); t.method(); t.value = t.value; void t['quoted name'](); table.short(); table.long(); table.old(); void table.got; };
    run();
`;

describe('the functions of a source file', () => {
    it('have the names V8 reports for them', async () => {
        const session = new Session();
        session.connect();
        session.post('Profiler.enable');
        session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
        const ts = (await import('typescript')).default;
        const js = ts.transpileModule(FORMS, { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText.replace(/^export /gm, '');
        vm.runInThisContext(`(() => {${js}})()`, { filename: 'forms-under-test.js' });
        let ran: string[] = [];
        session.post('Profiler.takePreciseCoverage', (_e, r) => {
            ran = r.result.find(s => s.url === 'forms-under-test.js')!.functions.filter(f => f.functionName && f.ranges[0]!.count > 0).map(f => f.functionName);
        });
        session.disconnect();
        const names = [...unitsOf(FORMS, 'forms.ts')!.units.keys()];
        expect(names.sort()).toEqual(['#hidden', 'Thing', 'arrow', 'asynchronous', 'declared', 'expression', 'generator', 'get got', 'get value', 'long', 'make', 'method', 'old', 'own', 'quoted name', 'run', 'set value', 'short'].sort());
        for (const n of names) expect(ran, n).toContain(n);
    });

    it('leave constants, class fields and unnamed callbacks in the code outside', () => {
        const u = unitsOf(`const LIMIT = 5; class A { size = 7; } list.map(x => x + 9); let late; late = () => 11;`, 'a.ts')!;
        expect([...u.units.keys()]).toEqual([]);
        for (const n of ['5', '7', '9', '11']) expect(u.outside).toContain(n);
    });

    it('is null for a file that does not parse', () => {
        expect(unitsOf('function (', 'a.ts')).toBeNull();
    });
});

describe('what changed between two versions', () => {
    const was = `import { x } from './x.js';\nexport const LIMIT = 5;\n/** Doc. */\nexport function a(n: number) { return n + LIMIT; }\nexport function b() { return x(); }\nclass C { one() { return 1; } }\n`;
    const names = (now: string): string[] | 'outside' => { const c = changeBetween(was, now, 'f.ts'); return c.outside ? 'outside' : [...c.names]; };

    it('is the one function whose code changed', () => {
        expect(names(was.replace('n + LIMIT', 'n - LIMIT'))).toEqual(['a']);
        expect(names(was.replace('return 1', 'return 2'))).toEqual(['one']);
    });
    it('is nothing for a comment, a type, an import line and a new function', () => {
        expect(names(was.replace('Doc.', 'Other words.').replace('n: number', 'n: 1 | 2').replace(`{ x }`, `{ x, y }`))).toEqual([]);
        expect(names(`${was}export function fresh() { return 3; }\nexport const alsoFresh = () => 4;\n`)).toEqual([]);
    });
    it('is a removed function by its name', () => {
        expect(names(was.replace('export function b() { return x(); }\n', ''))).toEqual(['b']);
    });
    it('is everything for a constant and for a new class member', () => {
        expect(names(was.replace('LIMIT = 5', 'LIMIT = 6'))).toBe('outside');
        expect(names(was.replace('class C {', 'class C { two() { return 2; }'))).toBe('outside');
    });
    it('is everything when a version does not parse', () => {
        expect(names('function (')).toBe('outside');
    });
});

describe('which unit files run', () => {
    const SOURCE = 'export const used = () => 1;\nexport const unused = () => 2;\n';
    const T = 'test/unit/t.test.ts';
    let root: string;
    let aimeat: string;
    let store: string;
    const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.name=alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
    /** Write a file with a time before the run began, as a file has that was there already. */
    const put = (rel: string, text: string): void => {
        const file = join(root, rel);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, text);
        const before = new Date(Date.now() - 60_000);
        utimesSync(file, before, before);
        utimesSync(join(file, '..'), before, before);
    };
    const raw = (over: Partial<RawRecord> = {}): RawRecord => ({
        test: `aimeat/${T}`, wide: false, read: ['aimeat/data/words.json'], words: {},
        ran: { [`aimeat/${T}`]: [], 'aimeat/src/a.ts': ['used'] }, ...over,
    });
    const save = (r = raw(), o: { green?: string[]; seconds?: number; tree?: string | null; started?: number } = {}): number =>
        saveGreen({ aimeat, store, kind: 'unit', raw: [r], green: new Set(o.green ?? [T]), seconds: new Map(o.seconds === undefined ? [] : [[T, o.seconds]]), started: o.started ?? Date.now() - 1000, tree: o.tree ?? null });
    const proven = (kind: 'unit' | 'pg' = 'unit'): boolean => selectUnproven({ aimeat, store, files: [T], kind }).proven.length === 1;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'aimeat-unit-green-'));
        aimeat = join(root, 'aimeat');
        store = join(root, '.git', 'store');
        put('aimeat/src/a.ts', SOURCE);
        put(`aimeat/${T}`, 'the test');
        put('aimeat/data/words.json', '{}');
        put('aimeat/pnpm-lock.yaml', 'lock 1');
        git('init', '-q');
        git('add', '.');
        git('commit', '-qm', 'one');
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('not the one that is green on the same code; the one without a record', () => {
        expect(proven()).toBe(false);
        expect(save()).toBe(1);
        expect(proven()).toBe(true);
        expect(proven('pg')).toBe(false); // green without PostgreSQL says nothing about its other half
    });
    it('not when only a function it never ran changed, and again when one it ran did', () => {
        save();
        put('aimeat/src/a.ts', SOURCE.replace('2', '3'));
        expect(proven()).toBe(true);
        put('aimeat/src/a.ts', SOURCE.replace('1', '3'));
        expect(proven()).toBe(false);
    });
    it('again when the test, a file it read, the lockfile or a setup file changed, or a source file is gone', () => {
        for (const [file, text] of [[`aimeat/${T}`, 'another test'], ['aimeat/data/words.json', '{"a":1}'], ['aimeat/pnpm-lock.yaml', 'lock 2'], ['aimeat/test/vitest-new.ts', 'setup']] as const) {
            save();
            expect(proven(), file).toBe(true);
            put(file, text);
            expect(proven(), file).toBe(false);
        }
        save();
        rmSync(join(root, 'aimeat/src/a.ts'));
        expect(proven()).toBe(false);
    });
    it('again when a file appears that it had looked for, or in a folder it had listed', () => {
        save(raw({ read: ['aimeat/data/missing.json', 'aimeat/data/'] }));
        expect(proven()).toBe(true);
        put('aimeat/data/other.json', '{}');
        expect(proven()).toBe(false);
        save(raw({ read: ['aimeat/data/missing.json', 'aimeat/data'] }));
        put('aimeat/data/third.json', '{}');
        expect(proven()).toBe(true); // it looked whether the folder is there, and it is
        put('aimeat/data/missing.json', '{}');
        expect(proven()).toBe(false);
    });
    it('not when a file it only looked for has other content, and again when that file is gone', () => {
        const looked = raw({ read: ['aimeat/data/words.json?'] });
        expect(save(looked)).toBe(0); // it came during the run, so the test may have found nothing
        expect(save(looked, { started: Date.now() + 1000 })).toBe(1);
        put('aimeat/data/words.json', '{"a":1}');
        expect(proven()).toBe(true);
        rmSync(join(root, 'aimeat/data/words.json'));
        expect(proven()).toBe(false);
    });
    it('again when a translation it looked up changed, not for another one, and again when the file is no JSON', () => {
        const FI = 'aimeat/locales/fi.json';
        put(FI, '{"used":"yksi","other":"kaksi"}');
        save(raw({ words: { [FI]: ['["used"]'] } }));
        put(FI, '{"used":"yksi","other":"kolme","fresh":"uusi"}');
        expect(proven()).toBe(true);
        put(FI, '{"used":"muu","other":"kaksi"}');
        expect(proven()).toBe(false);
        put(FI, '{"used":"yksi"');
        expect(proven()).toBe(false);
        expect(save(raw({ words: { [FI]: [] } }))).toBe(0);
    });
    it('not when it ran on a version that was never committed, and again when that version is gone from git', () => {
        const dirty = SOURCE.replace('2', '4000');
        put('aimeat/src/a.ts', dirty);
        save();
        put('aimeat/src/a.ts', SOURCE.replace('2', '5'));
        expect(proven()).toBe(true);
        put('aimeat/src/a.ts', dirty.replace('1', '5'));
        expect(proven()).toBe(false);
        put('aimeat/src/a.ts', SOURCE.replace('2', '5'));
        const id = createHash('sha1').update(`blob ${dirty.length}\0${dirty}`).digest('hex');
        rmSync(join(root, '.git', 'objects', id.slice(0, 2), id.slice(2)), { force: true });
        expect(proven()).toBe(false);
    });
    it('the one that started a process, unless the whole clean tree is the same', () => {
        const tree = git('rev-parse', 'HEAD^{tree}');
        save(raw({ wide: true }), { tree });
        expect(proven()).toBe(true);
        put('aimeat/src/elsewhere.ts', 'export {};');
        expect(proven()).toBe(false);
    });
    it('keeps an older green version, so going back to it needs no run', () => {
        save();
        const two = SOURCE.replace('1', '1000'); // another length: git reads a file with an old time by its size
        put('aimeat/src/a.ts', two);
        git('commit', '-qam', 'two');
        save();
        put('aimeat/src/a.ts', SOURCE);
        expect(proven()).toBe(true);
    });
    it('again after two weeks, when the record only says what the test used, and forgets it after two months', async () => {
        save();
        pruneGreen(aimeat, store);
        expect(proven()).toBe(true);
        const file = join(store, 'unit', readdirSync(join(store, 'unit'))[0]!);
        /** The record as one of `days` ago. */
        const age = (days: number): void => {
            const at = Date.now() - days * 24 * 60 * 60_000;
            const records = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as { at: number }[];
            writeFileSync(file, gzipSync(JSON.stringify(records.map(r => ({ ...r, at })))));
            utimesSync(file, new Date(at), new Date(at));
        };
        age(15);
        pruneGreen(aimeat, store);
        expect(proven()).toBe(false);
        expect((await usesOnRecord({ aimeat, store, tests: [T], files: ['aimeat/data/words.json'], folders: [], changes: new Map() })).get(T)?.read).toEqual(['aimeat/data/words.json']);
        age(61);
        pruneGreen(aimeat, store);
        expect(readdirSync(join(store, 'unit'))).toEqual([]);
    });
    it('are told from what the newest record says a test read and ran of the change', async () => {
        save(raw({ ran: { [`aimeat/${T}`]: [], 'aimeat/src/a.ts': ['unused'] } }));
        put('aimeat/src/a.ts', `${SOURCE}// later\n`);
        save(raw({ read: ['aimeat/data/words.json', 'aimeat/data/', 'aimeat/data/new.json?'] }), { seconds: 7 });
        const uses = (o: { files?: string[]; folders?: string[]; change?: { outside: boolean; names: Set<string> } }): ReturnType<typeof usesOnRecord> =>
            usesOnRecord({ aimeat, store, tests: [T, 'test/unit/none.test.ts'], files: o.files ?? [], folders: o.folders ?? [], changes: new Map(o.change ? [['aimeat/src/a.ts', o.change]] : []) });
        expect([...(await uses({ files: ['aimeat/data/new.json', 'aimeat/data/other.json'], folders: ['aimeat/data/'] }))]).toEqual([[T, { read: ['aimeat/data/', 'aimeat/data/new.json'], ran: [], loaded: 2, seconds: 7 }]]);
        expect((await uses({ change: { outside: false, names: new Set(['used', 'unused']) } })).get(T)?.ran).toEqual(['aimeat/src/a.ts#used']);
        expect((await uses({ change: { outside: true, names: new Set() } })).get(T)?.ran).toEqual(['aimeat/src/a.ts#']);
    });
    it('stores nothing for a red file, nor for one whose source was written during the run', () => {
        expect(save(raw(), { green: [] })).toBe(0);
        writeFileSync(join(root, 'aimeat/src/a.ts'), SOURCE);
        expect(save()).toBe(0);
        expect(proven()).toBe(false);
    });
});

describe('the kind of a run', () => {
    it('is not known when a database is there and not required', () => {
        expect(kindOf({})).toBe('unit');
        expect(kindOf({ DATABASE_URL: 'x', AIMEAT_CONFORMANCE_REQUIRE_POSTGRES: 'true' })).toBe('pg');
        expect(kindOf({ DATABASE_URL: 'x' })).toBeNull();
    });
});
