/**
 * @file test/vitest-unit-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description vitest's setup file that notes what one test file used: the functions of the repository's
 *   files that ran, and the repository's files and folders that were read as data. A green file's note
 *   becomes a record (test/vitest-unit-record-global.ts, scripts/lib/unit-green.ts), and `pnpm ready`
 *   does not run the file again until something in it changes.
 *
 *   FUNCTIONS come from V8's precise coverage, started before the test file is imported and read after
 *   its last hook. READS are seen by wrapping the reading functions of node:fs; syncBuiltinESMExports
 *   makes a named import of them see the wrapped ones. A PROCESS OR THREAD the test starts runs code
 *   this process cannot see, so the note says `wide`.
 *
 *   Off without AIMEAT_UNIT_RECORD_DIR, which the global setup sets for a run that is recorded. A fault
 *   here writes no note, so the file runs again next time; it never fails a test.
 * @structure notes the coverage, the reads and the starts · afterAll writes `<dir>/<uuid>.json`
 * @usage setupFiles: ['./test/vitest-unit-record.ts', …], first, so its afterAll is the last to run
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { subscribe } from 'node:diagnostics_channel';
import fs from 'node:fs';
import { Session } from 'node:inspector';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect } from 'vitest';

const dir = process.env.AIMEAT_UNIT_RECORD_DIR;

/** Reads of one path, by the name of the function; the first argument is the path. */
const READERS = ['readFile', 'readFileSync', 'readdir', 'readdirSync', 'exists', 'existsSync', 'stat', 'statSync', 'lstat', 'lstatSync', 'access', 'accessSync', 'open', 'openSync', 'createReadStream', 'copyFile', 'copyFileSync'];
/** Reads of a whole folder tree: the note cannot list what they depend on. */
const TREE_READERS = ['glob', 'globSync', 'opendir', 'opendirSync', 'cp', 'cpSync'];
const SYNC_STARTS = ['spawnSync', 'execSync', 'execFileSync'];

type AnyFunction = (...args: unknown[]) => unknown;

if (dir) {
    // The repository root: vitest runs from the package folder, one level below it.
    const root = path.dirname(process.cwd());
    const read = new Set<string>();
    let wide = false;

    /** A path from the repository root with forward slashes; null outside it, in packages and in git's folder. */
    const inRepo = (file: string): string | null => {
        const rel = path.relative(root, file).replace(/\\/g, '/');
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
        return /(?:^|\/)(?:node_modules|\.git)(?:\/|$)/.test(rel) ? null : rel;
    };
    const toPath = (p: unknown): string | null => {
        if (typeof p === 'string') return path.resolve(p);
        if (p instanceof URL) return p.protocol === 'file:' ? fileURLToPath(p) : null;
        return Buffer.isBuffer(p) ? path.resolve(p.toString()) : null;
    };
    /** Replace target[name] with one that calls `see` first and is the same function otherwise. */
    const wrap = (target: object, name: string, see: (args: unknown[]) => void): void => {
        const holder = target as Record<string, AnyFunction | undefined>;
        const real = holder[name];
        if (typeof real !== 'function') return;
        const wrapped = function (this: unknown, ...args: unknown[]): unknown {
            see(args);
            return Reflect.apply(real, this, args);
        };
        Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(real));
        holder[name] = wrapped;
    };
    for (const api of [fs, fs.promises]) {
        for (const name of READERS) {
            wrap(api, name, args => {
                const file = toPath(args[0]);
                const rel = file && inRepo(file);
                if (!rel) return;
                const lists = /^readdir/.test(name);
                read.add(lists ? `${rel}/` : rel); // the slash: the names in it count, not only that it is there
                if (lists && (args[1] as { recursive?: boolean } | undefined)?.recursive) wide = true;
            });
        }
        for (const name of TREE_READERS) wrap(api, name, args => { const file = toPath(args[0]); if (!file || inRepo(file)) wide = true; });
    }
    for (const name of SYNC_STARTS) wrap(childProcess, name, () => { wide = true; });
    syncBuiltinESMExports();
    subscribe('child_process', () => { wide = true; });
    subscribe('worker_threads', () => { wide = true; });

    const session = new Session();
    session.connect();
    session.post('Profiler.enable');
    // Whether a function ran, not how often: counting the calls keeps V8 from optimising the code, and a
    // test that measures processor time then took up to eleven times as long. Both see the same functions.
    session.post('Profiler.startPreciseCoverage', { callCount: false, detailed: false });

    // Kept before a test can replace them.
    const { writeFileSync } = fs;
    afterAll(() => {
        session.post('Profiler.takePreciseCoverage', (error, taken) => {
            const test = inRepo(expect.getState().testPath ?? '');
            if (error || !test) return;
            const ran: Record<string, string[]> = {};
            for (const script of taken.result) {
                const url = script.url.split('?')[0]!;
                let file: string | null;
                try { file = url.startsWith('file:') ? fileURLToPath(url) : path.isAbsolute(url) ? url : null; } catch { file = null; } // not a file of this machine
                const rel = file && inRepo(file);
                // The setup files are part of the environment key, not of one test.
                if (!rel || /^aimeat\/test\/vitest-/.test(rel)) continue;
                const names = new Set(ran[rel]);
                for (const f of script.functions) if (f.functionName && f.ranges[0]!.count > 0) names.add(f.functionName);
                ran[rel] = [...names];
            }
            try { writeFileSync(path.join(dir, `${randomUUID()}.json`), JSON.stringify({ test, wide, ran, read: [...read] })); } catch { /* no note: the file runs again next time */ }
        });
        session.disconnect();
    });
}
