/**
 * @file test/helpers/wait-for-daemon.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Waiting for an `aimeat connect serve --http` daemon a suite spawned: until the daemon
 *   has written its serve.json, which it does when it listens.
 *
 *   WHY. Eleven suites start this daemon, and each had its own wait with its own fixed limit, 30 s in
 *   nine of them. The daemon is a cold process like a node a suite spawns, and it is waited for the
 *   same way, as long as it lives (start-limit.ts). On 2026-12-22 a `pnpm ready` run turned e2e-connect-wake-report red at 30 s
 *   with nothing printed yet, and it passed alone. On the same machine, with every core busy, the
 *   daemon took 36 to 52 s to start; on a quiet one it loads in about a second.
 *
 *   Nobody waits longer for it: a daemon that is up is found within 150 ms, and one that
 *   exits is reported at once, with what it printed.
 *
 *   A serve.json counts only when it names the spawned process, so a file a killed daemon left in the
 *   same home is never read as the new one's.
 * @structure ServeFile · waitForDaemon()
 * @usage
 *   const child = spawn('node', [...nodeEntryArgs(), 'connect', 'serve', '--http'], { env: { ...process.env, AIMEAT_HOME: home }, … });
 *   const disc = await waitForDaemon(child, home, () => out);
 * @version-history
 *   v1.1.0 — 2026-12-26 — No limit on a developer's machine (start-limit.ts); DAEMON_READY_MS is gone.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { slowStartNotice, startLimitMs } from './start-limit.js';

/** What a suite reads from serve.json (src/cli/connect/mcp/local-discovery.ts has the whole shape). */
export interface ServeFile { pid: number; port: number; secret: string; schema_version: number; agents: any[]; [field: string]: any }

/** The serve.json in `home`, or null while it is not there or cannot be read yet. */
function readServeFile(home: string): ServeFile | null {
    try { return JSON.parse(readFileSync(join(home, 'serve.json'), 'utf-8')) as ServeFile; } catch { return null; }
}

/**
 * Poll until `child` has written its serve.json in `home`, then answer its content. Throws with the
 * daemon's output when it exits first or the limit passes; the caller still owns the process.
 */
export async function waitForDaemon(
    child: ChildProcess, home: string, output: () => string, limitMs = startLimitMs(),
): Promise<ServeFile> {
    const began = Date.now();
    const said = () => `\n--- daemon output ---\n${output().slice(-3000) || '(the daemon printed nothing)'}`;
    const stillStarting = slowStartNotice('the connector daemon');
    for (;;) {
        stillStarting();
        const doc = readServeFile(home);
        if (doc && doc.pid === child.pid) return doc;
        if (child.exitCode !== null || child.signalCode !== null) {
            throw new Error(`the connector daemon exited during startup after ${Date.now() - began} ms (code ${child.exitCode}, signal ${child.signalCode})${said()}`);
        }
        if (Date.now() - began >= limitMs) {
            const other = doc ? ` The file there names process ${doc.pid}, not the spawned ${child.pid}.` : '';
            throw new Error(`the connector daemon wrote no serve.json in ${home} within ${limitMs} ms.${other}${said()}`);
        }
        await new Promise(r => setTimeout(r, 150));
    }
}
