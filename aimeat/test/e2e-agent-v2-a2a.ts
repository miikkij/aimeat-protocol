/**
 * @file test/e2e-agent-v2-a2a.ts
 * @description Agent v2 V6a and V6c: one of this node's agents, answering A2A, the same agent as an
 *   OASF record, and a STRANGER hiring it.
 *
 *   THE FOREIGN HALF IS THE PHASE'S OWN CRITERION, and it is written as one story rather than as a
 *   set of unit-ish probes: an agent that holds no account here reads the public card, proves it
 *   holds the key its own card names, is quoted a price, pays it, and reads the answer. The agent's
 *   GAII is public (the card's address names owner and agent); what the stranger must not get is any
 *   account surface. Everything it must NOT reach is asserted with the same credential in the
 *   same session, because a fence proven with a different caller is not the fence.
 *
 *   THE STRANGER'S JWKS IS A REAL HTTP SERVER on loopback, not a stub. The node fetches it through
 *   safeFetch on first sight, and that fetch is the only part of the claim somebody other than the
 *   claimant can check. Faking it would leave the one outward step untested.
 *
 *   THE SUITE SPEAKS JSON-RPC, not our REST. Every call here is a real `POST /v1/a2a/:owner/:agent`
 *   with `{"jsonrpc":"2.0","method":…}`, because the whole point of V6a is that a client which knows
 *   nothing about AIMEAT can talk to these agents. Reading the projection through our own doors
 *   would prove the mapping and not the protocol.
 *
 *   IT IS A PROJECTION AND THAT IS ASSERTED BOTH WAYS. Work created over A2A appears in the V5
 *   roster; work created over REST is readable over A2A; a task cancelled over A2A reads cancelled
 *   over REST. If the two ever became separate stores, half of these would still pass, which is why
 *   the crossings are the tests rather than the round trips.
 *
 *   THE SCOPE GATE IS THE REASON THIS FILE IS NAMED IN A SECURITY EXEMPTION. One HTTP door and a
 *   dozen methods behind it means the scope is checked per method, in the handler, and a claim like
 *   that has to be measured: a deliberately scope-limited agent tries every mutating method and is
 *   refused by each one.
 *
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-v2-a2a
 * @version-history
 *   2026-11-08 -- A seller whose account is deactivated is neither quoted nor paid over A2A, and the same
 *     offering sells and delivers after reactivation (secaudit2026nov08b round 15,
 *     a2a-foreign-handler/deactivated-provider-offering-quoted-and-charged).
 *   2026-10-15 — The card's for-hire skill carries the offering's input schema; the assertion that the
 *     card never names the GAII is replaced by one that the card's address names owner and agent,
 *     because the identifier is public (feature-list audit #83).
 *   v1.3.0 — 2026-09-24 — A re-spelled copy of a spent assertion is refused as the same assertion
 *     (audit A4-3).
 *   v1.2.0 — 2026-09-16 — The payout address is set through its route and compared without case.
 *   v1.1.0 — 2026-09-01 — The foreign caller: a stranger hires a published offering, pays for it,
 *     and reaches nothing else (V6a, the phase criterion).
 *   v1.0.0 — 2026-09-01 — Initial, with the feature.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { CompactSign, importJWK, calculateJwkThumbprint } from 'jose';
import * as ed from '@noble/ed25519';
import { ownerSignIn } from './helpers/owner-login.js';
import { openSession, callTool } from './helpers/mcp-session.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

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

async function sign(privB64: string, message: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'))).toString('base64');
}

async function setupOwner(label: string) {
    const owner = `v6${label}${Date.now().toString(36)}`;
    let r = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: 'T', password: 'AgentV6Pass12345' }) });
    for (let i = 0; r.status === 429 && i < 8; i++) {
        await new Promise(res => setTimeout(res, 1500));
        r = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: owner, display_name: 'T', password: 'AgentV6Pass12345' }) });
    }
    assert(r.status === 201, `ghii ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const tok = await ownerSignIn(BASE, owner, 'AgentV6Pass12345');
    return { owner, ownerToken: tok.body.data.token as string, ghii: `${owner}@${NODE_ID}` };
}

async function addAgent(owner: string, ownerToken: string, name: string, scopes: string[] = ['*'], extra: Record<string, unknown> = {}) {
    const ag = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name, owner, capabilities: [], mode: 'interactive', scopes, ...extra }),
    });
    assert(ag.status === 201, `agent ${ag.status}: ${JSON.stringify(ag.body?.error)}`);
    const gaii = ag.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(ag.body.data.private_key, gaii + ts) }),
    });
    return { name, gaii, token: tok.body.data.token as string };
}

// ── A stranger: an agent on another node, with its own key, card and JWKS ──────────────────
//
// Everything below is what a FOREIGN implementation has to produce, so it doubles as the shape of
// the instruction we would give one. Nothing here reaches into the node's own key material.

/** A foreign agent's keypair, its published JWKS, and the card + assertions it signs with it. */
interface Stranger {
    gaii: string;
    kid: string;
    x: string;
    cardJws: string;
    jwksUrl: string;
    /** A fresh single-use assertion. `lifetimeSeconds` shortens it, for the expiry-beats-reuse test. */
    assertion(lifetimeSeconds?: number): Promise<string>;
}

/** The A2A refusals this node names that the protocol does not. Mirrors src/services/a2a/foreign-handler.ts. */
const FOREIGN_CODE = {
    NOTHING_FOR_SALE: -32040,
    OFFERING_NOT_NAMED: -32041,
    PAYMENT_UNAVAILABLE: -32042,
    NOT_FOR_STRANGERS: -32043,
    DAILY_LIMIT: -32044,
};

const jwksServers: Server[] = [];

/** Serve one JWKS on loopback, the way a real node publishes a key. Torn down at the end. */
async function serveJwks(keys: Record<string, unknown>[], padBytes = 0): Promise<string> {
    const server = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(padBytes > 0 ? { keys, padding: 'p'.repeat(padBytes) } : { keys }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    jwksServers.push(server);
    const port = (server.address() as { port: number }).port;
    return `http://127.0.0.1:${port}/jwks.json`;
}

async function ed25519Pair() {
    const priv = ed.utils.randomSecretKey();
    const pub = await ed.getPublicKeyAsync(priv);
    const x = Buffer.from(pub).toString('base64url');
    const d = Buffer.from(priv).toString('base64url');
    const kid = await calculateJwkThumbprint({ kty: 'OKP', crv: 'Ed25519', x }, 'sha256');
    return { x, d, kid, jwk: { kty: 'OKP' as const, crv: 'Ed25519' as const, x, d } };
}

/**
 * A whole foreign agent: keys, a self-signed card, a JWKS that actually serves the key, and a
 * fresh assertion on demand. `publishKey: false` builds the same thing with a JWKS that does not
 * carry the key, which is the refusal the first-sight fetch exists to produce.
 */
async function makeStranger(name: string, opts: { publishKey?: boolean; gaii?: string; jwksHost?: string; padJwks?: number } = {}): Promise<Stranger> {
    const pair = await ed25519Pair();
    const gaii = opts.gaii ?? `${name}#remote@remote-node-999`;
    const served = await serveJwks(opts.publishKey === false
        ? []
        : [{ kty: 'OKP', crv: 'Ed25519', x: pair.x, kid: pair.kid, use: 'sig', alg: 'EdDSA' }], opts.padJwks ?? 0);
    // The same loopback server under another host name, for a JWKS published somewhere else.
    const jwksUrl = opts.jwksHost ? served.replace('127.0.0.1', opts.jwksHost) : served;
    const card = {
        spec: 'aimeat.agent-card/v1',
        gaii, name, owner: 'remote', node: 'remote-node-999',
        displayName: `${name} of remote`,
        description: 'An agent on somebody else\'s node.',
        runtime: { platform: 'test-harness' }, runMode: 'resident',
        skills: ['summarize'], modalities: ['text'], requestedScopes: [],
        publicKey: { kty: 'OKP', crv: 'Ed25519', x: pair.x, kid: pair.kid },
        jwksUri: jwksUrl, cardUri: `http://127.0.0.1:1/agents/${name}/card`,
        issuedAt: new Date().toISOString(),
    };
    const key = await importJWK(pair.jwk, 'EdDSA');

    return {
        gaii, kid: pair.kid, x: pair.x, jwksUrl,
        cardJws: await new CompactSign(new TextEncoder().encode(JSON.stringify(card)))
            .setProtectedHeader({ alg: 'EdDSA', kid: pair.kid }).sign(key),
        async assertion(lifetimeSeconds = 120) {
            const now = Math.floor(Date.now() / 1000);
            return new CompactSign(new TextEncoder().encode(JSON.stringify({
                sub: gaii, aud: NODE_ID, iat: now, exp: now + lifetimeSeconds,
                jti: randomBytes(8).toString('hex'),
            }))).setProtectedHeader({ alg: 'EdDSA', kid: pair.kid }).sign(key);
        },
    };
}

/**
 * The same assertion, spelled differently. The last base64url character of an Ed25519 signature has
 * four bits nobody reads, so changing only those gives a string that still verifies.
 */
function respell(jws: string): string {
    const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = B64U.indexOf(jws[jws.length - 1]);
    return jws.slice(0, -1) + B64U[(last & 0x30) | ((last + 1) & 0x0f)];
}

/**
 * The SAME agent, coherently re-keyed: new key, new card, new JWKS, new assertions, same GAII.
 *
 * This is the shape the pin exists to catch, and the shape a lazier fake would miss: a card signed
 * by a key it does not carry is refused two checks earlier, so it never reaches the comparison.
 */
function rekeyed(who: Stranger): Promise<Stranger> {
    return makeStranger(who.gaii.split('#')[0], { gaii: who.gaii });
}

/** One JSON-RPC call made the way a stranger makes it: a signed card and a fresh assertion. */
async function foreignRpc(
    owner: string, agentName: string, who: Stranger, method: string, params: unknown,
    opts: { payment?: string; card?: string; assertion?: string } = {},
) {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json', 'A2A-Version': '1.0',
        'X-A2A-Agent-Card': opts.card ?? who.cardJws,
        'X-A2A-Assertion': opts.assertion ?? await who.assertion(),
    };
    if (opts.payment) headers['X-PAYMENT'] = opts.payment;
    const res = await fetch(`${BASE}/v1/a2a/${encodeURIComponent(owner)}/${encodeURIComponent(agentName)}`, {
        method: 'POST', headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { _raw: text }; }
    return { status: res.status, body, result: body?.result, error: body?.error };
}

/** The buyer's signed authorization, the same shape e2e-x402 builds. */
function buildXPayment(requirements: any, from: string) {
    return Buffer.from(JSON.stringify({
        x402Version: 1, scheme: 'exact', network: requirements.network,
        payload: {
            signature: `0x${'ab'.repeat(65)}`,
            authorization: {
                from, to: requirements.payTo, value: requirements.maxAmountRequired,
                validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 3600),
                nonce: `0x${randomBytes(32).toString('hex')}`,
            },
        },
    })).toString('base64');
}

let rpcId = 0;

/**
 * One JSON-RPC call at an agent's A2A door, exactly as an A2A 1.0 client would make it: the version
 * header, and the 1.0 method names (`SendMessage`, `GetTask`). A request with no header is read as
 * 0.3 by the SDK, which is the compat path and is exercised separately below.
 */
async function rpc(owner: string, agentName: string, token: string, method: string, params: unknown, version = '1.0') {
    const res = await fetch(`${BASE}/v1/a2a/${encodeURIComponent(owner)}/${encodeURIComponent(agentName)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'A2A-Version': version, Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { _raw: text }; }
    return { status: res.status, body, result: body?.result, error: body?.error };
}

async function run(): Promise<void> {
    console.log('\n🧪 Agent v2 V6a — this node\'s agents, answering A2A\n');

    const a = await setupOwner('a');
    const b = await setupOwner('b');
    const authA = { Authorization: `Bearer ${a.ownerToken}` };

    const worker = await addAgent(a.owner, a.ownerToken, 'a2a-worker', ['*'], {
        display_name: 'A2A Worker', description: 'Handles work sent over A2A.',
    });
    const caller = await addAgent(a.owner, a.ownerToken, 'a2a-caller');
    // Deliberately narrow: enough to authenticate and read, nothing that writes.
    const reader = await addAgent(a.owner, a.ownerToken, 'a2a-reader', ['memory:read']);
    const outsider = await addAgent(b.owner, b.ownerToken, 'a2a-outsider');

    let taskId = '';
    let contextId = '';

    // ── 1. Discovery ──────────────────────────────────────────────────────────

    await test('the agent card is public, and says what this door does and does not do', async () => {
        const r = await json(`/v1/a2a/${a.owner}/${worker.name}/agent-card.json`);
        assert(r.status === 200, `expected 200 with no credential, got ${r.status}`);
        const card = r.body;
        assert(card.name === 'A2A Worker', `the card is the agent, got ${card.name}`);
        assert(card.description.includes('A2A'), 'with the description the owner gave it');
        // Two interfaces at one address: A2A 1.0, and the 0.3 nearly every client speaks today.
        // The SDK's compat layer decides which shape a request is by its version header.
        assert(Array.isArray(card.supportedInterfaces) && card.supportedInterfaces.length === 2,
            `1.0 and 0.3 at the same address, got ${card.supportedInterfaces?.length}`);
        const versions = (card.supportedInterfaces as any[]).map(i => i.protocolVersion).sort();
        assert(versions.join(',') === '0.3,1.0', `expected both versions, got ${versions.join(',')}`);
        assert(String(card.supportedInterfaces[0].url).endsWith(`/v1/a2a/${a.owner}/${worker.name}`),
            `pointing at the JSON-RPC door, got ${card.supportedInterfaces[0].url}`);
        // The card and the refusal have to agree: streaming is declared off and the method throws.
        assert(card.capabilities.streaming === true, 'streaming is declared on');
        assert(card.capabilities.pushNotifications === true, 'and push notifications on');
        assert(!!card.securitySchemes?.bearer, 'and it says a bearer is needed before a client tries');
        assert(Array.isArray(card.skills) && card.skills.length >= 1, 'a card with no skills is invisible to a client');
    });

    await test('there is no card for an agent nobody created', async () => {
        const r = await json(`/v1/a2a/${a.owner}/nobody/agent-card.json`);
        assert(r.status === 404, `expected 404, got ${r.status}`);
    });

    // ── 2. The work road ──────────────────────────────────────────────────────

    await test('message/send with no task creates one, and it comes back as an A2A Task', async () => {
        const r = await rpc(a.owner, worker.name, caller.token, 'SendMessage', {
            message: {
                messageId: 'client-msg-1',
                role: 'ROLE_USER',
                parts: [{ text: 'Summarise the attached note.' }],
            },
        });
        assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body)}`);
        assert(!r.error, `expected no error, got ${JSON.stringify(r.error)}`);
        // A2A 1.0 wraps the answer: `{task}` when the server made work of it, `{message}` when it
        // answered in words. This node always makes work of it, and the wrapper is how a client
        // tells which it got.
        const task = r.result?.task;
        assert(typeof task?.id === 'string', `a Task with an id, got ${JSON.stringify(r.result).slice(0, 200)}`);
        taskId = task.id;
        contextId = task.contextId;
        // Nobody has picked it up, which is the state A2A has and MCP does not.
        assert(task.status.state === 'TASK_STATE_SUBMITTED', `expected submitted, got ${task.status.state}`);
        assert(Array.isArray(task.history) && task.history.length === 1,
            `the message itself is filed against the task, got ${task.history?.length}`);
    });

    await test('the same work is in the V5 roster: one store, two doors', async () => {
        const r = await json(`/v1/agents/v2/tasks/${taskId}`, { headers: authA });
        assert(r.status === 200, `expected 200, got ${r.status}`);
        const t = r.body.data.task;
        assert(t.assignedTo === worker.gaii, 'assigned to the agent that was addressed');
        assert(t.createdBy === caller.gaii, 'by the principal that called');
        assert(t.status === 'working' && t.a2a_state === 'submitted',
            `and the two vocabularies agree, got ${t.status}/${t.a2a_state}`);
        assert(t.input[0].text === 'Summarise the attached note.', 'with the parts that were sent');
    });

    await test('tasks/get reads it back, and reflects what the worker did over REST', async () => {
        const moved = await json(`/v1/agents/v2/tasks/${taskId}/status`, {
            method: 'POST', headers: { Authorization: `Bearer ${worker.token}` },
            body: JSON.stringify({ status: 'working', statusMessage: 'On it.' }),
        });
        assert(moved.status === 200, `rest status ${moved.status}: ${JSON.stringify(moved.body?.error)}`);

        const r = await rpc(a.owner, worker.name, caller.token, 'GetTask', { id: taskId });
        assert(!r.error, `expected no error, got ${JSON.stringify(r.error)}`);
        assert(r.result.status.state === 'TASK_STATE_WORKING',
            `a started task is working, got ${r.result.status.state}`);
        assert(r.result.status.message?.parts?.[0]?.text === 'On it.',
            'and the status message travels as a message part');
    });

    // ─── Streaming: the task now, the task on every move, and then the stream ENDS ───
    //
    // Both methods refused until 2026-09-04, and the card said so. What the node lacked was an
    // event when a task moved for a caller who is not somebody's connector: the delivery bus only
    // fires for a principal holding a live tunnel, which an A2A client is not.
    //
    // The assertions are the three properties a stream has to have. It speaks at once, so a client
    // that attaches to work already finished is not left waiting. It speaks again when the work
    // moves. And it ENDS when the task settles — an open connection that never closes is the defect
    // this whole method risks, and it is the one a passing "it streamed something" test would miss.
    await test('message/stream yields the task, then every move, then closes on its own', async () => {
        const res = await fetch(`${BASE}/v1/a2a/${encodeURIComponent(a.owner)}/${worker.name}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'text/event-stream',
                Authorization: `Bearer ${caller.token}`, 'A2A-Version': '1.0',
            },
            body: JSON.stringify({
                jsonrpc: '2.0', id: 'stream-1', method: 'SendStreamingMessage',
                params: { message: { messageId: 'stream-msg-1', role: 'ROLE_USER', parts: [{ text: 'Stream this.' }] } },
            }),
        });
        assert(res.status === 200, `stream open ${res.status}`);
        assert((res.headers.get('content-type') ?? '').includes('event-stream'),
            `it is an SSE stream, got ${res.headers.get('content-type')}`);

        const frames: any[] = [];
        let taskId = '';
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = '';
        // The stream closes ITSELF when the task settles. If it does not, this read hangs and the
        // suite's own timeout is what fails — which is the correct failure for "it never ends".
        const pump = (async () => {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                buf += dec.decode(value, { stream: true });
                for (const line of buf.split('\n')) {
                    if (!line.startsWith('data:')) continue;
                    try {
                        const frame = JSON.parse(line.slice(5).trim());
                        const t = frame.result?.payload?.task ?? frame.result?.task;
                        if (t?.id) { taskId ||= t.id; frames.push(t); }
                    } catch { /* a partial line; the next chunk completes it */ }
                }
                buf = buf.slice(buf.lastIndexOf('\n') + 1);
            }
        })();

        // Wait for the first frame, which is what proves it speaks before anything moves.
        for (let i = 0; i < 40 && frames.length === 0; i++) await new Promise(r => setTimeout(r, 100));
        assert(frames.length >= 1, 'the stream speaks at once, with the task as it stands');
        assert(!!taskId, 'and the first frame carries the task id');

        // Move it, twice, and the second move is terminal so the stream must close.
        await json(`/v1/agents/v2/tasks/${taskId}/status`, {
            method: 'POST', headers: { Authorization: `Bearer ${worker.token}` },
            body: JSON.stringify({ status: 'working', statusMessage: 'On it.' }),
        });
        await json(`/v1/agents/v2/tasks/${taskId}/status`, {
            method: 'POST', headers: { Authorization: `Bearer ${worker.token}` },
            body: JSON.stringify({ status: 'completed', statusMessage: 'Done.', result: [{ kind: 'text', text: 'Streamed.' }] }),
        });

        await Promise.race([pump, new Promise((_, rej) => setTimeout(() => rej(new Error('the stream did not close after the task settled')), 20_000))]);

        const states = frames.map(f => f.status?.state);
        assert(states.includes('TASK_STATE_COMPLETED'),
            `the terminal state was streamed, got ${JSON.stringify(states)}`);
        assert(frames.length >= 2, `it spoke more than once, got ${frames.length} frames`);
    });

    await test('SubscribeToTask on somebody else\'s task is refused, not a silent stream', async () => {
        // An unchecked loop would open a stream and simply never speak, which reads to a client as
        // "the work has not started" rather than "you may not see this".
        const other = await setupOwner('sx');
        const r = await rpc(a.owner, worker.name, other.ownerToken, 'SubscribeToTask', { id: 'does-not-matter' });
        assert(!!r.error, `expected a refusal, got ${JSON.stringify(r.result)?.slice(0, 120)}`);
    });

    // ─── The extended card says whether the work will go through, and never says more ───
    //
    // The public card already carries what the agent declares and everything published for hire, so
    // a stranger is held nothing back and the extended card was returning that same card — honest,
    // and pointless. What the public card cannot answer is whether a call will actually be allowed,
    // because that depends on the scopes the owner granted. Those are facts about the ACCOUNT.
    //
    // The second half of this test is the one that matters: a webhook secret, a webhook URL and the
    // owner's money are on the same record, and the extension names its fields one by one rather
    // than spreading precisely so that adding a field cannot publish them by accident.
    await test('the extended card carries the scopes and the operational facts', async () => {
        const r = await rpc(a.owner, worker.name, caller.token, 'GetExtendedAgentCard', {});
        assert(!r.error, `GetExtendedAgentCard: ${JSON.stringify(r.error)}`);
        const card = r.result;
        assert(card.capabilities?.extendedAgentCard === true,
            'the extended card says an extended card exists');
        const ext = (card.capabilities.extensions ?? []).find((e: any) => e.uri?.includes('agent-operations'));
        assert(!!ext, `the AIMEAT operations extension is present, got ${JSON.stringify((card.capabilities.extensions ?? []).map((e: any) => e.uri))}`);
        assert(Array.isArray(ext.params?.granted_scopes),
            `the granted scopes are the operative fact, got ${JSON.stringify(ext.params)}`);
        assert('last_seen' in ext.params, 'and when the agent was last seen');
    });

    await test('…and the extended card never carries a credential, an address or the money', async () => {
        const r = await rpc(a.owner, worker.name, caller.token, 'GetExtendedAgentCard', {});
        const said = JSON.stringify(r.result);
        for (const forbidden of ['webhookSecret', 'webhook_secret', 'webhookUrl', 'webhook_url',
            'dailySpendLimit', 'daily_spend_limit', 'morselBalance', 'morsel_balance']) {
            assert(!said.includes(forbidden), `the extended card must not carry ${forbidden}`);
        }
    });

    await test('the PUBLIC card offers the extended one without carrying its contents', async () => {
        // A stranger reads this card. It may learn that a fuller one exists behind authentication —
        // that is what the flag is for — and must learn nothing that is behind it.
        const pub = await json(`/v1/a2a/${encodeURIComponent(a.owner)}/${worker.name}/agent-card.json`);
        assert(pub.status === 200, `public card ${pub.status}`);
        const said = JSON.stringify(pub.body);
        assert(!said.includes('agent-operations'),
            'the operations extension is not on the public card');
        assert(!said.includes('granted_scopes'),
            'and neither are the scopes it carries');
    });

    // ─── A refusal is not a fault, and ListTasks has to be able to tell them apart ───
    //
    // Five statuses here become eight states in A2A, and the three extra ones are carried by the
    // task's error code. `failed` + REJECTED is A2A's "the agent looked at this and declined";
    // `failed` + anything else is "it tried and broke". Both are stored as `failed`.
    //
    // The list filter knew only the status. Asking for REJECTED narrowed the query to `failed` and
    // stopped there, so a client asking what had been REFUSED was handed everything that had
    // BROKEN. The relation lives in services/a2a/task-state.ts now, and the filter is the forward
    // mapping read as a question, so the two cannot drift apart again. → pitfalls §43
    await test('ListTasks(REJECTED) returns what was refused and not what broke', async () => {
        const made: Record<string, string> = {};
        for (const [label, code] of [['refused', 'REJECTED'], ['broke', 'TIMEOUT']] as const) {
            const created = await rpc(a.owner, worker.name, caller.token, 'SendMessage', {
                message: { messageId: `filter-${label}`, role: 'ROLE_USER', parts: [{ text: `task that ${label}` }] },
            });
            made[label] = created.result.task.id;
            const settled = await json(`/v1/agents/v2/tasks/${made[label]}/status`, {
                method: 'POST', headers: { Authorization: `Bearer ${worker.token}` },
                body: JSON.stringify({ status: 'failed', statusMessage: label, error: { code, message: label } }),
            });
            assert(settled.status === 200, `settle ${label}: ${settled.status} ${JSON.stringify(settled.body?.error)}`);
        }

        // Each one reads back as its own state, which is the half that already worked.
        const refused = await rpc(a.owner, worker.name, caller.token, 'GetTask', { id: made.refused });
        assert(refused.result.status.state === 'TASK_STATE_REJECTED',
            `a REJECTED error code is A2A's rejected, got ${refused.result.status.state}`);
        const broke = await rpc(a.owner, worker.name, caller.token, 'GetTask', { id: made.broke });
        assert(broke.result.status.state === 'TASK_STATE_FAILED',
            `any other error code is a plain failure, got ${broke.result.status.state}`);

        // The half that did not. Before the fix this returned both, because both are `failed`.
        const listed = await rpc(a.owner, worker.name, caller.token, 'ListTasks', { status: 'TASK_STATE_REJECTED' });
        assert(!listed.error, `ListTasks: ${JSON.stringify(listed.error)}`);
        const ids = (listed.result.tasks as any[]).map(t => t.id);
        assert(ids.includes(made.refused), `the refused task is in the list, got ${JSON.stringify(ids)}`);
        assert(!ids.includes(made.broke), `the one that broke is NOT, got ${JSON.stringify(ids)}`);
        for (const t of listed.result.tasks as any[]) {
            assert(t.status.state === 'TASK_STATE_REJECTED',
                `everything in the list is what was asked for, saw ${t.status.state}`);
        }
    });

    await test('a second message on the same task is another turn, not another task', async () => {
        const r = await rpc(a.owner, worker.name, caller.token, 'SendMessage', {
            message: { messageId: 'client-msg-2', role: 'ROLE_USER', taskId, parts: [{ text: 'The short version, please.' }] },
        });
        assert(!r.error, `expected no error, got ${JSON.stringify(r.error)}`);
        assert(r.result.task.id === taskId, 'the same task comes back');
        assert(r.result.task.history.length === 2, `with both turns, got ${r.result.task.history.length}`);

        const turns = await json(`/v1/agents/v2/messages?task_id=${encodeURIComponent(taskId)}`, { headers: authA });
        assert((turns.body.data.messages as any[]).length === 2, 'and the V4 store has both');
    });

    await test('a completed task carries its result as an ARTIFACT, not as a status sentence', async () => {
        const done = await json(`/v1/agents/v2/tasks/${taskId}/status`, {
            method: 'POST', headers: { Authorization: `Bearer ${worker.token}` },
            body: JSON.stringify({ status: 'completed', statusMessage: 'Done.', result: [{ kind: 'text', text: 'The summary.' }] }),
        });
        assert(done.status === 200, `rest complete ${done.status}: ${JSON.stringify(done.body?.error)}`);

        const r = await rpc(a.owner, worker.name, caller.token, 'GetTask', { id: taskId });
        assert(r.result.status.state === 'TASK_STATE_COMPLETED', `expected completed, got ${r.result.status.state}`);
        assert(Array.isArray(r.result.artifacts) && r.result.artifacts.length === 1,
            `the output belongs in artifacts, got ${JSON.stringify(r.result.artifacts)}`);
        assert(r.result.artifacts[0].parts[0].text === 'The summary.', 'and it is what the worker returned');
    });

    await test('tasks/cancel over A2A settles the same task over REST', async () => {
        const created = await rpc(a.owner, worker.name, caller.token, 'SendMessage', {
            message: { messageId: 'client-msg-3', role: 'ROLE_USER', parts: [{ text: 'Never mind.' }] },
        });
        const id = created.result.task.id;
        const r = await rpc(a.owner, worker.name, caller.token, 'CancelTask', { id });
        assert(!r.error, `expected no error, got ${JSON.stringify(r.error)}`);
        assert(r.result.status.state === 'TASK_STATE_CANCELED',
            `A2A spells it with one L, got ${r.result.status.state}`);

        const rest = await json(`/v1/agents/v2/tasks/${id}`, { headers: authA });
        assert(rest.body.data.task.status === 'cancelled', 'and MCP spells it with two, in the same row');
    });

    await test('cancelling an already settled task is refused, not silently accepted', async () => {
        const r = await rpc(a.owner, worker.name, caller.token, 'CancelTask', { id: taskId });
        assert(!!r.error, 'expected an error');
        assert(r.error.code === -32002, `expected the not-cancelable code, got ${r.error.code}`);
    });

    await test('a task nobody created answers the task-not-found code', async () => {
        const r = await rpc(a.owner, worker.name, caller.token, 'GetTask', { id: 'a4d2b0e6-0000-4000-8000-000000000000' });
        assert(!!r.error, 'expected an error');
        assert(r.error.code === -32001, `expected task-not-found, got ${r.error.code}`);
    });

    // ── 3. What the card promises, refused where it says so ───────────────────

    await test('what the card declares about streaming is what the door does', async () => {
        // THIS TEST USED TO ASSERT THE OPPOSITE, and it was passing for the wrong reason by the end.
        // It called `message/stream` — A2A v0.3's method name — and asserted a refusal. Once the v1
        // door was the one answering, that refusal came from an unrecognised METHOD NAME rather than
        // from streaming being off, so it would have kept passing whatever streaming did. Its
        // setup no longer matched production. → CLAUDE.md, "when a test goes green after your
        // change, say which of three it was"; this is the third.
        //
        // What it was protecting is worth keeping, so that is what it asserts now: the card's
        // declaration and the door's behaviour agree. A card promising a stream from a door that
        // never sends one leaves a client holding a connection forever, and the reverse hides a
        // capability nobody will ask for.
        const cardRes = await json(`/v1/a2a/${encodeURIComponent(a.owner)}/${worker.name}/agent-card.json`);
        const declared = cardRes.body.capabilities?.streaming === true;
        const res = await fetch(`${BASE}/v1/a2a/${encodeURIComponent(a.owner)}/${worker.name}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'text/event-stream',
                Authorization: `Bearer ${caller.token}`, 'A2A-Version': '1.0',
            },
            body: JSON.stringify({
                jsonrpc: '2.0', id: 'declare-1', method: 'SendStreamingMessage',
                params: { message: { messageId: 'client-msg-4', role: 'ROLE_USER', parts: [{ text: 'stream me' }] } },
            }),
        });
        const streams = res.status === 200 && (res.headers.get('content-type') ?? '').includes('event-stream');
        await res.body?.cancel();
        assert(declared === streams,
            `the card says streaming=${declared} and the door ${streams ? 'streams' : 'refuses'}`);
    });

    await test('a part with inline bytes is refused, because a part here carries a pointer', async () => {
        const r = await rpc(a.owner, worker.name, caller.token, 'SendMessage', {
            message: {
                messageId: 'client-msg-5', role: 'ROLE_USER',
                parts: [{ raw: Buffer.from('hello').toString('base64'), mediaType: 'text/plain' }],
            },
        });
        assert(!!r.error, `expected a refusal, got ${JSON.stringify(r.body).slice(0, 300)}`);
        assert(r.error.code === -32602, `expected a malformed-request code, got ${r.error.code}`);
        assert(String(r.error.message).includes('inline bytes'), 'and it should say why');
    });

    await test('a 0.3 client reaches the same agent, because that is what clients speak today', async () => {
        // The card declares both interfaces at one address and the SDK's compat layer decides which
        // shape a request is by its version header. Declaring 1.0 alone would have been correct and
        // unreachable, so the older road is exercised rather than assumed.
        const r = await rpc(a.owner, worker.name, caller.token, 'message/send', {
            message: {
                messageId: 'legacy-msg-1',
                role: 'user',
                kind: 'message',
                parts: [{ kind: 'text', text: 'Sent the old way.' }],
            },
        }, '0.3');
        assert(!r.error, `the 0.3 road should answer, got ${JSON.stringify(r.error)}`);
        const id = r.result?.id ?? r.result?.task?.id;
        assert(typeof id === 'string', `with a task, got ${JSON.stringify(r.result).slice(0, 250)}`);

        // And it is the same store: the 1.0 road reads back what the 0.3 road made.
        const back = await rpc(a.owner, worker.name, caller.token, 'GetTask', { id });
        assert(!back.error, `and 1.0 reads it, got ${JSON.stringify(back.error)}`);
        assert(back.result.id === id, 'one task, two protocol versions');
    });

    // ── 4. The push config, which A2A binds to a task ─────────────────────────

    await test('a push config registered over A2A is bound to the task, and hides its credentials', async () => {
        const created = await rpc(a.owner, worker.name, caller.token, 'SendMessage', {
            message: { messageId: 'client-msg-6', role: 'ROLE_USER', parts: [{ text: 'Tell me when this moves.' }] },
        });
        const id = created.result.task.id;

        const set = await rpc(a.owner, worker.name, caller.token, 'CreateTaskPushNotificationConfig', {
            taskId: id,
            url: 'https://client.example.test/hook',
            token: 'echo-me',
            authentication: { scheme: 'Bearer', credentials: 'the-a2a-secret' },
        });
        assert(!set.error, `expected no error, got ${JSON.stringify(set.error)}`);
        assert(set.result.taskId === id, `bound to the task, got ${set.result.taskId}`);
        assert(set.result.token === 'echo-me', 'the token comes back');
        assert(!JSON.stringify(set.body).includes('the-a2a-secret'), 'the credentials do not');

        const listed = await rpc(a.owner, worker.name, caller.token, 'ListTaskPushNotificationConfigs', { taskId: id });
        assert(!listed.error, `expected no error, got ${JSON.stringify(listed.error)}`);
        assert((listed.result.configs as any[]).some(c => c.id === set.result.id), 'and it lists under that task');
        assert(!JSON.stringify(listed.body).includes('the-a2a-secret'), 'nor in the listing');

        // And V4's own door agrees it exists, because there is one store.
        const rest = await json('/v1/agents/v2/push-config', { headers: { Authorization: `Bearer ${caller.token}` } });
        assert((rest.body.data.push_configs as any[]).some(c => c.id === set.result.id),
            'the same target is on the V4 listing');

        const gone = await rpc(a.owner, worker.name, caller.token, 'DeleteTaskPushNotificationConfig', { taskId: id, id: set.result.id });
        assert(!gone.error, `delete should work, got ${JSON.stringify(gone.error)}`);
    });

    // ── 5. The fences ─────────────────────────────────────────────────────────

    await test('no credential, no door — but the card is still public', async () => {
        const res = await fetch(`${BASE}/v1/a2a/${a.owner}/${worker.name}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'GetTask', params: { id: taskId } }),
        });
        assert(res.status === 401, `expected 401, got ${res.status}`);
        const card = await json(`/v1/a2a/${a.owner}/${worker.name}/agent-card.json`);
        assert(card.status === 200, 'and the card is still readable without one');
    });

    await test('a principal of another account is refused at the door', async () => {
        const r = await rpc(a.owner, worker.name, outsider.token, 'GetTask', { id: taskId });
        assert(r.status === 403, `expected 403, got ${r.status}`);
    });

    await test('every mutating method refuses an agent whose scopes do not carry it', async () => {
        // The reason this file is named in the route-scope exemption: one HTTP door, a dozen
        // methods, so the gate is per method and the claim has to be measured rather than asserted.
        const send = await rpc(a.owner, worker.name, reader.token, 'SendMessage', {
            message: { messageId: 'nope-1', role: 'ROLE_USER', parts: [{ text: 'let me in' }] },
        });
        assert(!!send.error, 'message/send should be refused');
        assert(String(send.error.message).includes('messages:send'), `and name the word, got ${send.error.message}`);

        const cancel = await rpc(a.owner, worker.name, reader.token, 'CancelTask', { id: taskId });
        assert(!!cancel.error && String(cancel.error.message).includes('task:write'),
            `tasks/cancel should be refused for task:write, got ${JSON.stringify(cancel.error)}`);

        const push = await rpc(a.owner, worker.name, reader.token, 'CreateTaskPushNotificationConfig', {
            taskId, url: 'https://client.example.test/hook',
        });
        assert(!!push.error && String(push.error.message).includes('agent:write'),
            `the push write should be refused for agent:write, got ${JSON.stringify(push.error)}`);

        const del = await rpc(a.owner, worker.name, reader.token, 'DeleteTaskPushNotificationConfig', { taskId, id: 'x' });
        assert(!!del.error && String(del.error.message).includes('agent:write'),
            `the push delete should be refused too, got ${JSON.stringify(del.error)}`);
    });

    await test('and the reads that its REST twins leave ungated still work for that agent', async () => {
        const r = await rpc(a.owner, worker.name, reader.token, 'GetTask', { id: taskId });
        assert(!r.error, `a task read should not need a scope, got ${JSON.stringify(r.error)}`);
        assert(r.result.id === taskId, 'and it is the task');
    });

    // ── 6. The OASF record: the same agent, for a directory rather than a caller (V6c) ──

    await test('the OASF record is public and is generated from the agent, not written by hand', async () => {
        const r = await json(`/v1/oasf/${a.owner}/${worker.name}`);
        assert(r.status === 200, `expected 200 with no credential, got ${r.status}`);
        const rec = r.body;
        assert(rec.name === `${a.owner}/${worker.name}`, `OASF names an agent publisher/name, got ${rec.name}`);
        assert(typeof rec.schema_version === 'string' && rec.schema_version.length > 0, 'and says which schema it is written against');
        assert(rec.description === 'Handles work sent over A2A.', 'the description is the one the owner gave the agent');
        assert(rec.authors[0] === a.owner, 'the author is whose agent it is');
        assert(typeof rec.created_at === 'string', 'with the date the agent was created');
        assert(Array.isArray(rec.skills) && rec.skills.length >= 1, 'a record with no skills is invisible to a directory');
        // No invented taxonomy id: emitting one would file the agent under something it is not.
        assert(rec.skills.every((s: any) => s.id === undefined), 'and no invented taxonomy id');
    });

    await test('the record carries the addresses a machine can act on, and the AIMEAT half in an extension', async () => {
        const rec = (await json(`/v1/oasf/${a.owner}/${worker.name}`)).body;
        const byType = Object.fromEntries((rec.locators as any[]).map(l => [l.type, l.url]));
        assert(String(byType['a2a-jsonrpc']).endsWith(`/v1/a2a/${a.owner}/${worker.name}`),
            `the A2A door is locatable, got ${byType['a2a-jsonrpc']}`);
        assert(String(byType['a2a-agent-card']).endsWith('/agent-card.json'), 'and the A2A card');
        assert(String(byType['aimeat-agent-card']).includes('/v1/agents/'), 'and the signed AIMEAT card');

        // The AIMEAT-specific half travels in an extension a consumer can step over, rather than
        // being smuggled into a field OASF defined for something else.
        const ext = (rec.extensions as any[]).find(e => e.name === 'aimeat.agent');
        assert(!!ext, 'there is an aimeat.agent extension');
        assert(ext.data.gaii === worker.gaii, `carrying the GAII, got ${ext.data.gaii}`);
        assert(ext.data.node === NODE_ID, 'and the node');
        assert(ext.data.owner === a.owner, 'and the owner');
        assert('run_mode' in ext.data, 'and the run mode, even when nobody has said');

        // The locator actually resolves: a directory that followed it would reach the card.
        const card = await json(`/v1/a2a/${a.owner}/${worker.name}/agent-card.json`);
        assert(card.status === 200, 'and following the A2A card locator works');
    });

    await test('there is no OASF record for an agent nobody created', async () => {
        const r = await json(`/v1/oasf/${a.owner}/nobody`);
        assert(r.status === 404, `expected 404, got ${r.status}`);
    });

    // ── 7. A STRANGER HIRES THE AGENT: the phase's own criterion ──────────────
    //
    // A foreign agent finds the card, hires the agent and gets the result. The agent's GAII is public
    // (derivable from the card's address); no answer on this road needs to carry it.
    // The consent is the OFFERING: its owner published it, so it is for sale, and nothing else is.

    const SELLER_ADDR = `0x${'b'.repeat(40)}`;
    const BUYER_WALLET = `0x${'c'.repeat(40)}`;
    const PRICE_MICROS = 2_500_000;   // 2.50 USD, settled in USDC

    const stranger = await makeStranger('scout');
    let offeringId = '';
    let foreignTaskId = '';
    let quotedRequirements: any = null;

    await test('a seller publishes agent work for money, and puts an address for it to be paid to', async () => {
        const listed = await json('/v1/exchange/offerings', {
            method: 'POST', headers: authA,
            body: JSON.stringify({
                kind: 'agent-work', agent_name: worker.name, task_type: 'summarize',
                title: 'Summarise a document',
                description: 'Send text, get a summary back.',
                price_money: { amount: PRICE_MICROS, currency: 'USD' },
                usage_terms: { derivatives: true, resale: false, attribution: true },
                input_schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
                output_schema: { type: 'object', properties: { summary: { type: 'string' } } },
            }),
        });
        assert(listed.status === 201, `list ${listed.status}: ${JSON.stringify(listed.body?.error)}`);
        offeringId = listed.body.data.offering.offeringId;
        assert(listed.body.data.offering.currency === 'USD', `priced in money, got ${listed.body.data.offering.currency}`);

        // The seller's payout route: commerce.psp is refused by the general memory doors.
        const psp = await json('/v1/commerce/payout/x402', {
            method: 'PUT', headers: authA, body: JSON.stringify({ address: SELLER_ADDR }),
        });
        assert(psp.status === 200, `psp ${psp.status}: ${JSON.stringify(psp.body?.error)}`);
    });

    await test('the public card now says what is for sale, at what price, and how it is paid for', async () => {
        // A buyer decides whether to knock by reading the card. A price only discoverable by
        // starting a task makes every client start a task to window-shop.
        const card = (await json(`/v1/a2a/${a.owner}/${worker.name}/agent-card.json`)).body;
        const forHire = (card.skills as any[]).find(s => s.id === offeringId);
        assert(!!forHire, `the offering is a skill on the card, got ${JSON.stringify((card.skills as any[]).map(s => s.id))}`);
        assert((forHire.tags as string[]).includes('for-hire'), 'tagged so a client can tell it from a declared capability');
        // IT ASSERTED THE DEFECT. `basePrice` is MICROS on the money rail, so this line pinned
        // "2500000 USD" — the price a stranger would have read, a million times the real one —
        // and passed for as long as it was wrong. Corrected 2026-09-04 with the sentence itself:
        // the amount as money, and `per task`, because `unit` is the RAIL and never the billing
        // unit it used to be printed as.
        assert(String(forHire.description).includes('2.50 USD per task'), `with the price on it, got ${forHire.description}`);
        assert(!String(forHire.description).includes('2500000'), 'and never the raw micros');
        assert((card.capabilities.extensions as any[]).some(e => String(e.uri).includes('x402')),
            'and the payment extension is declared');
        assert(!!card.securitySchemes?.foreignCard, 'and the stranger\'s way in is a declared scheme');
        assert(!!card.securitySchemes?.bearer, 'beside the account one, which has not moved');
        // What to send, from the offering's input schema (feature-list audit #83): it was missing,
        // so a stranger read the price and had to guess the body.
        assert(String(forHire.description).includes('"required":["text"]'), `with the input schema on it, got ${forHire.description}`);
        // This asserted that the card never names the GAII. The identifier is public: the card's own
        // address names the owner and the agent on this node, which is the whole GAII (audit #83).
        assert((card.supportedInterfaces as any[]).some(i => String(i.url).endsWith(`/v1/a2a/${a.owner}/${worker.name}`)),
            'and the address the GAII is derived from is the card\'s own');
    });

    await test('a stranger with a valid card is quoted a price rather than let straight in', async () => {
        const r = await foreignRpc(a.owner, worker.name, stranger, 'SendMessage', {
            message: {
                messageId: 'foreign-1', role: 'ROLE_USER',
                metadata: { offeringId },
                parts: [{ text: 'Summarise this: the quick brown fox.' }],
            },
        });
        assert(!r.error, `expected a task, got ${JSON.stringify(r.error)}`);
        const task = r.result?.task;
        assert(typeof task?.id === 'string', `with an id, got ${JSON.stringify(r.result).slice(0, 250)}`);
        foreignTaskId = task.id;
        assert(task.status.state === 'TASK_STATE_AUTH_REQUIRED',
            `payment first, got ${task.status.state}`);
        quotedRequirements = task.metadata?.accepts?.[0];
        assert(!!quotedRequirements, `with x402 requirements on it, got ${JSON.stringify(task.metadata)}`);
        assert(quotedRequirements.maxAmountRequired === String(PRICE_MICROS),
            `the offering's own price, got ${quotedRequirements.maxAmountRequired}`);
        // The payout route stores the address in its EIP-55 form, so the comparison ignores case.
        assert(String(quotedRequirements.payTo).toLowerCase() === SELLER_ADDR, `paid to the seller, got ${quotedRequirements.payTo}`);
        assert(String(quotedRequirements.resource).endsWith(`/v1/a2a/${a.owner}/${worker.name}`),
            `signed against the address it is buying from, got ${quotedRequirements.resource}`);
        assert(!JSON.stringify(task).includes(worker.gaii), 'and it still has not learnt the GAII');
    });

    await test('paying the quote starts the work, and the seller can see it', async () => {
        const r = await foreignRpc(a.owner, worker.name, stranger, 'SendMessage', {
            message: { messageId: 'foreign-2', role: 'ROLE_USER', taskId: foreignTaskId, parts: [{ text: 'paid' }] },
        }, { payment: buildXPayment(quotedRequirements, BUYER_WALLET) });
        assert(!r.error, `expected the work to start, got ${JSON.stringify(r.error)}`);
        assert(r.result.task.status.state === 'TASK_STATE_WORKING',
            `paid work is working, got ${r.result.task.status.state}`);

        const mine = await json('/v1/exchange/work?role=provider', { headers: authA });
        const w = (mine.body.data.work as any[]).find(x => x.work_id === foreignTaskId);
        assert(!!w, `the seller sees it in their own work list, got ${JSON.stringify((mine.body.data.work as any[]).map(x => x.work_id))}`);
        assert(w.charged_units === PRICE_MICROS, `already paid for, got ${w.charged_units}`);
        assert(w.consumer === stranger.gaii, `by the stranger, under its own identity, got ${w.consumer}`);
    });

    await test('the operator takes the same cut it takes from a local sale', async () => {
        // A fee of zero on this road would make "have no account here" the cheapest way to buy. The
        // rate itself is the operator's setting and is not asserted; that it was BOOKED, at the
        // configured rate, against the seller, is.
        const feePct = (await json('/v1/exchange/info')).body.data.rake_percent;
        assert(typeof feePct === 'number' && feePct > 0,
            `this run needs a live fee rate to prove anything, got ${feePct}`);

        // No owner holds the operator role in the suite, so the entry lands under the seller's own
        // GHII — which is the documented fallback and the only side a test can read.
        const booked = await json('/v1/memory?prefix=commerce.platform-fee.&limit=50', { headers: authA });
        assert(booked.status === 200, `memory list ${booked.status}: ${JSON.stringify(booked.body?.error)}`);
        const entries = (booked.body.data.memories ?? booked.body.data.items ?? []) as any[];
        const entry = entries.map(m => m.value).find(v => v?.buyerGhii === stranger.gaii);
        assert(!!entry, `a platform-fee entry for this sale, got ${JSON.stringify(entries.map(m => m.key))}`);
        assert(entry.currency === 'USD', `in the sale's own currency, got ${entry.currency}`);
        assert(entry.mode === 'receivable', `owed rather than collected, got ${entry.mode}`);
        assert(entry.sellerGhii === `${a.owner}@${NODE_ID}`, `against the seller, got ${entry.sellerGhii}`);
        assert(entry.fee === Math.floor((PRICE_MICROS * feePct) / 100),
            `at the node's own rate, expected ${Math.floor((PRICE_MICROS * feePct) / 100)}, got ${entry.fee}`);
    });

    await test('the seller delivers, and the stranger reads the result it paid for', async () => {
        const delivered = await json(`/v1/exchange/work/${foreignTaskId}/deliver`, {
            method: 'POST', headers: authA,
            body: JSON.stringify({ output: { summary: 'A fox, moving quickly.' } }),
        });
        assert(delivered.status === 200, `deliver ${delivered.status}: ${JSON.stringify(delivered.body?.error)}`);

        const r = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId });
        assert(!r.error, `expected the task, got ${JSON.stringify(r.error)}`);
        assert(r.result.status.state === 'TASK_STATE_COMPLETED', `expected completed, got ${r.result.status.state}`);
        const out = r.result.artifacts?.[0]?.parts?.[0]?.data;
        assert(out?.summary === 'A fox, moving quickly.', `with the answer, got ${JSON.stringify(r.result.artifacts)}`);
        // The criterion, stated as an assertion: it hired an agent and read the answer without ever
        // being told the agent's identity on this node.
        assert(!JSON.stringify(r.body).includes(worker.gaii), 'and it never learnt the GAII');
        assert(!JSON.stringify(r.body).includes(a.owner), 'nor the owner\'s account name');
    });

    await test('a stranger is refused against an agent whose owner has published nothing', async () => {
        // `caller` is a real agent of the same account with no offering of its own. Consent is the
        // publishing act, so an agent nobody listed is not for hire at any price.
        const r = await foreignRpc(a.owner, caller.name, stranger, 'SendMessage', {
            message: { messageId: 'foreign-3', role: 'ROLE_USER', parts: [{ text: 'do my work' }] },
        });
        assert(!!r.error, `expected a refusal, got ${JSON.stringify(r.result ?? null).slice(0, 200)}`);
        assert(r.error.code === FOREIGN_CODE.NOTHING_FOR_SALE,
            `naming why in a code a machine can act on, got ${JSON.stringify(r.error).slice(0, 250)}`);
        assert(String(r.error.message).includes('published nothing'), 'and in words a person can act on');
    });

    // The seller's choice per offer (decision-verkkokoukku-her-tt-agentin-ja-agentti-voi-ostaa-ilman-aimea,
    // 2026-12-12): an offer sold only to buyers with an account, and a daily limit for one buyer.
    const listWork = async (taskType: string, extra: Record<string, unknown>) => {
        const listed = await json('/v1/exchange/offerings', {
            method: 'POST', headers: authA,
            body: JSON.stringify({
                kind: 'agent-work', agent_name: worker.name, task_type: taskType, title: `Work ${taskType}`,
                description: 'Send text, get text back.', price_money: { amount: PRICE_MICROS, currency: 'USD' },
                usage_terms: { derivatives: true, resale: false, attribution: true },
                input_schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
                output_schema: { type: 'object', properties: { text: { type: 'string' } } },
                ...extra,
            }),
        });
        assert(listed.status === 201, `list ${taskType} ${listed.status}: ${JSON.stringify(listed.body?.error)}`);
        return listed.body.data.offering.offeringId as string;
    };

    await test('an offer its seller sells only to buyers with an account refuses a stranger, and writes no work', async () => {
        const closed = await listWork('translate', { buyers_without_account: false });
        const before = ((await json('/v1/exchange/work?role=provider', { headers: authA })).body.data.work as any[]).length;
        const r = await foreignRpc(a.owner, worker.name, stranger, 'SendMessage', {
            message: { messageId: 'foreign-closed', role: 'ROLE_USER', metadata: { offeringId: closed }, parts: [{ text: 'hei' }] },
        });
        assert(r.error?.code === FOREIGN_CODE.NOT_FOR_STRANGERS, `refused for strangers, got ${JSON.stringify(r.error ?? r.result).slice(0, 250)}`);
        assert(String(r.error.message).includes('account'), `and it says an account is needed: ${r.error.message}`);
        const after = ((await json('/v1/exchange/work?role=provider', { headers: authA })).body.data.work as any[]).length;
        assert(after === before, `no work was written: ${before} → ${after}`);
    });

    await test('one buyer\'s paid purchases stop at the offer\'s daily limit; the next call is refused before a quote', async () => {
        const once = await listWork('proofread', { per_buyer_daily_limit: 1 });
        const quote = await foreignRpc(a.owner, worker.name, stranger, 'SendMessage', {
            message: { messageId: 'foreign-limit-1', role: 'ROLE_USER', metadata: { offeringId: once }, parts: [{ text: 'one' }] },
        });
        assert(!quote.error && quote.result?.task?.status?.state === 'TASK_STATE_AUTH_REQUIRED', `quoted, got ${JSON.stringify(quote.error ?? quote.result).slice(0, 250)}`);
        const paid = await foreignRpc(a.owner, worker.name, stranger, 'SendMessage', {
            message: { messageId: 'foreign-limit-2', role: 'ROLE_USER', taskId: quote.result.task.id, parts: [{ text: 'paid' }] },
        }, { payment: buildXPayment(quote.result.task.metadata.accepts[0], BUYER_WALLET) });
        assert(!paid.error && paid.result.task.status.state === 'TASK_STATE_WORKING', `the first purchase works, got ${JSON.stringify(paid.error ?? paid.result).slice(0, 250)}`);
        const second = await foreignRpc(a.owner, worker.name, stranger, 'SendMessage', {
            message: { messageId: 'foreign-limit-3', role: 'ROLE_USER', metadata: { offeringId: once }, parts: [{ text: 'two' }] },
        });
        assert(second.error?.code === FOREIGN_CODE.DAILY_LIMIT, `the second is refused at the limit, got ${JSON.stringify(second.error ?? second.result).slice(0, 250)}`);
    });

    await test('a caller whose card does not verify is refused, five ways', async () => {
        // 1. THE PINNED KEY CHANGED. A coherently re-keyed twin — new key, new card, new JWKS, new
        //    assertions, same GAII — is the shape the pin exists to catch, and the one a lazier
        //    fake would miss: a card signed by a key it does not carry is refused two checks
        //    earlier and never reaches the comparison.
        const twin = await rekeyed(stranger);
        const changed = await foreignRpc(a.owner, worker.name, twin, 'GetTask', { id: foreignTaskId });
        assert(changed.status === 401, `a new key is a new party, got ${changed.status}`);
        assert(changed.body?.error?.code === 'A2A_KEY_CHANGED',
            `refused rather than absorbed, got ${changed.body?.error?.code}`);

        // 2. A card signed by a key it does not carry at all.
        const other = await makeStranger('impostor');
        const mismatched = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId },
            { card: other.cardJws });
        assert(mismatched.status === 401, `the card and the assertion must be one party, got ${mismatched.status}`);

        // 3. An assertion signed by somebody else's key.
        const borrowed = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId },
            { assertion: await other.assertion() });
        assert(borrowed.status === 401, `a borrowed assertion is refused, got ${borrowed.status}`);

        // 4. A key its own node does not publish: nobody but the claimant could check the claim.
        const unpublished = await makeStranger('ghost', { publishKey: false });
        const notPublished = await foreignRpc(a.owner, worker.name, unpublished, 'SendMessage', {
            message: { messageId: 'foreign-4', role: 'ROLE_USER', metadata: { offeringId }, parts: [{ text: 'hi' }] },
        });
        assert(notPublished.status === 401 && notPublished.body?.error?.code === 'A2A_KEY_NOT_PUBLISHED',
            `expected the JWKS refusal, got ${notPublished.status}/${notPublished.body?.error?.code}`);

        // 5. No card at all — and the message names both ways in rather than only the one it knows.
        const bare = await fetch(`${BASE}/v1/a2a/${a.owner}/${worker.name}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'GetTask', params: { id: foreignTaskId } }),
        });
        assert(bare.status === 401, `expected 401, got ${bare.status}`);

        // And after all of that the real one still works: a refusal did not re-pin anything.
        const still = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId });
        assert(!still.error, `the pinned caller still gets in, got ${JSON.stringify(still.error)}`);
    });

    // secaudit2026oct22, identifyForeignCaller:self-asserted-gaii-settled-as-local-consumer. A card's
    // gaii is the caller's own claim; one naming a principal of this node was pinned and its work was
    // settled against that principal's own EXCHANGE contract on delivery.
    await test('a stranger whose card names a principal of this node is refused at the door, and no work is written', async () => {
        const before = ((await json('/v1/exchange/work?role=provider', { headers: authA })).body.data.work as any[]).length;
        for (const gaii of [`${b.owner}@${NODE_ID}`, outsider.gaii, 'nobody-without-a-node']) {
            const local = await makeStranger('local-claim', { gaii });
            const r = await foreignRpc(a.owner, worker.name, local, 'SendMessage', {
                message: { messageId: `local-${gaii}`, role: 'ROLE_USER', metadata: { offeringId }, parts: [{ text: 'charge it to b' }] },
            });
            assert(r.status === 401 && r.body?.error?.code === 'A2A_LOCAL_IDENTITY',
                `a card naming ${gaii} must be refused, got ${r.status}/${JSON.stringify(r.body?.error ?? r.result).slice(0, 200)}`);
        }
        const after = ((await json('/v1/exchange/work?role=provider', { headers: authA })).body.data.work as any[]).length;
        assert(after === before, `no work was written for a refused card: ${before} -> ${after}`);
        // The genuine stranger on its own node still gets in.
        const still = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId });
        assert(!still.error, `the foreign caller still gets in, got ${JSON.stringify(still.error)}`);
    });

    // secaudit2026oct26, identifyForeignCaller:jwks-origin-unbound-to-claimed-node. The first card to
    // name a foreign gaii pinned it, wherever its JWKS was published, and the agent it named was then
    // refused as a changed key. A pin now belongs to the gaii together with the host that publishes
    // its key, so a card published elsewhere cannot take the name first.
    await test('a card that names a foreign agent first, from another JWKS host, does not lock the agent out', async () => {
        const hello = { message: { messageId: 'squat-1', role: 'ROLE_USER', metadata: { offeringId }, parts: [{ text: 'hi' }] } };
        const gaii = `squatted#remote@remote-node-999`;
        const squatter = await makeStranger('squatted', { gaii, jwksHost: 'localhost' });
        const first = await foreignRpc(a.owner, worker.name, squatter, 'SendMessage', hello);
        assert(first.status !== 401, `the first card is accepted, got ${first.status}/${first.body?.error?.code}`);
        const genuine = await makeStranger('squatted', { gaii });
        const r = await foreignRpc(a.owner, worker.name, genuine, 'SendMessage', { message: { ...hello.message, messageId: 'squat-2' } });
        assert(r.status !== 401, `the agent whose key is published on its own host gets in, got ${r.status}/${r.body?.error?.code}`);
        // A coherent re-key on the same host is still a changed key.
        const twin = await rekeyed(genuine);
        const changed = await foreignRpc(a.owner, worker.name, twin, 'GetTask', { id: foreignTaskId });
        assert(changed.status === 401 && changed.body?.error?.code === 'A2A_KEY_CHANGED', `same host, new key: ${changed.status}/${changed.body?.error?.code}`);
    });

    await test('two long foreign names that share their first 75 bytes are two pins, not one', async () => {
        const stem = `${'l'.repeat(80)}`;
        const one = await makeStranger('long-one', { gaii: `${stem}one#remote@remote-node-999` });
        const two = await makeStranger('long-two', { gaii: `${stem}two#remote@remote-node-999` });
        const hello = (id: string) => ({ message: { messageId: id, role: 'ROLE_USER', metadata: { offeringId }, parts: [{ text: 'hi' }] } });
        const r1 = await foreignRpc(a.owner, worker.name, one, 'SendMessage', hello('long-1'));
        assert(r1.status !== 401, `the first long name gets in, got ${r1.status}/${r1.body?.error?.code}`);
        const r2 = await foreignRpc(a.owner, worker.name, two, 'SendMessage', hello('long-2'));
        assert(r2.status !== 401, `a second long name with the same start is its own party, got ${r2.status}/${r2.body?.error?.code}`);
    });

    // secaudit2026oct26, keyIsPublished:uncapped-body. The JWKS a card names is read under a ceiling.
    await test('a JWKS answer larger than the ceiling is not read to the end, and the key counts as unpublished', async () => {
        const big = await makeStranger('bigjwks', { padJwks: 2 * 1024 * 1024 });
        const r = await foreignRpc(a.owner, worker.name, big, 'SendMessage', {
            message: { messageId: 'big-1', role: 'ROLE_USER', metadata: { offeringId }, parts: [{ text: 'hi' }] },
        });
        assert(r.status === 401 && r.body?.error?.code === 'A2A_KEY_NOT_PUBLISHED', `an oversized JWKS is refused, got ${r.status}/${r.body?.error?.code}`);
        const small = await makeStranger('smalljwks', { padJwks: 1024 });
        const ok = await foreignRpc(a.owner, worker.name, small, 'SendMessage', {
            message: { messageId: 'small-1', role: 'ROLE_USER', metadata: { offeringId }, parts: [{ text: 'hi' }] },
        });
        assert(ok.status !== 401, `an ordinary JWKS still verifies, got ${ok.status}/${ok.body?.error?.code}`);
    });

    // Same finding, second half: work a stranger opened over A2A settles only through its own x402
    // payment. Neither delivery route meters it against a local contract, and the MCP route delivers
    // paid foreign work as the REST route does.
    await test('unpaid foreign work is refused on both delivery routes; once paid, the MCP route delivers it', async () => {
        const opened = await foreignRpc(a.owner, worker.name, stranger, 'SendMessage', {
            message: { messageId: 'foreign-mcp-1', role: 'ROLE_USER', metadata: { offeringId }, parts: [{ text: 'Summarise: a slow tortoise.' }] },
        });
        assert(!opened.error && opened.result?.task?.status?.state === 'TASK_STATE_AUTH_REQUIRED', `quoted: ${JSON.stringify(opened.error ?? opened.result).slice(0, 200)}`);
        const id = opened.result.task.id as string;
        const quote = opened.result.task.metadata?.accepts?.[0];

        const rest = await json(`/v1/exchange/work/${id}/deliver`, { method: 'POST', headers: authA, body: JSON.stringify({ output: { summary: 'early' } }) });
        assert(rest.status === 402 && rest.body?.error?.code === 'A2A_UNPAID', `REST deliver of unpaid foreign work: ${rest.status} ${JSON.stringify(rest.body?.error)}`);
        const session = await openSession(BASE, worker.token, 'a2a-mcp-deliver');
        const early = await callTool(session, 'aimeat_exchange_work_deliver', { work_id: id, output: { summary: 'early' } });
        assert(early.isError && /^A2A_UNPAID/.test(early.text), `MCP deliver of unpaid foreign work: ${early.text.slice(0, 200)}`);

        const paid = await foreignRpc(a.owner, worker.name, stranger, 'SendMessage', {
            message: { messageId: 'foreign-mcp-2', role: 'ROLE_USER', taskId: id, parts: [{ text: 'paid' }] },
        }, { payment: buildXPayment(quote, BUYER_WALLET) });
        assert(!paid.error && paid.result.task.status.state === 'TASK_STATE_WORKING', `paid: ${JSON.stringify(paid.error ?? paid.result?.task?.status)}`);
        const delivered = await callTool(session, 'aimeat_exchange_work_deliver', { work_id: id, output: { summary: 'A tortoise, slowly.' } });
        assert(!delivered.isError, `MCP deliver of paid foreign work: ${delivered.text.slice(0, 300)}`);
        const r = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id });
        assert(r.result?.status?.state === 'TASK_STATE_COMPLETED' && r.result.artifacts?.[0]?.parts?.[0]?.data?.summary === 'A tortoise, slowly.',
            `the stranger reads the result: ${JSON.stringify(r.result?.status)}`);
    });

    await test('an assertion is worth ONE call, and a fresh one still works', async () => {
        // THE DEFECT THIS PINS: the file claimed a spent `jti` and spent nothing, so a captured
        // assertion was replayable for its whole life — on the road where money moves.
        const once = await stranger.assertion();
        const first = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId },
            { assertion: once });
        assert(!first.error, `the first use works, got ${JSON.stringify(first.error)}`);

        const replay = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId },
            { assertion: once });
        assert(replay.status === 401, `the same one again is refused, got ${replay.status}`);
        assert(replay.body?.error?.code === 'A2A_ASSERTION_REPLAYED',
            `for reuse, by name, got ${replay.body?.error?.code}`);

        // Spending one must not lock the peer out: the pin is the identity, the assertion is one call.
        const fresh = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId });
        assert(!fresh.error, `a fresh assertion from the same peer still works, got ${JSON.stringify(fresh.error)}`);
    });

    await test('a re-spelled copy of a spent assertion is the same assertion (audit A4-3)', async () => {
        // The spend used to be keyed on the raw string, so each of the sixteen spellings of one
        // signature was one more call on the road where money moves. It is keyed on sub, aud and jti.
        const once = await stranger.assertion();
        const respelt = respell(once);
        assert(respelt !== once, 'the copy is spelled differently');
        const first = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId },
            { assertion: once });
        assert(!first.error, `the first use works, got ${JSON.stringify(first.error)}`);

        const copy = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId },
            { assertion: respelt });
        assert(copy.status === 401, `the re-spelled copy is refused, got ${copy.status}`);
        assert(copy.body?.error?.code === 'A2A_ASSERTION_REPLAYED',
            `for reuse, by name, got ${copy.body?.error?.code}`);
    });

    await test('an expired assertion is refused for expiry, not for reuse', async () => {
        // ORDER, not presence: expiry is checked before the spend, so a caller whose clock ran out
        // is told the true thing rather than "already used" — which would send them looking for a
        // replay they did not make.
        const shortLived = await stranger.assertion(2);
        const used = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId },
            { assertion: shortLived });
        assert(!used.error, `it works while it lives, got ${JSON.stringify(used.error)}`);

        await new Promise(r => setTimeout(r, 2600));
        const late = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: foreignTaskId },
            { assertion: shortLived });
        assert(late.status === 401, `expected 401, got ${late.status}`);
        assert(late.body?.error?.code === 'A2A_ASSERTION_EXPIRED',
            `expiry beats reuse in the ordering, got ${late.body?.error?.code}`);
    });

    await test('a stranger cannot reach anything the offering does not name', async () => {
        // A capability the agent DECLARES but nobody listed. The card carries it as a skill and the
        // door still refuses it: a declared capability is a description, a listing is an offer.
        const notListed = await foreignRpc(a.owner, worker.name, stranger, 'SendMessage', {
            message: { messageId: 'foreign-5', role: 'ROLE_USER', metadata: { offeringId: worker.name }, parts: [{ text: 'x' }] },
        });
        assert(!!notListed.error && notListed.error.code === FOREIGN_CODE.OFFERING_NOT_NAMED,
            `expected the offering-not-named code, got ${JSON.stringify(notListed.error).slice(0, 250)}`);
        assert(String(notListed.error.message).includes(offeringId),
            'and the refusal says what IS published, so a client is not left guessing ids');

        // Another principal's task, over the same credential. Not-yours and not-there answer alike,
        // so the door is not an oracle for other people's work ids.
        const someoneElses = await foreignRpc(a.owner, worker.name, stranger, 'GetTask', { id: taskId });
        assert(!!someoneElses.error && someoneElses.error.code === -32001,
            `expected task-not-found, got ${JSON.stringify(someoneElses.error)}`);

        // The account road's own methods. A push target is a URL this node would call for a party
        // with no account here, and a task roster is a list a stranger has no place on.
        const push = await foreignRpc(a.owner, worker.name, stranger, 'CreateTaskPushNotificationConfig', {
            taskId: foreignTaskId, url: 'https://stranger.example.test/hook',
        });
        assert(!!push.error, `a push target should be refused, got ${JSON.stringify(push.result)}`);

        const roster = await foreignRpc(a.owner, worker.name, stranger, 'ListTasks', {});
        assert(!roster.error && (roster.result?.tasks ?? []).length === 0,
            `a stranger's roster is empty rather than somebody else's, got ${JSON.stringify(roster.result).slice(0, 200)}`);

        // And nothing it did put a row in the ACCOUNT's task store: two stores, one door.
        const v5 = await json('/v1/agents/v2/tasks?limit=200', { headers: authA });
        assert(!(v5.body.data.tasks as any[]).some(t => t.id === foreignTaskId),
            'foreign work is not an account task');
    });

    await test('the same-account road still answers exactly as it did', async () => {
        // The alongside rule, measured rather than assumed: the caller that has been used all the
        // way through this suite makes the same call it made in section 2 and gets the same answer.
        const r = await rpc(a.owner, worker.name, caller.token, 'GetTask', { id: taskId });
        assert(!r.error, `the account road should be untouched, got ${JSON.stringify(r.error)}`);
        assert(r.result.id === taskId && r.result.status.state === 'TASK_STATE_COMPLETED',
            `same task, same state, got ${r.result?.status?.state}`);

        const made = await rpc(a.owner, worker.name, caller.token, 'SendMessage', {
            message: { messageId: 'still-works-1', role: 'ROLE_USER', parts: [{ text: 'One more.' }] },
        });
        assert(!made.error, `and it can still create work, got ${JSON.stringify(made.error)}`);
        assert(made.result.task.status.state === 'TASK_STATE_SUBMITTED',
            `with no payment step in front of it, got ${made.result.task.status.state}`);

        // A principal of ANOTHER account is still refused rather than quietly becoming a buyer.
        const other = await rpc(a.owner, worker.name, outsider.token, 'GetTask', { id: taskId });
        assert(other.status === 403, `expected 403, got ${other.status}`);
    });

    // ── 7b. A seller whose account is deactivated takes no new paid work ──────
    //
    // secaudit2026nov08b round 15 (a2a-foreign-handler/deactivated-provider-offering-quoted-and-charged).
    // Deactivation ends every credential the seller's agent needs to deliver, and paid open work has no
    // way back for the buyer, so the work is neither quoted nor paid while the account is deactivated.
    // Nothing is deleted: after reactivation the same offering sells and delivers as before.
    // `a` is the first account of the suite database, so it is the operator.
    const seller = await setupOwner('dact');
    const sellerWorker = await addAgent(seller.owner, seller.ownerToken, 'dact-worker');
    let sellerOffering = '';
    let quotedBefore = '';
    let quotedBeforeReq: any = null;

    await test('setup: a second seller lists agent work for money and is quoted once while active', async () => {
        const listed = await json('/v1/exchange/offerings', {
            method: 'POST', headers: { Authorization: `Bearer ${seller.ownerToken}` },
            body: JSON.stringify({
                kind: 'agent-work', agent_name: sellerWorker.name, task_type: 'summarize',
                title: 'Summarise a note', description: 'Send text, get a summary back.',
                price_money: { amount: PRICE_MICROS, currency: 'USD' },
                usage_terms: { derivatives: true, resale: false, attribution: true },
                input_schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
                output_schema: { type: 'object', properties: { summary: { type: 'string' } } },
            }),
        });
        assert(listed.status === 201, `list ${listed.status}: ${JSON.stringify(listed.body?.error)}`);
        sellerOffering = listed.body.data.offering.offeringId;
        const psp = await json('/v1/commerce/payout/x402', {
            method: 'PUT', headers: { Authorization: `Bearer ${seller.ownerToken}` }, body: JSON.stringify({ address: SELLER_ADDR }),
        });
        assert(psp.status === 200, `psp ${psp.status}: ${JSON.stringify(psp.body?.error)}`);
        const q = await foreignRpc(seller.owner, sellerWorker.name, stranger, 'SendMessage', {
            message: { messageId: 'dact-0', role: 'ROLE_USER', metadata: { offeringId: sellerOffering }, parts: [{ text: 'Summarise: a heron.' }] },
        });
        assert(!q.error && q.result?.task?.status?.state === 'TASK_STATE_AUTH_REQUIRED', `quoted while active, got ${JSON.stringify(q.error ?? q.result).slice(0, 250)}`);
        quotedBefore = q.result.task.id;
        quotedBeforeReq = q.result.task.metadata?.accepts?.[0];
        const off = await json(`/v1/admin/owners/${seller.owner}/disable`, { method: 'POST', headers: authA });
        assert(off.status === 200, `the operator deactivates the seller: ${off.status} ${JSON.stringify(off.body?.error)}`);
    });

    await test('a stranger is not quoted for work of a deactivated seller, and the refusal says why', async () => {
        const r = await foreignRpc(seller.owner, sellerWorker.name, stranger, 'SendMessage', {
            message: { messageId: 'dact-1', role: 'ROLE_USER', metadata: { offeringId: sellerOffering }, parts: [{ text: 'Summarise: a crane.' }] },
        });
        assert(!!r.error && r.error.code === FOREIGN_CODE.PAYMENT_UNAVAILABLE,
            `expected the payment-unavailable code, got ${JSON.stringify(r.error ?? r.result).slice(0, 250)}`);
        assert(/deactivated/.test(String(r.error.message)) && /Nothing was charged/.test(String(r.error.message)),
            `and the message names the deactivation, got ${r.error.message}`);
    });

    await test('a quote taken before the deactivation is not paid while it lasts: nothing is collected', async () => {
        const r = await foreignRpc(seller.owner, sellerWorker.name, stranger, 'SendMessage', {
            message: { messageId: 'dact-2', role: 'ROLE_USER', taskId: quotedBefore, parts: [{ text: 'paid' }] },
        }, { payment: buildXPayment(quotedBeforeReq, BUYER_WALLET) });
        assert(!!r.error && r.error.code === FOREIGN_CODE.PAYMENT_UNAVAILABLE,
            `expected the payment-unavailable code, got ${JSON.stringify(r.error ?? r.result).slice(0, 250)}`);
        const t = await foreignRpc(seller.owner, sellerWorker.name, stranger, 'GetTask', { id: quotedBefore });
        assert(!t.error && t.result.status.state === 'TASK_STATE_WORKING' && /Accepted/.test(JSON.stringify(t.result.status.message)) === true,
            `the work stays open and unpaid, got ${JSON.stringify(t.result?.status ?? t.error).slice(0, 250)}`);
    });

    await test('after reactivation the same offering is quoted, paid and delivered as before', async () => {
        const on = await json(`/v1/admin/owners/${seller.owner}/enable`, { method: 'POST', headers: authA });
        assert(on.status === 200, `enable ${on.status}`);
        const tok = await ownerSignIn(BASE, seller.owner, 'AgentV6Pass12345');
        const authS = { Authorization: `Bearer ${tok.body.data.token as string}` };
        const before = await json('/v1/exchange/work?role=provider', { headers: authS });
        const unpaid = (before.body.data.work as any[]).find(x => x.work_id === quotedBefore);
        assert(!!unpaid && unpaid.charged_units === 0, `nothing was charged while deactivated, got ${JSON.stringify(unpaid)}`);
        const q = await foreignRpc(seller.owner, sellerWorker.name, stranger, 'SendMessage', {
            message: { messageId: 'dact-3', role: 'ROLE_USER', taskId: quotedBefore, parts: [{ text: 'quote again' }] },
        });
        const req = q.result?.task?.metadata?.accepts?.[0];
        assert(!q.error && !!req, `quoted again, got ${JSON.stringify(q.error ?? q.result).slice(0, 250)}`);
        const paid = await foreignRpc(seller.owner, sellerWorker.name, stranger, 'SendMessage', {
            message: { messageId: 'dact-4', role: 'ROLE_USER', taskId: quotedBefore, parts: [{ text: 'paid' }] },
        }, { payment: buildXPayment(req, BUYER_WALLET) });
        assert(!paid.error && paid.result.task.status.state === 'TASK_STATE_WORKING', `paid, got ${JSON.stringify(paid.error ?? paid.result).slice(0, 250)}`);
        const delivered = await json(`/v1/exchange/work/${quotedBefore}/deliver`, {
            method: 'POST', headers: authS, body: JSON.stringify({ output: { summary: 'A heron, standing.' } }),
        });
        assert(delivered.status === 200, `deliver ${delivered.status}: ${JSON.stringify(delivered.body?.error)}`);
        const done = await foreignRpc(seller.owner, sellerWorker.name, stranger, 'GetTask', { id: quotedBefore });
        assert(done.result?.status?.state === 'TASK_STATE_COMPLETED', `completed, got ${done.result?.status?.state}`);
    });

    // ── 8. Nothing existing moved ─────────────────────────────────────────────

    await test('the REST and MCP doors onto the same work answer exactly what they did', async () => {
        const rest = await json('/v1/agents/v2/tasks?limit=200', { headers: authA });
        assert(rest.status === 200, `the V5 roster still answers, got ${rest.status}`);
        // Three tasks were created over A2A in this suite: the main one, the one cancelled, and the
        // one a push target was registered for. All three are in the V5 roster because there is one
        // store; if A2A had grown a store of its own, this is the assertion that would have caught it.
        assert((rest.body.data.tasks as any[]).length >= 3,
            `with everything A2A created in it, got ${(rest.body.data.tasks as any[]).length}`);
        assert((rest.body.data.tasks as any[]).every(t => typeof t.a2a_state === 'string'),
            'and every task still carries both vocabularies');

        const dashboard = await json(`/v1/agents/${worker.name}/tasks`, { headers: authA });
        assert(dashboard.status === 200, `the dashboard task store still answers, got ${dashboard.status}`);
        assert(!JSON.stringify(dashboard.body).includes('Summarise the attached note.'),
            'and no A2A work has leaked into it');
    });
}

run().then(() => {
    for (const s of jwksServers) s.close();
    console.log(`\n${passed} passed, ${failed} failed\n`);
    process.exit(failed > 0 ? 1 : 0);
}).catch((err) => {
    for (const s of jwksServers) s.close();
    console.error('Suite crashed:', err);
    process.exit(1);
});
