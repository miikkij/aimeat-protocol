/**
 * @file test/e2e-hosted-computers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A computer the operator runs for one account (services/operator/hosted-computers.ts), from the order
 *   to its end, on a node in consumer mode with the real connector (`aimeat connect serve`).
 *
 *   WHAT THIS PROVES.
 *   - The buyer sees the computer at once, and it connects with nothing but its id file and the key pair made
 *     on it. The buyer presses one button and has working agents on it.
 *   - Each call is sent twice, because a program that got no answer sends it again: the second changes nothing.
 *   - A new key ends what was on the old disk, and the agents start on the new one by themselves.
 *   - The end of the order ends every key on the computer. The agents and their records stay.
 *   - Only the operator, or their agent with operator:admin, does this, on REST and over MCP. The neighbour
 *     sees nothing of it, and their account is the same before and after.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-hosted-computers
 * @version-history
 *   2026-12-30 — A disk whose keys ended may hold no agent file any more, and its connector then ends at
 *     once (switchOnCutOff); the suite needed it to start, which depended on when the node's word arrived.
 *   2026-12-30 — The person's published page does not name the holder of the computer's connection.
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 9).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { waitForDaemon } from './helpers/wait-for-daemon.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';
import { generateAgentKey } from '../src/cli/connect/agent-key.js';

const PORT = process.env.E2E_HOSTED_COMPUTERS_PORT ?? '28756';
const BASE = `http://127.0.0.1:${PORT}`;
const TAG = Date.now().toString(36).slice(-6);
const ADMIN_PW = randomBytes(16).toString('base64url');
const SHOP = 'https://shop.example/computer';

// The shared harness, pointed at this suite's own node: its BASE is read from E2E_BASE when it loads.
process.env.E2E_BASE = BASE;
const harness = await import('./helpers/harness.js');
const { test, json, expectRefusal, finish } = harness;
// An assertion function needs its type written out where it is declared (TS2775).
const assert: (cond: unknown, msg: string) => asserts cond = harness.assert;
type AgentKey = Awaited<ReturnType<typeof generateAgentKey>>;
type Answer = { status: number; body: any };

const db = await ownNodeDb('hosted-computers');
const homes: string[] = [];
const daemons: ChildProcess[] = [];

async function stop(child: ChildProcess | null | undefined): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await once(child, 'exit');
    clearTimeout(timer);
}
const send = (method: string, path: string, token: string, body?: unknown): Promise<Answer> =>
    json(path, { method, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const said = (r: Answer) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 400)}`;
const ok = (r: Answer, what: string, status = 200): any => { assert(r.status === status, `${what}: ${said(r)}`); return r.body.data; };
async function until<T>(what: string, read: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const v = await read();
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise(r => setTimeout(r, 200));
    }
}

/** The disk of a new computer: its id file, and the anchor's key with its config, as the operator's program writes them. */
function disk(view: any, key: AgentKey): string {
    const home = resolve(process.cwd(), `test/.tmp-hosted-${TAG}-${homes.length}`);
    homes.push(home);
    const { name, gaii } = view.anchor as { name: string; gaii: string };
    mkdirSync(join(home, 'keys'), { recursive: true });
    mkdirSync(join(home, 'agents', view.owner, name), { recursive: true });
    writeFileSync(join(home, 'install-id'), `${view.connector_id}\n`);
    writeFileSync(join(home, 'keys', `${name}@${view.owner}.key`), JSON.stringify({ ...key, gaii, nodeId: gaii.slice(gaii.lastIndexOf('@') + 1) }), { mode: 0o600 });
    writeFileSync(join(home, 'agents', view.owner, name, 'config.yaml'), `node_url: ${BASE}\nanchor: true\n`);
    return home;
}
async function switchOn(home: string): Promise<{ child: ChildProcess; out: () => string }> {
    let text = '';
    const child = spawn(process.execPath, [...nodeEntryArgs(), 'connect', 'serve', '--http'], { cwd: process.cwd(), env: { ...process.env, AIMEAT_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    daemons.push(child);
    child.stdout?.on('data', d => { text += d; });
    child.stderr?.on('data', d => { text += d; });
    await waitForDaemon(child, home, () => text);
    return { child, out: () => text };
}
/**
 * Start the connector on a disk whose keys the node ended. The node tells the old connector to remove
 * each agent's files, and the connection can close before the last of these messages, so the disk holds
 * either a dead key, and the connector starts and joins nothing, or no agent at all, and it ends at once
 * and says so: null. Any other end is a failure.
 */
async function switchOnCutOff(home: string): Promise<Awaited<ReturnType<typeof switchOn>> | null> {
    try { return await switchOn(home); } catch (err) {
        if (String(err).includes('No agents configured')) return null;
        throw err;
    }
}

console.log('\n=== A computer the operator runs for an account ===\n');

const server = await waitForServer(spawn('node', [...nodeEntryArgs(), 'start', ...db.args], {
    env: {
        ...process.env, ...db.env,
        AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_ADMIN_PASSWORD: ADMIN_PW,
        AIMEAT_NODE_MODE: 'consumer', AIMEAT_REGISTRATION_MODE: 'open', AIMEAT_AGENT_OPERATOR_ANCHORS: 'true',
        AIMEAT_SITE_STORE_COMPUTER_URL: SHOP,
        AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_RL_MEMORY: '1000', AIMEAT_RL_GHII: '1000',
        AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd(),
}), BASE, { label: 'the hosted-computers node' });

try {
    let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
    let shop!: McpAgent;
    let key!: AgentKey;
    let order!: any;
    let first: { child: ChildProcess; out: () => string } | null = null;
    let agents: string[] = [];
    let bobBefore = '';
    const at = (who: { name: string }, rest = '') => `/v1/admin/owners/${who.name}/computers/order-7${rest}`;
    const computers = async (who: RegisteredOwner) => ok(await send('GET', '/v1/agents/v2/connectors', who.token), 'the computers');
    const events = async (who: RegisteredOwner, action: string): Promise<any[]> =>
        (ok(await send('GET', '/v1/account/events?limit=100', who.token), 'the history').events as any[]).filter(e => e.kind === 'operator_acted' && e.data?.area === 'computer' && e.data?.action === action);
    const agentRows = async (who: RegisteredOwner) => (ok(await send('GET', `/v1/agents?owner=${who.name}`, who.token), 'the agents').agents as any[]);
    const neighbour = async () => JSON.stringify([
        await computers(bob), (await agentRows(bob)).map(a => a.name), ok(await send('GET', '/v1/notifications', bob.token), 'his notifications').total,
        (ok(await send('GET', '/v1/account/events?limit=100', bob.token), 'his history').events as any[]).length,
    ]);

    await test('fixture: the operator, the shop as their agent, a buyer and a neighbour', async () => {
        op = await setupOperator(BASE, ADMIN_PW, `op${TAG}`);
        alice = await registerOwner(BASE, `alma${TAG}`);
        bob = await registerOwner(BASE, `bert${TAG}`);
        shop = await makeAgent(BASE, op, ['operator:admin']);
        key = await generateAgentKey();
        bobBefore = await neighbour();
        const none = await computers(alice);
        assert(none.connectors.length === 0 && none.buy_computer_url === SHOP, `no computer, and where one is bought: ${JSON.stringify(none)}`);
    });

    await test('REFUSED, nothing made: the buyer, the neighbour, their agent and the operator\'s agent without operator:admin, on every call', async () => {
        const plain = await makeAgent(BASE, op, ['*'], `plain${TAG}`);
        const hers = await makeAgent(BASE, alice, ['*'], `hers${TAG}`);
        const body = { public_key: key.publicKey };
        for (const [token, code] of [[alice.token, 'ACCESS_DENIED'], [bob.token, 'ACCESS_DENIED'], [hers.token, 'ACCESS_DENIED'], [plain.token, 'SCOPE_DENIED']] as const) {
            for (const [method, path] of [
                ['PUT', `/v1/admin/owners/${alice.name}/computers/order-7`], ['PUT', `/v1/admin/owners/${alice.name}/computers/order-7/key`],
                ['GET', `/v1/admin/owners/${alice.name}/computers/order-7`], ['GET', '/v1/admin/computers'],
                ['DELETE', `/v1/admin/owners/${alice.name}/computers/order-7`],
            ] as const) {
                const refused = await send(method, path, token, method === 'PUT' ? body : undefined);
                expectRefusal(refused, 403, code);
            }
        }
        for (const token of [hers.token, plain.token]) {
            const over = await callTool(await openSession(BASE, token, 'hosted-refused'), 'aimeat_admin_computers', { action: 'add', name: alice.name, ref: 'order-7', public_key: key.publicKey });
            assert(over.isError, `refused over MCP: ${over.text.slice(0, 200)}`);
        }
        assert(ok(await send('GET', '/v1/admin/computers', shop.token), 'the list').total === 0, 'read back: no computer was made');
        ok(await send('DELETE', `/v1/agents/${hers.name}`, alice.token), 'the buyer\'s test agent goes');
    });

    await test('the order: sent twice it makes one computer, and the buyer sees it before it connects', async () => {
        const body = { public_key: key.publicKey, name: 'Oma tietokone', notice: 'Maksettu 31.1. asti.' };
        order = ok(await send('PUT', at(alice), shop.token, body), 'the order', 201);
        const again = ok(await send('PUT', at(alice), shop.token, body), 'the same order again');
        assert(again.connector_id === order.connector_id && again.changed === false, `nothing new: ${JSON.stringify(again)}`);
        assert(order.state === 'waiting', `it waits for its computer: ${order.state}`);
        const { connectors } = await computers(alice);
        assert(connectors.length === 1 && connectors[0].id === order.connector_id && connectors[0].name === 'Oma tietokone' && connectors[0].online === false, `on her list: ${JSON.stringify(connectors)}`);
        assert(connectors[0].hosted?.notice === 'Maksettu 31.1. asti.' && connectors[0].hosted.connected_before === false, `with the operator's text: ${JSON.stringify(connectors[0].hosted)}`);
        assert(!(await agentRows(alice)).some(a => a.name === order.anchor.name), 'and no new agent on her agent list');
        // The holder of its connection is counted and listed as an agent nowhere.
        const profile = ok(await send('GET', `/v1/owners/${alice.name}`, alice.token), 'her profile') as { agents: Array<{ gaii: string }> };
        const security = ok(await send('GET', '/v1/security/overview', alice.token), 'her Security page') as { agents: Array<{ gaii: string }> };
        // Her published page names whose public records it may read: hers and her agents'.
        ok(await send('PUT', '/v1/portfolio/upload', alice.token, { html: '<!doctype html><title>A</title><h1>A</h1>' }), 'her page');
        ok(await send('PUT', '/v1/portfolio/config', alice.token, { enabled: true }), 'her page is on');
        const page = ok(await send('GET', `/v1/portfolio/data/${alice.name}`, alice.token), 'her page is read') as { owner_gaiis: string[] };
        assert(page.owner_gaiis.length > 0, 'the page names her');
        for (const [where, list] of [['profile', profile.agents], ['Security page', security.agents], ['page', page.owner_gaiis.map(gaii => ({ gaii }))]] as const) {
            assert(!list.some(a => a.gaii === order.anchor.gaii), `and none in her ${where}: ${JSON.stringify(list)}`);
        }
        assert((await events(alice, 'add')).length === 1, 'one line in her history');
        expectRefusal(await send('PUT', at(alice), shop.token, { public_key: (await generateAgentKey()).publicKey }), 409, 'KEY_DIFFERS');
    });

    await test('the computer connects with its id file and its key only, and the buyer is told', async () => {
        first = await switchOn(disk(order, key));
        const row = await until(`the computer to connect\n${first.out().slice(-800)}`, async () => (await computers(alice)).connectors.find((c: any) => c.online));
        assert(row.id === order.connector_id && row.anchors.includes(order.anchor.name), `it is the ordered one: ${JSON.stringify(row)}`);
        assert((await computers(alice)).connectors.length === 1, 'and the only one');
        const told = await until('the notification', async () => (ok(await send('GET', '/v1/notifications', alice.token), 'notifications').notifications as any[]).filter(n => n.type === 'computer_ready')[0]);
        assert(JSON.stringify(told).includes('Oma tietokone'), `it names the computer: ${JSON.stringify(told)}`);
        const seen = ok(await send('GET', at(alice), shop.token), 'the shop reads it');
        assert(seen.state === 'online' && !!seen.last_seen, `online: ${JSON.stringify(seen)}`);
    });

    await test('one press of the buyer makes working agents on it', async () => {
        const made = ok(await send('POST', '/v1/agents/v2/basic-agents', alice.token, {}), 'the button');
        agents = (made.enrolled as any[]).map(e => e.name);
        assert(agents.length >= 2, `agents with a key: ${JSON.stringify(made)}\n${first!.out().slice(-800)}`);
        const row = await until('the computer to hold them', async () => (await computers(alice)).connectors.find((c: any) => agents.every(a => c.agents.includes(a))));
        assert(row.id === order.connector_id, 'on the computer she bought');
        assert(ok(await send('GET', at(alice), shop.token), 'the shop reads it').agents === agents.length, 'the shop reads how many, not which');
        ok(await send('POST', '/v1/memory', alice.token, { key: 'notes.kept', value: { text: 'stays' } }), 'a record', 201);
    });

    await test('no program and no crew file goes on it', async () => {
        const r = await send('POST', '/v1/agents/v2/agent-proposals', alice.token, { name: `file${TAG}`, purpose: 'Runs a file on the computer.', scopes: ['memory:read'], crew_file: true, connector: order.connector_id });
        expectRefusal(r, 400, 'HOSTED_COMPUTER');
        expectRefusal(await send('PUT', `/v1/agents/v2/connectors/${order.connector_id}/programs/${'a'.repeat(64)}`, alice.token, { decision: 'allow' }), 403, 'HOSTED_COMPUTER');
    });

    await test('a new key: the old disk is cut off, and the agents start on the new one by themselves', async () => {
        const old = first!;
        const next = await generateAgentKey();
        const body = { public_key: next.publicKey };
        const changed = ok(await send('PUT', at(alice, '/key'), shop.token, body), 'the new key');
        assert(changed.connector_id === order.connector_id && changed.anchor.name !== order.anchor.name && changed.changed === true, `the same computer, another anchor: ${JSON.stringify(changed)}`);
        assert(ok(await send('PUT', at(alice, '/key'), shop.token, body), 'the same key again').changed === false, 'sent again it changes nothing');
        await until('the old disk to be off the list', async () => (await computers(alice)).connectors.every((c: any) => !c.online));
        await stop(old.child);
        const again = await switchOnCutOff(homes[0]!);
        const second = await switchOn(disk(changed, next));
        const row = await until(`the agents to work on the new disk\n${second.out().slice(-800)}`, async () => (await computers(alice)).connectors.find((c: any) => c.online && agents.every(a => c.agents.includes(a)) && c.waiting.length === 0));
        assert(row.anchors.includes(changed.anchor.name) && !row.anchors.includes(order.anchor.name), `held by the new key: ${JSON.stringify(row)}`);
        // The connector writes a key after the node's answer to the enrolment, so the list may name the agent first.
        await until('their keys on the new disk', async () => readdirSync(join(homes[1]!, 'keys')).filter(f => agents.some(a => f.startsWith(`${a}@`))).length === agents.length);
        assert(row.name === 'Oma tietokone' && (await computers(alice)).connectors.length === 1, 'one computer with its name');
        await stop(again?.child);
        assert((await computers(alice)).connectors[0].online === true, 'the old disk held nothing of the connection');
        first = second;
        order = changed;
        assert((await events(alice, 'replace-key')).length === 1, 'one line in her history');
        assert((ok(await send('GET', '/v1/notifications', alice.token), 'notifications').notifications as any[]).filter(n => n.type === 'computer_ready').length === 1, 'she was told once that it is ready');
    });

    await test('the end of the order, over MCP and sent twice: every key on it ends, the agents and records stay', async () => {
        const mcp = await openSession(BASE, shop.token, 'hosted-computers');
        const ended = await callTool(mcp, 'aimeat_admin_computers', { action: 'remove', name: alice.name, ref: 'order-7' });
        assert(!ended.isError && ended.data?.state === 'removed' && ended.data?.ended?.keys >= agents.length, `ended: ${ended.text.slice(0, 300)}`);
        const again = await callTool(mcp, 'aimeat_admin_computers', { action: 'remove', name: alice.name, ref: 'order-7' });
        assert(!again.isError && again.data?.changed === false, `sent again it changes nothing: ${again.text.slice(0, 300)}`);
        assert((await computers(alice)).connectors.length === 0, 'no computer on her list');
        await stop(first!.child);
        const back = await switchOnCutOff(homes[1]!);
        await new Promise(r => setTimeout(r, 6000));
        assert((await computers(alice)).connectors.length === 0, 'the disk started again joins nothing');
        await stop(back?.child);
        const rows = await agentRows(alice);
        assert(agents.every(a => rows.some(r => r.name === a && !r.enrolled_at)), `her agents stay and wait for a computer: ${JSON.stringify(rows.map(r => [r.name, r.enrolled_at]))}`);
        assert(ok(await send('GET', '/v1/memory/notes.kept', alice.token), 'her record').value.text === 'stays', 'her record stays');
        const [line] = await events(alice, 'remove');
        assert(line && agents.every(a => String(line.data.agents).includes(a)), `her history names the agents: ${JSON.stringify(line)}`);
        expectRefusal(await send('PUT', at(alice), shop.token, { public_key: key.publicKey }), 409, 'COMPUTER_REMOVED');
    });

    await test('the agents start again on the next computer she buys', async () => {
        const k = await generateAgentKey();
        const next = ok(await send('PUT', `/v1/admin/owners/${alice.name}/computers/order-8`, shop.token, { public_key: k.publicKey, name: 'Uusi tietokone' }), 'the next order', 201);
        const on = await switchOn(disk(next, k));
        const row = await until(`the agents on it\n${on.out().slice(-800)}`, async () => (await computers(alice)).connectors.find((c: any) => c.online && agents.every(a => c.agents.includes(a))));
        assert(row.id === next.connector_id, 'on the new one');
        const list = ok(await send('GET', `/v1/admin/computers?name=${alice.name}`, shop.token), 'the shop\'s list');
        assert(list.computers.map((c: any) => `${c.ref} ${c.state}`).join() === 'order-7 removed,order-8 online', `both orders: ${JSON.stringify(list.computers.map((c: any) => [c.ref, c.state]))}`);
    });

    await test('the neighbour\'s account is the same as before', async () => {
        const now = await neighbour();
        assert(now === bobBefore, `before ${bobBefore}\nafter ${now}`);
    });
} finally {
    await Promise.all(daemons.map(stop));
    await stop(server);
    await new Promise(r => setTimeout(r, 300));
    for (const home of homes) try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
}

finish();
