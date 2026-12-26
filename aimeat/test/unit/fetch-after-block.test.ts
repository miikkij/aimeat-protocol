/**
 * @file test/unit/fetch-after-block.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The E2E suites' preload (test/helpers/fetch-after-block.ts), run as the runner runs it:
 *   a process of its own that stands still past the server's keep-alive time and then sends requests.
 *   Without the preload the same script loses requests, which shows the block is real. It sends 40 at a
 *   time: of 10, Linux lost only one or two.
 *   A connection the server resets with no block before it still fails, with the preload too.
 * @usage cd aimeat && pnpm exec vitest run test/unit/fetch-after-block.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-26 — The list of preloads is suitePreloads(), read from the lane itself.
 *   v1.0.1 — 2026-12-24 — The lane loads helpers/confirm-own-erasure.ts as well.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { suitePreloads } from '../run-e2e-lane.js';

const ROOT = resolve(__dirname, '../..');
const PRELOAD = './test/helpers/fetch-after-block.ts';

// The server runs in a worker thread, so it closes idle connections while the main thread stands still.
// Its keep-alive time is 3 seconds, the shortest that shows the defect: under it, fetch closes the
// connections itself. Node closes a second after the time (keepAliveTimeoutBuffer), so the block is 6.
const SCRIPT = `
import { Worker } from 'node:worker_threads';
const server = new Worker(\`
  const { createServer } = require('node:http');
  const { parentPort } = require('node:worker_threads');
  const s = createServer((q, r) => { q.resume(); q.on('end', () => { if (q.url === '/reset') q.socket.resetAndDestroy(); else setTimeout(() => r.end('ok'), 20); }); });
  s.keepAliveTimeout = 3000;
  s.listen(0, '127.0.0.1', () => parentPort.postMessage(s.address().port));
\`, { eval: true, execArgv: [] });
const port = await new Promise((r) => server.once('message', r));
const send = async (path) => { await (await fetch('http://127.0.0.1:' + port + path, { method: 'POST', body: '{}' })).text(); };
const batch = async (path) => (await Promise.allSettled(Array.from({ length: 40 }, () => send(path)))).filter((x) => x.status === 'rejected').map((x) => x.reason.cause?.code);
const before = await batch('/');
const from = performance.now();
while (performance.now() - from < 6000) await null;
const after = await batch('/');
const reset = await batch('/reset');
console.log(JSON.stringify({ before, after, reset }));
await server.terminate();
`;

function run(preload: string[]): Promise<{ before: string[]; after: string[]; reset: string[] }> {
    return new Promise((done, fail) => {
        const child = spawn(process.execPath, ['--import', 'tsx', ...preload, '--input-type=module', '--eval', SCRIPT], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { err += d; });
        child.on('close', () => { try { done(JSON.parse(out)); } catch { fail(new Error(`no answer: ${out}${err}`)); } });
    });
}

describe('a request right after the process stood still', () => {
    it('goes out on an open connection with the preload, and is lost without it', async () => {
        // Three bare runs: how many requests one of them loses varies (3 to 38 of 40 on Linux).
        const [loaded, ...bare] = await Promise.all([run(['--import', PRELOAD]), run([]), run([]), run([])]);
        expect(bare.flatMap((b) => b.before)).toEqual([]);
        const lost = bare.flatMap((b) => b.after);
        expect(lost.length).toBeGreaterThan(0);
        // The closed connection reads as ECONNRESET on Windows and as UND_ERR_SOCKET on Linux.
        expect(lost.filter((code) => code !== 'ECONNRESET' && code !== 'UND_ERR_SOCKET')).toEqual([]);
        expect(loaded.before).toEqual([]);
        expect(loaded.after).toEqual([]);
        // What the server resets while the process is running is still a failure of the suite.
        expect(loaded.reset).toHaveLength(40);
    }, 60_000);

    it('is what the runner starts every suite with', () => {
        const own = ['--import', 'tsx', '--import', PRELOAD, '--import', './test/helpers/confirm-own-erasure.ts'];
        expect(suitePreloads({ GITHUB_ACTIONS: 'true' })).toEqual(own);
        // The loader that raises the wait limits has to be registered before tsx.
        expect(suitePreloads({})).toEqual(['--import', './test/helpers/patient-waits-load.mjs', ...own]);
    });
});
