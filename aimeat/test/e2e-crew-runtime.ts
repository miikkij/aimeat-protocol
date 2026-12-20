/**
 * @file test/e2e-crew-runtime.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a crew runtime runs an agent, as the agent list, the Crew tab's read and the
 *   crew calls answer it (services/crews/runtime-presence.ts).
 *
 *   WHAT THIS PROVES. Three agents of one owner: one on a computer whose connector says `crew_def`
 *   (the computer runs crewaimeat), one on a computer whose connector says nothing (a plain connector
 *   holding an agent for another program), and one on no computer at all (an agent in a chat client).
 *   GET /v1/agents and GET /v1/agents/:name/crew carry `crew_runtime` for each, with the reason and
 *   the computer. The agent crewaimeat runs validates, tries and publishes a definition through its
 *   own runtime, and the published revision reads back.
 *
 *   THE REFUSALS. The chat-client agent and the plain-connector agent are refused 409
 *   CREW_RUNTIME_ABSENT on validate, try and publish, and a read afterwards shows nothing was
 *   published. The plain connector is asked and answers NO_HANDLER, and that too reads
 *   CREW_RUNTIME_ABSENT, not CREW_RUNTIME_MISSING. Another owner reads none of it.
 *
 *   EVERY SURFACE. REST, the node's own MCP server as the agent, and the CLI handler run as itself
 *   with the CLI's own client against this node.
 *
 *   THIS SUITE OPENS REAL TUNNELS, like e2e-agent-connectors: the test is the daemon, on a WebSocket
 *   to /v1/connect/tunnel, answering the node's invoke frames.
 *
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=crew-runtime
 * @version-history
 *   v1.1.0 -- 2026-12-20 -- A new agent crewaimeat runs but has not started (no definition yet) is
 *     told that, not to update its runtime. Run on the source before the change: 8 of 10 red, the
 *     first at the agent list's crew_runtime.
 *   v1.0.0 -- 2026-12-20 -- Initial (wish-crew-valikot-vain-koneelle-jolla-crewaimeat-ajaa-agenttia).
 */
import { WebSocket } from 'ws';
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}

async function signOwner(privB64: string, message: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'))).toString('base64');
}

async function setupOwner(label: string) {
    const owner = `crt${label}${Date.now().toString(36)}`;
    let r = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: 'T', password: 'CrewRuntimePass123' }) });
    for (let i = 0; r.status === 429 && i < 8; i++) {
        await new Promise(res => setTimeout(res, 1500));
        r = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: 'T', password: 'CrewRuntimePass123' }) });
    }
    assert(r.status === 201, `ghii ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const tok = await ownerSignIn(BASE, owner, 'CrewRuntimePass123');
    return { owner, auth: { Authorization: `Bearer ${tok.body.data.token as string}` } };
}

async function addAgent(owner: string, auth: Record<string, string>, name: string) {
    const ag = await json('/v1/agents', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ name, owner, capabilities: [], mode: 'interactive', scopes: ['*'] }),
    });
    assert(ag.status === 201, `agent ${ag.status}: ${JSON.stringify(ag.body?.error)}`);
    const gaii = ag.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp: ts, signature: await signOwner(ag.body.data.private_key, gaii + ts) }),
    });
    return { name, gaii, token: tok.body.data.token as string };
}

/** A connector's socket for one agent. `answer` replies to the node's invoke frames; null answers NO_HANDLER. */
function openDaemon(token: string, installId: string, installName: string, features: string | null,
    answer: ((capability: string, input: any) => { ok: boolean; result: unknown }) | null): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
        const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'X-AIMEAT-Install': installId, 'X-AIMEAT-Install-Name': encodeURIComponent(installName) };
        if (features) headers['X-AIMEAT-Features'] = features;
        const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/v1/connect/tunnel', { headers });
        const timer = setTimeout(() => reject(new Error('tunnel did not welcome in time')), 10_000);
        ws.on('message', (data) => {
            let frame: any;
            try { frame = JSON.parse(data.toString()); } catch { return; }
            if (frame.type === 'welcome') { clearTimeout(timer); resolve(ws); return; }
            if (frame.type !== 'invoke') return;
            const r = answer ? answer(frame.capability, frame.input) : { ok: false, result: { code: 'NO_HANDLER', message: 'nothing listening' } };
            ws.send(JSON.stringify({ type: 'invoke_result', id: frame.id, ok: r.ok, result: r.result }));
        });
        ws.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
}

/** crewaimeat's side of the invoke frames: every definition is valid, a trial answers at once. */
const crewaimeat = (capability: string) => {
    if (capability === 'crew.validate') return { ok: true, result: { errors: [] } };
    if (capability === 'crew.try') return { ok: true, result: { output: 'tried' } };
    return { ok: false, result: { code: 'NO_HANDLER', message: 'not this one' } };
};

/** One session on the node's own MCP server, as an agent. */
async function mcpSession(token: string) {
    let sid: string | undefined;
    let id = 0;
    const rpc = async (method: string, params: Record<string, unknown> = {}) => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
                ...(sid ? { 'mcp-session-id': sid, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
        });
        sid = res.headers.get('mcp-session-id') ?? sid;
        const text = await res.text();
        const line = text.split('\n').find(l => l.startsWith('data: '));
        return JSON.parse(line ? line.slice(6) : text);
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e-crew-runtime', version: '1' } });
    return async (name: string, args: Record<string, unknown>) => {
        const body = await rpc('tools/call', { name, arguments: args });
        const t = body?.result?.content?.[0]?.text ?? JSON.stringify(body?.error ?? body);
        let data: any; try { data = JSON.parse(t); } catch { data = null; }
        return { isError: body?.result?.isError === true || !!body?.error, text: t as string, data };
    };
}

const defFor = (agent: string) => ({
    agent_name: agent,
    agents: [{ role: 'Watcher', goal: 'watch', backstory: 'You watch.', allow_delegation: false, tools: ['memory'] }],
    tasks: [{ id: 'watch', description: 'Watch this: {{ctx.prompt}}', expected_output: 'notes', agent: 'Watcher' }],
});

console.log('\n=== Crew runtime: only an agent a crew runtime runs is offered a crew definition ===\n');

async function run() {
    const a = await setupOwner('a');
    const b = await setupOwner('b');
    const crew = await addAgent(a.owner, a.auth, 'crew-seat');
    const plain = await addAgent(a.owner, a.auth, 'plain-seat');
    const chat = await addAgent(a.owner, a.auth, 'chat-only');

    const dCrew = await openDaemon(crew.token, 'inst-crew-server', 'Crew server', 'crew_def,record_spaces', crewaimeat);
    const dPlain = await openDaemon(plain.token, 'inst-plain-laptop', 'Plain laptop', null, null);
    // crewaimeat's computer holding a new agent that has no definition: crewaimeat does not start it,
    // so the socket is held and nothing answers.
    const fresh = await addAgent(a.owner, a.auth, 'fresh-crew');
    const dFresh = await openDaemon(fresh.token, 'inst-fresh-crew', 'Fresh crew computer', 'crew_def', null);

    const rowOf = async (name: string) => ((await json(`/v1/agents?owner=${a.owner}`, { headers: a.auth })).body?.data?.agents as any[] ?? [])
        .find(x => x.name === name);
    const crewRead = (name: string, auth = a.auth) => json(`/v1/agents/${name}/crew`, { headers: auth });
    const post = (name: string, step: string, body: unknown, auth = a.auth) => json(`/v1/agents/${name}/crew/${step}`, {
        method: 'POST', headers: auth, body: JSON.stringify(body),
    });

    // ── 1. What each agent reads ─────────────────────────────────────────────
    await test('the agent list says which agent a crew runtime runs, why, and on which computer', async () => {
        const c = await rowOf('crew-seat');
        const p = await rowOf('plain-seat');
        const h = await rowOf('chat-only');
        assert(c?.crew_runtime?.present === true && c.crew_runtime.reason === 'computer_runs_crews', `crew-seat: ${JSON.stringify(c?.crew_runtime)}`);
        assert(c.crew_runtime.computer?.id === 'inst-crew-server' && c.crew_runtime.computer?.name === 'Crew server', `crew-seat computer: ${JSON.stringify(c.crew_runtime.computer)}`);
        assert(p?.crew_runtime?.present === false && p.crew_runtime.reason === 'computer_did_not_say', `plain-seat: ${JSON.stringify(p?.crew_runtime)}`);
        assert(p.crew_runtime.computer?.name === 'Plain laptop', `plain-seat computer: ${JSON.stringify(p.crew_runtime.computer)}`);
        assert(h?.crew_runtime?.present === false && h.crew_runtime.reason === 'no_computer' && h.crew_runtime.computer === null, `chat-only: ${JSON.stringify(h?.crew_runtime)}`);
    });

    await test('the Crew tab\'s read carries the same answer', async () => {
        const c = await crewRead('crew-seat');
        const h = await crewRead('chat-only');
        assert(c.status === 200 && c.body.data.crew_runtime?.present === true && c.body.data.online === true, `crew-seat: ${c.status} ${JSON.stringify(c.body?.data?.crew_runtime)}`);
        assert(h.status === 200 && h.body.data.crew_runtime?.present === false && h.body.data.crew_runtime.reason === 'no_computer', `chat-only: ${h.status} ${JSON.stringify(h.body?.data?.crew_runtime)}`);
    });

    // ── 2. The agent crewaimeat runs: validate, try, publish, read back ───────
    await test('the agent a crew runtime runs validates, tries and publishes, and the revision reads back', async () => {
        const v = await post('crew-seat', 'validate', { doc: defFor('crew-seat') });
        assert(v.status === 200 && v.body.data.valid === true, `validate: ${v.status} ${JSON.stringify(v.body?.error ?? v.body?.data)}`);
        const t = await post('crew-seat', 'try', { doc: defFor('crew-seat'), prompt: 'hello' });
        assert(t.status === 202 && typeof t.body.data.try_id === 'string', `try: ${t.status} ${JSON.stringify(t.body?.error ?? t.body?.data)}`);
        const pub = await post('crew-seat', 'publish', { doc: defFor('crew-seat') });
        assert(pub.status === 200, `publish: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
        const after = await crewRead('crew-seat');
        assert(after.body.data.published?.revision === 1 && after.body.data.published?.doc?.agent_name === 'crew-seat',
            `read back: ${JSON.stringify(after.body.data.published)}`);
    });

    // ── 3. The agents no crew runtime runs: refused, and nothing written ──────
    for (const name of ['chat-only', 'plain-seat']) {
        await test(`${name}: validate, try and publish answer 409 CREW_RUNTIME_ABSENT, and nothing is published`, async () => {
            const v = await post(name, 'validate', { doc: defFor(name) });
            assert(v.status === 409 && v.body?.error?.code === 'CREW_RUNTIME_ABSENT', `validate: ${v.status} ${JSON.stringify(v.body?.error)}`);
            assert(/crewaimeat/.test(v.body.error.message), `the refusal names what would help: ${v.body.error.message}`);
            const t = await post(name, 'try', { doc: defFor(name), prompt: 'hello' });
            assert(t.status === 409 && t.body?.error?.code === 'CREW_RUNTIME_ABSENT', `try: ${t.status} ${JSON.stringify(t.body?.error)}`);
            const pub = await post(name, 'publish', { doc: defFor(name) });
            assert(pub.status === 409 && pub.body?.error?.code === 'CREW_RUNTIME_ABSENT', `publish: ${pub.status} ${JSON.stringify(pub.body?.error)}`);
            const after = await crewRead(name);
            assert(after.status === 200 && after.body.data.published === null, `nothing published: ${JSON.stringify(after.body?.data?.published)}`);
        });
    }

    await test('the plain connector\'s refusal names its computer', async () => {
        const v = await post('plain-seat', 'validate', { doc: defFor('plain-seat') });
        assert(String(v.body?.error?.message ?? '').includes('Plain laptop'), `message: ${v.body?.error?.message}`);
    });

    await test('a new agent crewaimeat runs but has not started (no definition) is told why, not to update', async () => {
        const v = await post('fresh-crew', 'validate', { doc: defFor('fresh-crew') });
        assert(v.status === 409 && v.body?.error?.code === 'CREW_RUNTIME_MISSING', `validate: ${v.status} ${JSON.stringify(v.body?.error)}`);
        assert(/no crew definition yet/.test(v.body.error.message) && !/update and restart/.test(v.body.error.message), `message: ${v.body.error.message}`);
        const after = await crewRead('fresh-crew');
        assert(after.body.data.published === null && after.body.data.crew_runtime?.present === true, `nothing published, runtime present: ${JSON.stringify(after.body?.data?.crew_runtime)}`);
    });

    // ── 4. The chat path and the CLI handler say the same ─────────────────────
    await test('over the node\'s MCP server the agent reads crew_runtime and is refused CREW_RUNTIME_ABSENT', async () => {
        const call = await mcpSession(chat.token);
        const listed = await call('aimeat_agents_list', {});
        const mine = ((listed.data?.agents ?? listed.data) as any[] ?? []).find((x: any) => x.name === 'chat-only');
        assert(mine?.crew_runtime?.present === false, `aimeat_agents_list: ${listed.text.slice(0, 300)}`);
        const got = await call('aimeat_crew_get', { target_agent_name: 'chat-only' });
        assert(got.data?.crew_runtime?.reason === 'no_computer', `aimeat_crew_get: ${got.text.slice(0, 300)}`);
        const v = await call('aimeat_crew_validate', { target_agent_name: 'chat-only', doc: defFor('chat-only') });
        assert(v.isError && v.text.includes('CREW_RUNTIME_ABSENT'), `aimeat_crew_validate: ${v.text.slice(0, 300)}`);
        const after = await crewRead('chat-only');
        assert(after.body.data.published === null, 'nothing published over MCP');
    });

    await test('the CLI handler, run as itself, is refused the same way', async () => {
        const cli = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_crew_validate');
        assert(!!cli, 'aimeat_crew_validate is in the CLI dispatch table');
        const out = await cli!.handler({ client: new AimeatClient(BASE, chat.token), config: {} as never, agentPath: 'e2e' },
            { target_agent_name: 'chat-only', doc: defFor('chat-only') }) as any;
        assert(out?.error?.code === 'CREW_RUNTIME_ABSENT', `CLI handler: ${JSON.stringify(out).slice(0, 300)}`);
        const cliCrew = await cli!.handler({ client: new AimeatClient(BASE, crew.token), config: {} as never, agentPath: 'e2e' },
            { target_agent_name: 'crew-seat', doc: defFor('crew-seat') }) as any;
        assert(cliCrew?.data?.valid === true, `CLI handler for crew-seat: ${JSON.stringify(cliCrew).slice(0, 300)}`);
    });

    // ── 5. Another owner ──────────────────────────────────────────────────────
    await test('another owner reads none of it', async () => {
        const r = await crewRead('crew-seat', b.auth);
        assert(r.status === 403 || r.status === 404, `another owner's read: ${r.status}`);
        assert(!JSON.stringify(r.body).includes('Crew server'), 'the computer name does not reach another owner');
        const list = await json(`/v1/agents?owner=${b.owner}`, { headers: b.auth });
        assert(!((list.body?.data?.agents ?? []) as any[]).some(x => x.name === 'crew-seat'), 'not in the other owner\'s list');
        const v = await post('crew-seat', 'validate', { doc: defFor('crew-seat') }, b.auth);
        assert(v.status === 403 || v.status === 404, `another owner's validate: ${v.status}`);
    });

    dCrew.close();
    dPlain.close();
    dFresh.close();
}

run()
    .catch(err => { failed++; console.error(`  ❌ suite crashed: ${err?.stack ?? err}`); })
    .finally(() => {
        console.log(`\n${passed} passed, ${failed} failed\n`);
        process.exit(failed > 0 ? 1 : 0);
    });
