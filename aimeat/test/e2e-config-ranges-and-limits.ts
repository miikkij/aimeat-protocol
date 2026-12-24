/**
 * @file test/e2e-config-ranges-and-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two things a node's settings do while it runs. A stored value outside its row's range
 *   (an earlier version accepted it) is used as it is, and the operator, the operator's agent on MCP and
 *   the CLI see it on the Security overview with its value, the range and where it came from. The rate
 *   limits that say "default: global" follow rate_limits.global when an operator or the operator's agent
 *   changes it, a limit that was set keeps its own value, and a reset returns it to following.
 *
 *   HOW. Two starts of one node on one database; between them the suite stores one row as an earlier
 *   version left it. The limits are read back on the Config list and by the requests a route accepts.
 *
 *   It runs its own node, on the run's backend (test/helpers/own-node-db.ts), on port 28547.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-config-ranges-and-limits
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 45.3 and 50.2; Jouni, 2026-12-24).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { assert, finish, test } from './helpers/harness.js';
import { registerOwner, ownerToken } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { createStorage } from '../src/storage/storage-factory.js';

const PORT = 28547;
const BASE = `http://127.0.0.1:${PORT}`;
const STAMP = Date.now().toString(36).slice(-6);
const FOLLOWERS = ['owners', 'ghii', 'flags', 'appeals', 'admin_setup', 'federation', 'catalogue', 'auth_challenge'];

const short = (v: unknown): string => JSON.stringify(v).slice(0, 500);

async function json(path: string, token?: string, method = 'GET', body?: unknown): Promise<{ status: number; body: any; headers: Headers }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : { _raw: await res.text() }, headers: res.headers };
}

const db = await ownNodeDb(String(PORT));
let log = '';
process.on('exit', (code) => { if (code !== 0) console.log(log.split(/\r?\n/).slice(-30).join('\n')); });
let node: ChildProcess | null = null;

async function startNode(): Promise<void> {
    log = '';
    const env: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(env)) if (k.startsWith('AIMEAT_') || k === 'DATABASE_URL') delete env[k];
    Object.assign(env, db.env, {
        AIMEAT_PORT: String(PORT),
        AIMEAT_BASE_URL: BASE,
        AIMEAT_NODE_ID: `aimeat-test-001-range${STAMP}`,
        AIMEAT_ADMIN_PASSWORD: `Range-Admin-${STAMP}-Pw!`,
        AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_WORK: '1000',
        // One of the followers is set by the host, so it keeps its own number.
        AIMEAT_RL_APPEALS: '77',
        AIMEAT_SMTP_HOST: '',
    });
    node = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    node.stdout?.on('data', (d: Buffer) => { log += d.toString(); });
    node.stderr?.on('data', (d: Buffer) => { log += d.toString(); });
    await waitForServer(node, BASE, { label: 'the ranges-and-limits node' });
}

async function stopNode(): Promise<void> {
    if (!node || node.exitCode !== null) return;
    node.kill('SIGTERM');
    await Promise.race([once(node, 'exit'), new Promise(r => setTimeout(r, 10_000))]);
}

/** The Config list's value of each `rate_limits.<name>`. */
async function limits(token: string): Promise<Record<string, number>> {
    const r = await json('/v1/admin/config?section=rate_limits', token);
    assert(r.status === 200, `config list: ${r.status} ${short(r.body)}`);
    return Object.fromEntries(['global', ...FOLLOWERS].map(n => [n, r.body.data.schema[`rate_limits.${n}`]?.value]));
}
/** What every follower reads when each unset one follows `n` and the ones in `own` keep their number. */
const expected = (n: number, own: Record<string, number> = {}): Record<string, number> =>
    Object.fromEntries([['global', n], ...FOLLOWERS.map(f => [f, own[f] ?? (f === 'appeals' ? 77 : n)])]);
const same = (a: Record<string, number>, b: Record<string, number>): boolean => Object.keys(b).every(k => a[k] === b[k]);

async function outOfRange(token: string): Promise<{ zone: string; items: any[] }> {
    const r = await json('/v1/admin/security/overview', token);
    assert(r.status === 200, `overview: ${r.status} ${short(r.body)}`);
    return r.body.data.now.settings_out_of_range;
}

console.log('\n=== Settings outside their range, and the limits that follow the global one ===\n');

try {
    await startNode();
    const operator = await registerOwner(BASE, `rangeop${STAMP}`);
    let opToken = operator.token;
    const member = await registerOwner(BASE, `rangemem${STAMP}`);
    const agent = await makeAgent(BASE, operator, ['operator:admin'], `ranger${STAMP}`);
    let session: McpSession = await openSession(BASE, agent.token);

    await test('a node on its own defaults lists no setting outside its range', async () => {
        assert(short(await outOfRange(opToken)) === short({ zone: 'healthy', items: [] }), `expected none: ${short(await outOfRange(opToken))}`);
    });

    await test('a global limit saved over REST is followed by the limits nobody set, and the one the host set stays', async () => {
        const put = await json('/v1/admin/config', opToken, 'PUT', { changes: [{ path: 'rate_limits.global', value: 640 }] });
        assert(put.status === 200, `PUT: ${put.status} ${short(put.body)}`);
        const now = await limits(opToken);
        assert(same(now, expected(640)), `limits after the change: ${short(now)}`);
    });

    await test('the operator\'s agent changes it with aimeat_admin_config_set, and the limits follow there too', async () => {
        const r = await callTool(session, 'aimeat_admin_config_set', { changes: [{ path: 'rate_limits.global', value: 620 }, { path: 'rate_limits.catalogue', value: 33 }] });
        assert(!r.isError, `config_set: ${r.text.slice(0, 400)}`);
        const now = await limits(opToken);
        assert(same(now, expected(620, { catalogue: 33 })), `limits after the agent's change: ${short(now)}`);
    });

    /** The limit the running limiter states to a caller without a credential, who gets half of the setting. */
    const stated = async (): Promise<number> => Number((await json('/v1/catalogue/agents')).headers.get('x-ratelimit-limit'));

    await test('the running limiter uses the number that was set', async () => {
        assert(await stated() === 17, `half of 33, rounded up, is 17; the answer states ${await stated()}`);
    });

    await test('a reset of a limit returns it to following, at once and at the next change', async () => {
        const del = await json('/v1/admin/config/rate_limits.catalogue', opToken, 'DELETE');
        assert(del.status === 200, `DELETE: ${del.status} ${short(del.body)}`);
        let now = await limits(opToken);
        assert(same(now, expected(620)), `limits after the reset: ${short(now)}`);
        assert(await stated() === 310, `the running limiter follows too: half of 620, got ${await stated()}`);
        const put = await json('/v1/admin/config', opToken, 'PUT', { changes: [{ path: 'rate_limits.global', value: 610 }] });
        assert(put.status === 200, `PUT: ${put.status} ${short(put.body)}`);
        now = await limits(opToken);
        assert(same(now, expected(610)), `limits after the next change: ${short(now)}`);
    });

    await test('a member cannot change the global limit, and nothing moves', async () => {
        const put = await json('/v1/admin/config', member.token, 'PUT', { changes: [{ path: 'rate_limits.global', value: 1 }] });
        assert(put.status === 403, `member PUT: ${put.status} ${short(put.body)}`);
        const now = await limits(opToken);
        assert(same(now, expected(610)), `limits after the refusal: ${short(now)}`);
    });

    // The row an earlier version of the node accepted: larger than the limit the Config page enforces now.
    await stopNode();
    const storage = await createStorage({ provider: db.provider, sqlitePath: db.sqlitePath || undefined, dbUrl: db.dbUrl || undefined });
    await storage.setConfigValue('moderation.auto_hide_threshold', '5000');
    await (storage as unknown as { close?(): Promise<void> | void }).close?.();
    await startNode();
    opToken = await ownerToken(BASE, operator.name);
    session = await openSession(BASE, agent.token);
    const threshold = { path: 'moderation.auto_hide_threshold', value: 5000, range_kind: 'limit', source: 'database' };
    const matches = (i: any): boolean => Object.entries(threshold).every(([k, v]) => i?.[k] === v) && typeof i.range === 'string' && i.range.length > 0;

    await test('the stored global limit is followed at the start too', async () => {
        const now = await limits(opToken);
        assert(same(now, expected(610)), `limits after the restart: ${short(now)}`);
    });

    await test('the node runs on the stored value, and the operator sees it with its range and source', async () => {
        const row = await json('/v1/admin/config?q=auto_hide_threshold', opToken);
        assert(row.body.data.schema['moderation.auto_hide_threshold']?.value === 5000, `value in use: ${short(row.body.data?.schema)}`);
        const o = await outOfRange(opToken);
        assert(o.zone === 'watch' && o.items.length === 1 && matches(o.items[0]), `overview: ${short(o)}`);
    });

    await test('the operator\'s agent reads the same with aimeat_admin_security_overview; a member is refused', async () => {
        const r = await callTool(session, 'aimeat_admin_security_overview');
        const o = r.data?.now?.settings_out_of_range;
        assert(!r.isError && o?.zone === 'watch' && matches(o.items?.[0]), `tool answer: ${short(o ?? r.text)}`);
        const refused = await json('/v1/admin/security/overview', member.token);
        assert(refused.status === 403, `member overview: ${refused.status}`);
    });

    await test('nothing is blocked: a value over a recommended range is saved, used and listed without attention', async () => {
        const put = await json('/v1/admin/config', opToken, 'PUT', { changes: [{ path: 'rate_limits.global', value: 20000 }, { path: 'moderation.auto_hide_threshold', value: 4 }] });
        assert(put.status === 200 && !put.body.data.errors?.length, `PUT: ${put.status} ${short(put.body)}`);
        const o = await outOfRange(opToken);
        const global = o.items.find((i: any) => i.path === 'rate_limits.global');
        assert(o.zone === 'healthy' && global?.value === 20000 && global.range_kind === 'recommended' && global.source === 'database', `overview: ${short(o)}`);
        assert(!o.items.some((i: any) => i.path === 'moderation.auto_hide_threshold'), `the corrected value is still listed: ${short(o)}`);
        const now = await limits(opToken);
        assert(same(now, expected(20000)), `limits: ${short(now)}`);
    });
} finally {
    await stopNode();
}
finish();
