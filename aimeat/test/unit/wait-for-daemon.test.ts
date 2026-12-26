/**
 * @file test/unit/wait-for-daemon.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Unit tests for test/helpers/wait-for-daemon.ts, the wait of every suite that starts the
 *   connector daemon: a slow start is waited for, a daemon that exits is reported at once with what
 *   it printed, and a serve.json another process left in the home is not taken for the new one's.
 * @usage cd aimeat && pnpm exec vitest run test/unit/wait-for-daemon.test.ts
 * @version-history
 *   2026-12-26 — The limit is startLimitMs(): none on a developer's machine.
 *   v1.0.0 — 2026-12-22 — Initial, with the helper.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForDaemon } from '../helpers/wait-for-daemon.js';
import { startLimitMs } from '../helpers/start-limit.js';

let home = '';
let running: ChildProcess[] = [];

/** A stand-in daemon: a process that runs one line of JavaScript with the home as its argument. */
function child(code: string): { proc: ChildProcess; output: () => string } {
    let out = '';
    const proc = spawn(process.execPath, ['-e', code, home], { stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout?.on('data', d => { out += d; });
    proc.stderr?.on('data', d => { out += d; });
    running.push(proc);
    return { proc, output: () => out };
}

const WRITE = `require('node:fs').writeFileSync(require('node:path').join(process.argv[1], 'serve.json'), JSON.stringify({ pid: process.pid, port: 4711, secret: 's' }))`;
const STAY = 'setTimeout(() => {}, 30_000)';

beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'aimeat-wait-daemon-')); });
afterEach(async () => {
    for (const p of running) {
        if (p.exitCode !== null || p.signalCode !== null) continue;
        const gone = new Promise(r => p.once('exit', r));
        p.kill('SIGKILL');
        await gone;
    }
    running = [];
    rmSync(home, { recursive: true, force: true });
});

describe('waitForDaemon', () => {
    it('sets no limit on a start here, a ceiling on GitHub, and the one a person asks for', () => {
        expect(startLimitMs({})).toBe(Infinity);
        expect(startLimitMs({ GITHUB_ACTIONS: 'true' })).toBe(15 * 60_000);
        expect(startLimitMs({ AIMEAT_E2E_BOOT_MS: '5000' })).toBe(5000);
        expect(startLimitMs({ AIMEAT_E2E_SERVER_READY_MS: '7000' })).toBe(7000);
        expect(startLimitMs({ AIMEAT_E2E_BOOT_MS: 'x' })).toBe(Infinity);
    });

    it('answers the serve.json of a daemon that starts late', async () => {
        const c = child(`setTimeout(() => { ${WRITE} }, 600); ${STAY}`);
        const disc = await waitForDaemon(c.proc, home, c.output);
        expect(disc).toMatchObject({ pid: c.proc.pid, port: 4711, secret: 's' });
    });

    it('does not take a serve.json another process left in the home', async () => {
        writeFileSync(join(home, 'serve.json'), JSON.stringify({ pid: 1, port: 1, secret: 'old' }));
        const late = child(`setTimeout(() => { ${WRITE} }, 600); ${STAY}`);
        expect((await waitForDaemon(late.proc, home, late.output)).secret).toBe('s');
    });

    it('reports a daemon that exits, with its code and what it printed', async () => {
        const c = child('console.error("No agents configured."); process.exit(1)');
        await expect(waitForDaemon(c.proc, home, c.output)).rejects.toThrow(/exited during startup.*code 1.*No agents configured/s);
    });

    it('names the home, the limit and the other process when the file never becomes its own', async () => {
        writeFileSync(join(home, 'serve.json'), JSON.stringify({ pid: 1, port: 1, secret: 'old' }));
        const c = child(STAY);
        await expect(waitForDaemon(c.proc, home, c.output, 300))
            .rejects.toThrow(/wrote no serve\.json in .* within 300 ms.*names process 1.*printed nothing/s);
    });
});
