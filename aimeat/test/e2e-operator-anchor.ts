/**
 * @file test/e2e-operator-anchor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node operator keeps one person's connector working (routes/admin/owner-connector.ts;
 *   crewfive recommendation 09, phase B, option A), on a node of its own started with
 *   AIMEAT_AGENT_OPERATOR_ANCHORS=true, as a place bought from the store is. The case it is for, end to
 *   end with the real connector: a person's connector holds a 90-day device credential and nothing else;
 *   the operator makes the person's anchor, the connector starts holding it, and the operator moves the
 *   person's agent onto its own key, with no session of the person. Each step read back as the person.
 *   Refused, and nothing made: a person who is not the operator, the operator's agent without
 *   operator:admin, an unknown account, the shared anonymous account, a closed account, an empty list to move. The switch off is
 *   proven in e2e-connector-anchor.ts on the shared node. The fleet service's case beside it: the operator's own account is the
 *   person, as on a place bought from the store, and the node's admin password makes that account's anchor and moves its
 *   agent, each act in the account's own history; a wrong password is refused and makes nothing.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=operator-anchor
 * @version-history
 *   2026-12-22 — The daemon's start is awaited with waitForDaemon (test/helpers/wait-for-daemon.ts) before its rows are read.
 *   2026-12-21 — The admin password's acts on the operator's own account.
 *   2026-12-21 — Initial (crewfive recommendation 09, phase B, option A).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb, type OwnNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { waitForDaemon } from './helpers/wait-for-daemon.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { generateAgentKey } from '../src/cli/connect/agent-key.js';

const PORT = process.env.E2E_OPERATOR_ANCHOR_PORT ?? '28993';
const BASE = `http://127.0.0.1:${PORT}`;
const TAG = Date.now().toString(36).slice(-6);
const ADMIN_PW = randomBytes(16).toString('base64url');
const home = resolve(process.cwd(), `test/.tmp-operator-anchor-${TAG}`);

// The shared harness, pointed at this suite's own node: its BASE is read from E2E_BASE when it loads.
process.env.E2E_BASE = BASE;
const harness = await import('./helpers/harness.js');
const { test, json, expectRefusal, finish } = harness;
// An assertion function needs its type written out where it is declared (TS2775).
const assert: (cond: unknown, msg: string) => asserts cond = harness.assert;
const auth = (t: string): Record<string, string> => ({ Authorization: `Bearer ${t}` });
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

const db: OwnNodeDb = await ownNodeDb('operator-anchor');
async function startServer(): Promise<ChildProcess> {
    const env = {
        ...process.env, ...db.env,
        AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_ADMIN_PASSWORD: ADMIN_PW,
        AIMEAT_AGENT_OPERATOR_ANCHORS: 'true',
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_GHII: '1000',
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
    };
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
    return waitForServer(child, BASE, { label: 'the operator-anchor node' });
}
async function stop(child: ChildProcess | null): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await once(child, 'exit');
    clearTimeout(timer);
}

console.log('\n=== The operator keeps a person\'s connector working ===\n');

const server = await startServer();
let daemon: ChildProcess | null = null;
let daemonOut = '';
try {
    let OP!: RegisteredOwner;
    let B!: RegisteredOwner;
    const ANCHOR = `anc-${TAG}`;
    const WORKER = `conc-${TAG}`;
    const anchorKey = await generateAgentKey();
    // The operator's own account as the person, reached with the admin password only.
    const OP_ANCHOR = `anco-${TAG}`;
    const OP_WORKER = `conco-${TAG}`;
    const opAnchorKey = await generateAgentKey();
    const pw = (): Record<string, string> => ({ 'X-Admin-Password': ADMIN_PW });

    await test('setup: the operator, a person, and the person\'s agent on a device credential in the connector\'s home', async () => {
        OP = await setupOperator(BASE, ADMIN_PW, `op${TAG}`);
        B = await registerOwner(BASE, `pb${TAG}`);
        const dev = await connectAgentByDevice(BASE, { owner: B.name, ownerToken: B.token, name: WORKER, scopes: ['memory:read', 'messages:read'] });
        mkdirSync(join(home, 'tokens'), { recursive: true });
        mkdirSync(join(home, 'agents', B.name, WORKER), { recursive: true });
        writeFileSync(join(home, 'tokens', `${WORKER}@${B.name}.token`), dev.token, { mode: 0o600 });
        writeFileSync(join(home, 'agents', B.name, WORKER, 'config.yaml'), `node_url: ${BASE}\n`);
        const opDev = await connectAgentByDevice(BASE, { owner: OP.name, ownerToken: OP.token, name: OP_WORKER, scopes: ['memory:read'] });
        mkdirSync(join(home, 'agents', OP.name, OP_WORKER), { recursive: true });
        writeFileSync(join(home, 'tokens', `${OP_WORKER}@${OP.name}.token`), opDev.token, { mode: 0o600 });
        writeFileSync(join(home, 'agents', OP.name, OP_WORKER, 'config.yaml'), `node_url: ${BASE}\n`);
        const list = await json(`/v1/agents?owner=${B.name}`, { headers: auth(B.token) });
        const row = (list.body?.data?.agents ?? []).find((a: any) => a.name === WORKER);
        assert(row && (row.identity_version ?? 1) !== 2, `the agent is on a device credential: ${JSON.stringify(row?.identity_version)}`);
    });

    await test('REFUSED, nothing made: a person who is not the operator, the operator\'s agent without operator:admin, an unknown or closed account, an empty list', async () => {
        const body = JSON.stringify({ name: ANCHOR, public_key: anchorKey.publicKey });
        const refused1 = await json(`/v1/admin/owners/${B.name}/connector-anchor`, { method: 'POST', headers: auth(B.token), body });
        expectRefusal(refused1, 403, 'ACCESS_DENIED');
        const opAgent = await makeAgent(BASE, OP, ['*']);
        const refused2 = await json(`/v1/admin/owners/${B.name}/connector-anchor`, { method: 'POST', headers: auth(opAgent.token), body });
        expectRefusal(refused2, 403, 'SCOPE_DENIED');
        const refused3 = await json(`/v1/admin/owners/nobody${TAG}/connector-anchor`, { method: 'POST', headers: auth(OP.token), body });
        expectRefusal(refused3, 404, 'NOT_FOUND');
        // Found by the change prover on 2026-12-21: the shared anonymous account took an anchor.
        const refusedAnon = await json('/v1/admin/owners/anonymous/connector-anchor', { method: 'POST', headers: auth(OP.token), body });
        expectRefusal(refusedAnon, 403, 'ANONYMOUS_ACCOUNT');
        const refusedAnonMove = await json('/v1/admin/owners/anonymous/agents/migrate', { method: 'POST', headers: auth(OP.token), body: JSON.stringify({ agents: ['x'] }) });
        expectRefusal(refusedAnonMove, 403, 'ANONYMOUS_ACCOUNT');
        const closed = await registerOwner(BASE, `pc${TAG}`);
        const off = await json(`/v1/admin/owners/${closed.name}/disable`, { method: 'POST', headers: auth(OP.token), body: '{}' });
        assert(off.status === 200, `disable: ${off.status} ${JSON.stringify(off.body?.error)}`);
        const refused4 = await json(`/v1/admin/owners/${closed.name}/connector-anchor`, { method: 'POST', headers: auth(OP.token), body });
        expectRefusal(refused4, 409, 'ACCOUNT_DISABLED');
        const refused5 = await json(`/v1/admin/owners/${B.name}/agents/migrate`, { method: 'POST', headers: auth(OP.token), body: JSON.stringify({ agents: [] }) });
        expectRefusal(refused5, 400, 'VALIDATION_ERROR');
        const all = await json('/v1/admin/agents?limit=500', { headers: auth(OP.token) });
        const made = (all.body?.data?.agents ?? []).filter((a: any) => String(a.name) === ANCHOR);
        assert(all.status === 200 && made.length === 0, `read back: no anchor was made by a refusal (${made.length})`);
    });

    await test('the operator makes the person\'s anchor; the person reads it in their history and not among their agents', async () => {
        const r = await json(`/v1/admin/owners/${B.name}/connector-anchor`, { method: 'POST', headers: auth(OP.token), body: JSON.stringify({ name: ANCHOR, public_key: anchorKey.publicKey }) });
        assert(r.status === 201 && r.body?.data?.agent?.name === ANCHOR, `anchor: ${r.status} ${JSON.stringify(r.body?.error)}`);
        assert(JSON.stringify(r.body.data.agent.scopes) === JSON.stringify(['agent:enrol', 'agent:read']), `its two words: ${JSON.stringify(r.body.data.agent.scopes)}`);
        const gaii = r.body.data.agent.gaii as string;
        mkdirSync(join(home, 'keys'), { recursive: true });
        mkdirSync(join(home, 'agents', B.name, ANCHOR), { recursive: true });
        writeFileSync(join(home, 'keys', `${ANCHOR}@${B.name}.key`), JSON.stringify({ ...anchorKey, gaii, nodeId: gaii.slice(gaii.lastIndexOf('@') + 1) }), { mode: 0o600 });
        writeFileSync(join(home, 'agents', B.name, ANCHOR, 'config.yaml'), `node_url: ${BASE}\nanchor: true\n`);
        const list = await json(`/v1/agents?owner=${B.name}`, { headers: auth(B.token) });
        assert(!(list.body?.data?.agents ?? []).some((a: any) => a.name === ANCHOR), 'the anchor is not on the person\'s agent list');
        const events = await json('/v1/account/events?limit=50', { headers: auth(B.token) });
        const acted = JSON.stringify(events.body?.data ?? {});
        assert(events.status === 200 && acted.includes('operator_acted') && acted.includes(ANCHOR), `the person's history names the operator's act: ${events.status} ${acted.slice(0, 300)}`);
    });

    await test('the admin password: a wrong one is refused and makes nothing; the right one makes the operator\'s own anchor, in the operator\'s own history', async () => {
        const body = JSON.stringify({ name: OP_ANCHOR, public_key: opAnchorKey.publicKey });
        const wrong = await json(`/v1/admin/owners/${OP.name}/connector-anchor`, { method: 'POST', headers: { 'X-Admin-Password': `${ADMIN_PW}x` }, body });
        expectRefusal(wrong, 401, 'AUTH_REQUIRED');
        const wrongMove = await json(`/v1/admin/owners/${OP.name}/agents/migrate`, { method: 'POST', headers: { 'X-Admin-Password': `${ADMIN_PW}x` }, body: JSON.stringify({ agents: [OP_WORKER] }) });
        expectRefusal(wrongMove, 401, 'AUTH_REQUIRED');
        const none = await json('/v1/admin/agents?limit=500', { headers: auth(OP.token) });
        assert(!(none.body?.data?.agents ?? []).some((a: any) => String(a.name) === OP_ANCHOR), 'read back: the wrong password made no anchor');
        const r = await json(`/v1/admin/owners/${OP.name}/connector-anchor`, { method: 'POST', headers: pw(), body });
        assert(r.status === 201 && r.body?.data?.agent?.name === OP_ANCHOR, `anchor by password: ${r.status} ${JSON.stringify(r.body?.error)}`);
        const gaii = r.body.data.agent.gaii as string;
        mkdirSync(join(home, 'agents', OP.name, OP_ANCHOR), { recursive: true });
        writeFileSync(join(home, 'keys', `${OP_ANCHOR}@${OP.name}.key`), JSON.stringify({ ...opAnchorKey, gaii, nodeId: gaii.slice(gaii.lastIndexOf('@') + 1) }), { mode: 0o600 });
        writeFileSync(join(home, 'agents', OP.name, OP_ANCHOR, 'config.yaml'), `node_url: ${BASE}\nanchor: true\n`);
        // recordOperatorAction skips an operator's act in their own account; the password's act is not theirs.
        const events = await json('/v1/account/events?limit=50', { headers: auth(OP.token) });
        const acted = JSON.stringify(events.body?.data ?? {});
        assert(events.status === 200 && acted.includes('operator_acted') && acted.includes(OP_ANCHOR) && acted.includes('admin-password:'),
            `the operator's own history names the password's act: ${events.status} ${acted.slice(0, 300)}`);
    });

    await test('the connector starts holding the anchor and the agent; the computer\'s row lists the anchor', async () => {
        daemon = spawn(process.execPath, [...nodeEntryArgs(), 'connect', 'serve', '--http'], { cwd: process.cwd(), env: { ...process.env, AIMEAT_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
        daemon.stdout?.on('data', (d) => { daemonOut += d; });
        daemon.stderr?.on('data', (d) => { daemonOut += d; });
        await waitForDaemon(daemon, home, () => daemonOut);
        let row: any = null;
        for (let i = 0; i < 200 && !row; i++) {
            await sleep(150);
            const c = await json('/v1/agents/v2/connectors', { headers: auth(B.token) });
            row = (c.body?.data?.connectors ?? []).find((x: any) => x.online && (x.anchors ?? []).includes(ANCHOR) && (x.agents ?? []).includes(WORKER)) ?? null;
        }
        assert(row, `no connector online holding ${ANCHOR} and ${WORKER}\n${daemonOut.slice(-1200)}`);
        let opRow: any = null;
        for (let i = 0; i < 200 && !opRow; i++) {
            const c = await json('/v1/agents/v2/connectors', { headers: auth(OP.token) });
            opRow = (c.body?.data?.connectors ?? []).find((x: any) => x.online && (x.anchors ?? []).includes(OP_ANCHOR) && (x.agents ?? []).includes(OP_WORKER)) ?? null;
            if (!opRow) await sleep(150);
        }
        assert(opRow?.online === true && (opRow.anchors ?? []).includes(OP_ANCHOR), `no connector online holding ${OP_ANCHOR} and ${OP_WORKER} for the operator\n${daemonOut.slice(-1200)}`);
        const served = JSON.parse(readFileSync(join(home, 'serve.json'), 'utf-8'));
        assert((served.agents as any[]).find((a) => a.agent === ANCHOR)?.anchor === true, 'serve.json marks the anchor\'s row');
    });

    await test('the operator moves the person\'s agent onto its own key; the person reads identity_version 2', async () => {
        const r = await json(`/v1/admin/owners/${B.name}/agents/migrate`, { method: 'POST', headers: auth(OP.token), body: JSON.stringify({ agents: [WORKER] }) });
        assert(r.status === 200 && (r.body?.data?.moved ?? []).includes(WORKER), `migrate: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}\n${daemonOut.slice(-800)}`);
        const list = await json(`/v1/agents?owner=${B.name}`, { headers: auth(B.token) });
        const row = (list.body?.data?.agents ?? []).find((a: any) => a.name === WORKER);
        assert(row?.identity_version === 2, `read back as the person: ${JSON.stringify(row?.identity_version)}`);
        assert(JSON.stringify(row?.default_scopes ?? []).includes('memory:read'), `its permissions are unchanged: ${JSON.stringify(row?.default_scopes)}`);
        assert(existsSync(join(home, 'keys', `${WORKER}@${B.name}.key`)), 'the connector keeps the agent\'s new key');
        const events = await json('/v1/account/events?limit=50', { headers: auth(B.token) });
        assert(JSON.stringify(events.body?.data ?? {}).includes(WORKER), 'the person\'s history names the move');
        const refused6 = await json(`/v1/admin/owners/${B.name}/agents/migrate`, { method: 'POST', headers: auth(OP.token), body: JSON.stringify({ agents: [WORKER] }) });
        expectRefusal(refused6, 409, 'NOTHING_TO_MIGRATE');
        const again = await json(`/v1/agents?owner=${B.name}`, { headers: auth(B.token) });
        const still = (again.body?.data?.agents ?? []).find((a: any) => a.name === WORKER);
        assert(still?.identity_version === 2, `read back after the refused second move: ${JSON.stringify(still?.identity_version)}`);
    });

    await test('the admin password moves the operator\'s own agent onto its own key; the operator reads identity_version 2 and the move in their history', async () => {
        const r = await json(`/v1/admin/owners/${OP.name}/agents/migrate`, { method: 'POST', headers: pw(), body: JSON.stringify({ agents: [OP_WORKER] }) });
        assert(r.status === 200 && (r.body?.data?.moved ?? []).includes(OP_WORKER), `migrate by password: ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}\n${daemonOut.slice(-800)}`);
        const list = await json(`/v1/agents?owner=${OP.name}`, { headers: auth(OP.token) });
        const row = (list.body?.data?.agents ?? []).find((a: any) => a.name === OP_WORKER);
        assert(row?.identity_version === 2, `read back as the operator: ${JSON.stringify(row?.identity_version)}`);
        assert(existsSync(join(home, 'keys', `${OP_WORKER}@${OP.name}.key`)), 'the connector keeps the operator\'s agent\'s new key');
        const events = await json('/v1/account/events?limit=50', { headers: auth(OP.token) });
        const moved = (events.body?.data?.events ?? []).some((e: any) => e.kind === 'operator_acted' && e.data?.action === 'migrate' && String(e.subject ?? '').includes(OP_WORKER));
        assert(moved === true, `the operator's own history names the move: ${JSON.stringify(events.body?.data ?? {}).slice(0, 300)}`);
    });
} finally {
    await stop(daemon);
    await stop(server);
    await sleep(300);
    try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
}

finish();
