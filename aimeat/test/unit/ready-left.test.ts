/**
 * @file test/unit/ready-left.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description After a red, only what was red runs again and what never ran (scripts/lib/ready-left.ts):
 *   for a refused session's next run, for the other sessions of the batch that refused it, and for
 *   `pnpm check:fast` and `pnpm test:changed` (scripts/lib/red-left.ts).
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Stage } from '../../scripts/lib/ready-batch.js';
import { PARTS, trackUnrun, whatIsLeft, type LeftEntry, type RedRecord } from '../../scripts/lib/ready-left.js';
import { KEEP_MS, redLeft, writeRedLeft } from '../../scripts/lib/red-left.js';

const RED: RedRecord = { checks: [], unit: [], suites: ['postgres:e2e-wallet'], unrun: [] };
const first = (...files: string[]): LeftEntry => ({ files, flags: {} });
const again = (red: RedRecord, fix: string[], ...files: string[]): LeftEntry => ({ files, flags: { again: { red, fix } } });

describe('what a session still owes', () => {
    it('is every part, on its own files, the first time', () => {
        const left = whatIsLeft([first('aimeat/src/a.ts')]);
        expect([...left.whole]).toEqual(PARTS);
        expect(left.files.postgres).toEqual(['aimeat/src/a.ts']);
        expect(left.red).toEqual({ checks: [], unit: [], suites: [] });
    });

    it('is after a red only what was red and the files of the fix, and no part whole', () => {
        const left = whatIsLeft([again(RED, ['aimeat/src/a.ts'], 'aimeat/src/a.ts', 'aimeat/src/b.ts')]);
        expect([...left.whole]).toEqual([]);
        expect(Object.values(left.files).flat()).toEqual([]);
        expect(left.red.suites).toEqual(['postgres:e2e-wallet']);
        expect(left.fix).toEqual(['aimeat/src/a.ts']);
    });

    it('is also the parts the refused run never came to, once', () => {
        const left = whatIsLeft([again({ checks: ['check:deps'], unit: [], suites: [], unrun: ['unit', 'postgres'] }, [], 'aimeat/src/a.ts')]);
        expect([...left.whole]).toEqual(['unit', 'postgres']);
        expect(left.red.checks).toEqual(['check:deps']);
    });

    it('is not the unit files when its own test:changed was green on the tree', () => {
        const left = whatIsLeft([{ files: ['aimeat/src/a.ts'], flags: { unitDone: true } }]);
        expect([...left.whole]).toEqual(PARTS.filter(p => p !== 'unit'));
    });

    it('counts only a new session\'s files for the parts a continued one had green', () => {
        const left = whatIsLeft([again(RED, [], 'aimeat/src/old.ts'), first('aimeat/src/new.ts')]);
        for (const p of PARTS) expect(left.files[p]).toEqual(['aimeat/src/new.ts']);
        expect(left.red.suites).toEqual(['postgres:e2e-wallet']);
    });
});

describe('the round after a session was refused', () => {
    it('runs for the others what was red and what had not run, not what was green', () => {
        const carry: RedRecord = { checks: [], unit: ['test/unit/x.test.ts'], suites: [], unrun: ['pg-unit', 'postgres'] };
        const left = whatIsLeft([first('aimeat/src/a.ts')], carry);
        expect([...left.whole]).toEqual(['pg-unit', 'postgres']);
        expect(left.red.unit).toEqual(['test/unit/x.test.ts']);
    });

    it('does not give a continued session a part that only another one owed', () => {
        const left = whatIsLeft([again(RED, [], 'aimeat/src/old.ts')], { checks: [], unit: [], suites: [], unrun: ['unit'] });
        expect([...left.whole]).toEqual([]);
    });
});

describe('the record of a run', () => {
    const stage = (part: Stage['part'], owes?: Stage['owes'], ok = true): Stage => ({ name: String(part), part, ...(owes ? { owes } : {}), run: async () => (ok ? { ok } : { ok, detail: '', probe: async () => true }) });

    it('keeps named items that did not run among the red, never as a whole part', async () => {
        const red: RedRecord = { checks: [], unit: [], suites: [] };
        const stages = trackUnrun([stage('checks', { checks: ['check:deps'] }), stage('unit', { unit: ['a.test.ts'] }), stage('postgres')], red);
        await stages[0]!.run();
        expect(red).toEqual({ checks: [], unit: ['a.test.ts'], suites: [], unrun: ['postgres'] });
    });

    it('still owes a red stage that named nothing: a build that failed, an output nobody could read', async () => {
        const red: RedRecord = { checks: [], unit: [], suites: [] };
        const stages = trackUnrun([stage('checks', undefined, false), stage('sqlite', { suites: ['sqlite:e2e-a'] }, false)], red);
        for (const s of stages) await s.run();
        expect(red).toEqual({ checks: [], unit: [], suites: ['sqlite:e2e-a'], unrun: ['checks'] });
    });

    it('does not owe a red stage whole when it named what was red', async () => {
        const red: RedRecord = { checks: [], unit: [], suites: [] };
        const named: Stage = { ...stage('unit', undefined, false), run: async () => { red.unit.push('b.test.ts'); return { ok: false, detail: '', probe: async () => true }; } };
        await trackUnrun([named], red)[0]!.run();
        expect(red).toEqual({ checks: [], unit: ['b.test.ts'], suites: [], unrun: [] });
    });

    it('still owes a stage that a fault stopped', async () => {
        const red: RedRecord = { checks: [], unit: [], suites: [] };
        const broken = { ...stage('postgres', { suites: ['postgres:e2e-a'] }), run: async () => { throw new Error('git'); } };
        const [s] = trackUnrun([broken], red);
        await expect(s!.run()).rejects.toThrow('git');
        expect(red.suites).toEqual(['postgres:e2e-a']);
    });
});

describe('what check:fast and test:changed keep', () => {
    let root: string;
    const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.name=alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'aimeat-red-left-'));
        git('init', '-q');
        writeFileSync(join(root, 'a.txt'), 'a'); git('add', 'a.txt'); git('commit', '-qm', 'a');
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('is what was red, until it is green', () => {
        expect(redLeft(root, 'checks')).toBeNull();
        writeRedLeft(root, 'checks', ['check:deps']);
        expect(redLeft(root, 'checks')).toEqual(['check:deps']);
        expect(redLeft(root, 'units')).toBeNull();
        writeRedLeft(root, 'checks', []);
        expect(redLeft(root, 'checks')).toBeNull();
    });

    it('does not narrow the run of another branch or of another day', () => {
        writeRedLeft(root, 'units', ['test/unit/a.test.ts']);
        expect(redLeft(root, 'units', Date.now() + KEEP_MS + 1)).toBeNull();
        git('checkout', '-qb', 'other');
        expect(redLeft(root, 'units')).toBeNull();
    });
});
