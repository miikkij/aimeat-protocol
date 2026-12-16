/**
 * @file test/e2e-app-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app moved to another of its owner's apps: its own address forwards there for good
 *   and the app is deleted (services/app/move-ops.ts), over REST, the node MCP and the CLI handler.
 *   Self-spawns a node with the app origin on (AIMEAT_APP_ORIGIN_ENABLED=true,
 *   AIMEAT_APP_HOST=apps.aimeat.test), because an app has an address of its own only there; the
 *   shared server pins it off.
 *
 *   WHY THIS SUITE EXISTS. A replaced app's address is out in links and installed icons. On
 *   2026-12-16 seventeen replaced apps stayed listed only to forward their visitors, and an owner had
 *   no way to forward an address (wish-move-an-app-to-a-new-address-and-a-demo-server-s-privacy-lin).
 *
 *   WHAT IT RUNS. Each step reads back as the reader who needs it: another owner's agent is refused
 *   and the app stays; a move to a missing app and to itself is refused and the app stays; the owner
 *   moves the app over REST, its address answers 301 to the new app's address, and the app is no
 *   longer in the owner's list; a second app moved to the first's replacement over the node MCP
 *   forwards too, and an app moved onto it carries the earlier forward along (no chain); the CLI
 *   handler, run as itself, moves a fourth app. The number of address rows never grows.
 *   Run on the source before this change (2026-12-16), the first move answered 404: the route did not exist.
 *
 *   WHAT IT LEAVES BEHIND. Its own database file, deleted at the start of the next run.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-move
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { hostRequest } from './helpers/host-request.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const PORT = process.env.E2E_APP_MOVE_PORT ?? '28583';
const BASE = `http://localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.test';
const NODE_ID = 'aimeat-local-001-dev';
const DB_PATH = resolve(process.cwd(), 'test/.test-app-move.db');
const STAMP = Date.now().toString(36);

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>): Promise<void> {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }
const show = (v: unknown): string => String(JSON.stringify(v)).slice(0, 300);
const auth = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, opts);
    const text = await res.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = { _raw: text }; }
    return { status: res.status, body };
}

function cleanupDb(): void {
    for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) {
        if (existsSync(f)) unlinkSync(f);
    }
}

async function startServer(): Promise<ChildProcess> {
    cleanupDb();
    const db = await ownNodeDb(String(PORT), { sqlitePath: DB_PATH });
    const env = {
        ...process.env, ...db.env,
        AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_NODE_ID: NODE_ID,
        AIMEAT_APP_HOST: APP_HOST, AIMEAT_APP_ORIGIN_ENABLED: 'true',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_WORK: '1000',
        AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_CATALOGUE: '10000',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the app-move node' });
}

async function publish(o: RegisteredOwner, filename: string): Promise<void> {
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${filename}</title></head><body>${filename}</body></html>`;
    const r = await json('/v1/apps', {
        method: 'POST', headers: auth(o.token),
        body: JSON.stringify({ filename, content: Buffer.from(html).toString('base64'), mime_type: 'text/html', name: filename, description: 'E2E' }),
    });
    assert(r.status === 201, `publish ${filename}: ${r.status} ${show(r.body?.error)}`);
}

/** The owner's own app filenames. */
async function ownApps(o: RegisteredOwner): Promise<string[]> {
    const r = await json('/v1/apps?own=true&limit=200', { headers: auth(o.token) });
    assert(r.status === 200, `own list: ${r.status}`);
    return ((r.body.data?.apps ?? r.body.data ?? []) as any[]).map(a => a.filename);
}

/** What an app address answers: the status and where it forwards. */
async function address(label: string): Promise<{ status: number; location: string | null }> {
    const res = await hostRequest(BASE, '/', `${label}.${APP_HOST}:${PORT}`, { headers: { 'x-app-origin': '1' } });
    return { status: res.status, location: res.header('location') };
}

/** How many address rows the node has, read by the operator. */
async function addressRows(op: RegisteredOwner): Promise<number> {
    const r = await json('/v1/admin/subdomains', { headers: auth(op.token) });
    assert(r.status === 200, `subdomains: ${r.status} ${show(r.body?.error)}`);
    return (r.body.data?.sites ?? []).length;
}

const urlOf = (label: string): string => `http://${label}.${APP_HOST}:${PORT}/`;

async function main(): Promise<void> {
    const server = await startServer();
    try {
        let op!: RegisteredOwner;
        let alice!: RegisteredOwner;
        let bob!: RegisteredOwner;
        let aliceAgent!: McpSession;
        let bobAgent!: McpSession;
        const OLD = `old-${STAMP}.html`; const NEW = `new-${STAMP}.html`;
        const SECOND = `second-${STAMP}.html`; const NEWEST = `newest-${STAMP}.html`; const FOURTH = `fourth-${STAMP}.html`;
        const label = (f: string) => f.replace(/\.html$/, '');
        let rows = 0;

        await test('Setup: the operator, alice with five apps, and bob', async () => {
            op = await registerOwner(BASE, `movop${STAMP}`);
            alice = await registerOwner(BASE, `movalice${STAMP}`);
            bob = await registerOwner(BASE, `movbob${STAMP}`);
            for (const f of [OLD, NEW, SECOND, NEWEST, FOURTH]) await publish(alice, f);
            aliceAgent = await openSession(BASE, (await makeAgent(BASE, alice, ['app:manage'])).token, 'alice-agent');
            bobAgent = await openSession(BASE, (await makeAgent(BASE, bob, ['app:manage'])).token, 'bob-agent');
            const a = await address(label(OLD));
            assert(a.status === 200, `the old app answers at its own address: ${show(a)}`);
            rows = await addressRows(op);
        });

        await test("Another owner's agent is refused, and the app stays", async () => {
            const r = await json(`/v1/apps/${alice.name}/${OLD}/move`, { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ to: NEW }) });
            assert(r.status === 403, `REST: ${r.status} ${show(r.body)}`);
            const m = await callTool(bobAgent, 'aimeat_app_manage', { action: 'move', filename: OLD, to: NEW });
            assert(m.isError, `MCP moved bob's own namesake or alice's app: ${m.text.slice(0, 200)}`);
            assert((await ownApps(alice)).includes(OLD) && (await address(label(OLD))).status === 200, 'the app went');
        });

        await test('A move to a missing app or to itself is refused, and the app stays', async () => {
            const missing = await json(`/v1/apps/me/${OLD}/move`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ to: `nowhere-${STAMP}` }) });
            assert(missing.status === 404 && missing.body.error?.code === 'TARGET_NOT_FOUND', `missing: ${missing.status} ${show(missing.body)}`);
            const self = await json(`/v1/apps/me/${OLD}/move`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ to: OLD }) });
            assert(self.status === 400, `itself: ${self.status} ${show(self.body)}`);
            assert((await ownApps(alice)).includes(OLD), 'the app went');
        });

        await test("REST: the owner moves the app; its address forwards to the new one for good, and it is gone from the list", async () => {
            const r = await json(`/v1/apps/me/${OLD}/move`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ to: label(NEW) }) });
            assert(r.status === 200 && r.body.data.moved_to === NEW && r.body.data.deleted === true, `move: ${r.status} ${show(r.body)}`);
            const a = await address(label(OLD));
            assert(a.status === 301 && a.location === urlOf(label(NEW)), `the old address forwards: ${show(a)}`);
            assert(!(await ownApps(alice)).includes(OLD), 'the old app is still listed');
            assert((await address(label(NEW))).status === 200, 'the new app answers');
            assert(await addressRows(op) === rows, 'a move made a new address row');
        });

        await test('Node MCP: a second app moves to the newest app, and the first forward follows it (no chain)', async () => {
            const m1 = await callTool(aliceAgent, 'aimeat_app_manage', { action: 'move', filename: SECOND, to: NEWEST });
            assert(!m1.isError && m1.data.moved_to === NEWEST, `move second: ${m1.text.slice(0, 300)}`);
            // NEW is replaced by NEWEST too: OLD forwarded to NEW, and now points at NEWEST directly.
            const m2 = await callTool(aliceAgent, 'aimeat_app_manage', { action: 'move', filename: NEW, to: NEWEST });
            assert(!m2.isError && (m2.data.repointed ?? []).includes(`${label(OLD)}.${APP_HOST}`), `move new: ${m2.text.slice(0, 300)}`);
            for (const f of [OLD, SECOND, NEW]) {
                const a = await address(label(f));
                assert(a.status === 301 && a.location === urlOf(label(NEWEST)), `${f} forwards to the newest app: ${show(a)}`);
            }
            const listed = await ownApps(alice);
            assert(!listed.includes(SECOND) && !listed.includes(NEW) && listed.includes(NEWEST), `list: ${show(listed)}`);
            assert(await addressRows(op) === rows, 'a move made a new address row');
        });

        await test('The CLI handler, run as itself, moves the fourth app the same way', async () => {
            const cli = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_app_manage');
            assert(!!cli, 'aimeat_app_manage is in the CLI dispatch table');
            const agent = await makeAgent(BASE, alice, ['app:manage']);
            const out = await cli!.handler({ client: new AimeatClient(BASE, agent.token), config: { owner: alice.name } as never, agentPath: 'e2e' },
                { action: 'move', filename: FOURTH, to: NEWEST }) as any;
            assert(out?.data?.moved_to === NEWEST, `the CLI handler's answer: ${show(out)}`);
            const a = await address(label(FOURTH));
            assert(a.status === 301 && a.location === urlOf(label(NEWEST)), `the fourth address forwards: ${show(a)}`);
            assert(!(await ownApps(alice)).includes(FOURTH), 'the fourth app is still listed');
        });
    } finally {
        server.kill();
    }
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
}

await main();
