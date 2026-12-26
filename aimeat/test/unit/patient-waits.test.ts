/**
 * @file test/unit/patient-waits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The waits of an E2E suite go on past their own limits on a developer's machine
 *   (test/helpers/patient-waits.ts): which limits are raised and which are not, that the waits of one
 *   suite share one allowance, so a thing that never comes still ends the wait, and the same script run
 *   as the runner runs it, with the loader and without.
 * @usage cd aimeat && pnpm exec vitest run test/unit/patient-waits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 *   v1.0.1 — 2026-12-26 — Waits that run together use the allowance once. The script waits for something
 *     that happens, not for a time on the clock: its answer hung on which of two clock tests came first.
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXTRA_MS, extraWaitMs, makeRuntime, patientWaits } from '../helpers/patient-waits.js';
import { suiteTimeLimitMs } from '../run-e2e-lane.js';

const ROOT = resolve(__dirname, '../..');
const raised = (code: string): string[] => [...patientWaits(code, 'test/e2e-x.ts').matchAll(/__patientWaits\.(\w+)/g)].map((m) => m[1]);

describe('which limits are raised', () => {
    it.each([
        ['a loop until a time', 'while (Date.now() < end) { if (await ok()) return; await sleep(50); }', 'clock'],
        ['a loop with a second condition', 'while (!seen && Date.now() - began < 5000) await sleep(50);', 'clock'],
        ['a give-up inside an endless loop', 'for (;;) { if (await ok()) return; if (Date.now() > end) throw new Error("no"); await sleep(50); }', 'clock'],
        ['an assert inside a loop', 'while (held.length === 0) { assert(Date.now() - began < 15_000, "never"); await sleep(50); }', 'clock'],
        ['counted rounds with a break', 'for (let i = 0; i < 20; i++) { if (await ok()) break; await new Promise(r => setTimeout(r, 100)); }', 'rounds'],
        ['counted rounds with a second condition', 'for (let i = 0; i < 20 && !item; i++) { await sleep(100); item = await read(); }', 'rounds'],
        ['a timer that rejects', 'const t = setTimeout(() => reject(new Error("no frame")), 5000);', 'giveUp'],
        ['a timer that answers no', 'const t = setTimeout(() => resolve(false), ms);', 'giveUp'],
        ['the time limit of a command', 'const t = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, ms);', 'giveUp'],
        ['a long timer in a race', "await Promise.race([once(node, 'exit'), new Promise(r => setTimeout(r, 15_000))]);", 'giveUp'],
        ['a long sleep in a race', "await Promise.race([once(node, 'exit'), sleep(15_000)]);", 'giveUp'],
        ['the limit of a request', 'await fetch(url, { signal: AbortSignal.timeout(60_000) });', 'request'],
    ])('%s', (_name, code, call) => {
        expect(raised(`async function f() { ${code} }`)).toEqual([call]);
    });

    it.each([
        ['a sleep', 'await new Promise(r => setTimeout(r, 2000));'],
        ['a loop only its clock ends', 'while (Date.now() < end) { assert(await stays()); await sleep(50); }'],
        ['counted rounds nothing ends early', 'for (let i = 0; i < 4; i++) { await sleep(2000); assert(await ping()); }'],
        ['a time measured inside the round', 'for (const a of all) { const t0 = Date.now(); await call(a); if (Date.now() - t0 > 2000) return "slow"; }'],
        ['a loop without a wait', 'for (let i = 0; i < rows.length; i++) { if (rows[i] === x) break; }'],
        ['a short probe', 'await fetch(url, { signal: AbortSignal.timeout(1000) });'],
        ['a short timer in a race', 'await Promise.race([opens, new Promise(r => setTimeout(r, 3000))]);'],
        ['the clean-up of a process', "const t = setTimeout(() => child.kill('SIGKILL'), 10_000);"],
        ['a date', 'const until = new Date(Date.now() + 60_000).toISOString();'],
    ])('not %s', (_name, code) => {
        const src = `async function f() { ${code} }`;
        expect(patientWaits(src, 'test/e2e-x.ts')).toBe(src);
    });

    it('keeps every line where it was', () => {
        const src = 'async function f() {\n  while (Date.now() < end) {\n    if (await ok()) return;\n  }\n  throw new Error("line 5");\n}\n';
        const out = patientWaits(src, 'test/e2e-x.ts').split('\n');
        expect(out).toHaveLength(src.split('\n').length);
        expect(out[1]).toContain('test/e2e-x.ts:2');
        expect(out[4]).toBe('  throw new Error("line 5");');
    });
});

describe('one allowance for the whole suite', () => {
    /** A clock the test moves, and a loop that waits for `comesAt` with a limit of 100 ms. */
    const suite = (extra: number) => {
        let now = 0;
        const said: string[] = [];
        const run = makeRuntime(() => now, (l) => said.push(l), extra);
        const wait = (where: string, comesAt: number): boolean => {
            const end = now + 100;
            while (run.clock(where, (earlier) => now - earlier < end, true)) { if (now >= comesAt) return true; now += 50; }
            return false;
        };
        const rounds = (where: string, comesAt: number): boolean => {
            const loop = {};
            for (let i = 0; run.rounds(where, i < 3, loop); i++) { if (now >= comesAt) return true; now += 50; }
            return false;
        };
        return { run, wait, rounds, said, now: () => now };
    };

    it('a late thing is waited for, and the wait says so once', () => {
        const s = suite(10_000);
        expect(s.wait('a:1', 900)).toBe(true);
        expect(s.rounds('a:2', 2000)).toBe(true);
        expect(s.said).toHaveLength(2);
        expect(s.said[0]).toContain('a:1');
    });

    it('a thing that never comes ends the wait, and the waits after it have their own limits only', () => {
        const s = suite(10_000);
        expect(s.wait('a:1', Infinity)).toBe(false);
        expect(s.now()).toBeGreaterThanOrEqual(10_000);
        expect(s.now()).toBeLessThan(10_400);
        const from = s.now();
        expect(s.wait('a:2', Infinity)).toBe(false);
        expect(s.rounds('a:3', Infinity)).toBe(false);
        expect(s.now() - from).toBeLessThan(500);
    });

    it('waits that run together, and two clocks on one line, use the same time once', () => {
        let now = 0;
        const run = makeRuntime(() => now, () => {}, 10_000);
        const inTime = (end: number): boolean => run.clock('a:1', (earlier) => now - earlier < end, true);
        const goOnAt = (at: number): boolean[] => { now = at; return [inTime(100), inTime(1100)]; };
        for (let at = 50; at <= 9000; at += 50) expect(goOnAt(at), `at ${at}`).toEqual([true, true]);
        for (let at = 9050; at <= 10_400; at += 50) goOnAt(at);
        expect(goOnAt(10_450)).toEqual([false, false]);
    });

    it('a wait inside whole() keeps its own limit', () => {
        const s = suite(10_000);
        expect(s.run.whole(() => s.wait('a:1', 900))).toBe(false);
        expect(s.run.whole(() => s.rounds('a:2', Infinity))).toBe(false);
        expect(s.now()).toBeLessThan(400);
        expect(s.said).toEqual([]);
    });

    it('takes the allowance from the environment, and 0 keeps the limits of the suites', () => {
        expect(extraWaitMs({})).toBe(EXTRA_MS);
        expect(extraWaitMs({ AIMEAT_E2E_EXTRA_WAIT_MS: '0' })).toBe(0);
        const s = suite(0);
        expect(s.wait('a:1', 900)).toBe(false);
        expect(s.rounds('a:2', 900)).toBe(false);
    });
});

describe('a suite run as the runner runs it', () => {
    const SUITE = `
import { wholeWait } from './helpers/whole-wait.ts';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const LATE = 600;
const late = () => { let here = false; setTimeout(() => { here = true; }, LATE); return () => here; };
const until = async (came: () => boolean, ms: number): Promise<boolean> => { const end = Date.now() + ms; while (Date.now() < end) { if (came()) return true; await sleep(20); } return false; };
const frame = (ms: number) => new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('gave up')), ms);
    setTimeout(() => { clearTimeout(t); resolve('came'); }, LATE);
}).catch((e: Error) => e.message);
const out = {
    loop: await until(late(), 100), timer: await frame(100),
    wholeLoop: await wholeWait(() => until(late(), 100)), wholeTimer: await wholeWait(() => frame(100)),
    line: /e2e-try\\.ts:(\\d+)/.exec(new Error('x').stack ?? '')?.[1],
};
console.log(JSON.stringify(out));
`;
    const run = (cwd: string, preloads: string[]): Promise<Record<string, unknown>> => new Promise((done, fail) => {
        const child = spawn(process.execPath, [...preloads.flatMap((p) => ['--import', p]), join(cwd, 'test/e2e-try.ts')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { err += d; });
        child.on('close', () => { try { done(JSON.parse(out.trim().split('\n').at(-1)!)); } catch { fail(new Error(`no answer: ${out}${err}`)); } });
    });

    it('waits past its limits with the loader, and not without it', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'patient-waits-'));
        try {
            mkdirSync(join(dir, 'test/helpers'), { recursive: true });
            writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
            writeFileSync(join(dir, 'test/helpers/whole-wait.ts'), `export { wholeWait } from ${JSON.stringify(pathToFileURL(join(ROOT, 'test/helpers/whole-wait.ts')).href)};\n`);
            writeFileSync(join(dir, 'test/e2e-try.ts'), SUITE);
            const [patient, own] = await Promise.all([run(dir, ['./test/helpers/patient-waits-load.mjs', 'tsx']), run(dir, ['tsx'])]);
            expect(patient).toMatchObject({ loop: true, timer: 'came', wholeLoop: false, wholeTimer: 'gave up' });
            expect(own).toMatchObject({ loop: false, timer: 'gave up', wholeLoop: false, wholeTimer: 'gave up' });
            // The loader works on the source, so a stack trace names the same line.
            expect(patient.line).toBe(own.line);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('has no time limit for the whole suite, unless GitHub runs it or a person sets one', () => {
        expect(suiteTimeLimitMs('e2e-x', {})).toBe(Infinity);
        expect(suiteTimeLimitMs('e2e-x', { GITHUB_ACTIONS: 'true' })).toBe(15 * 60_000);
        expect(suiteTimeLimitMs('e2e-x', { AIMEAT_E2E_SUITE_TIMEOUT_MS: '2000' })).toBe(2000);
    });
});
