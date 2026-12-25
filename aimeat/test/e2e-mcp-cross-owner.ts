/**
 * @file test/e2e-mcp-cross-owner.ts
 * @description Proof that the gates added on 2026-08-10/11 hold on the MCP surface.
 *
 *   WHY THIS FILE EXISTS. Every one of those gates passed the existing suites on its first run.
 *   That is not reassuring, it is the finding: if any test had exercised "owner B's agent deletes
 *   owner A's extension over MCP", it would have been asserting the broken behaviour and would have
 *   failed the moment the gate landed. None did. The suites proved the changes broke nothing that
 *   was tested; they said nothing about whether the new refusals work, because nothing had ever
 *   asked.
 *
 *   So this asks. Two owners, each with their own agent and its own MCP session, and owner B tries
 *   in turn every door that was open until yesterday:
 *
 *     - activate, deactivate and delete owner A's extension            (5befb1ba)
 *     - activate, deactivate and delete owner A's cortex extension     (5befb1ba)
 *     - invoke owner A's PRIVATE capability                            (cfb1c13b)
 *     - post into owner A's PRIVATE board                              (97f463c6)
 *     - cron owner A's extension                                       (ed990076)
 *
 *   And two that are not cross-owner but were unbounded over MCP:
 *
 *     - a memory value past the node's size ceiling                    (7017d545)
 *     - a board post with an empty title                               (97f463c6)
 *
 *   Each test names what used to happen, so a future reader knows what the assertion is protecting
 *   rather than only that it passes.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-cross-owner
 * @version-history
 *   2026-12-25 — Its agents hold the permissions they use by name, so it runs on production settings.
 *   2026-12-15 — Rule 2b: the explicit-active capability reads back; the board is read after the
 *     cross-owner and empty-title refused posts, and the memory key after the refused 3 MB write.
 *   2026-12-14 — aimeat_extension_delete and aimeat_cortex_delete by owner A's agent, read back gone on REST, on the
 *     agent's list, on the schedules (extension) and at the lib's served address (cortex).
 *   2026-12-14 — aimeat_cortex_deactivate by owner A's agent, read back inactive on GET /v1/cortex/:name and on
 *     aimeat_cortex_list (Rule 2b, stub scan batch A).
 *   v1.1.1 — 2026-11-15 — Audit M063: the private-capability and draft tests require the create to
 *     succeed (the runner's node is self_only), so B's invoke refusal always runs.
 *   v1.1.0 — 2026-08-15 — The cortex line above was a claim, not a test: the body contained zero
 *     aimeat_cortex_* calls, and only e2e-cortex-upload-ownership.ts touched those tools at all —
 *     for install and namespace squatting, never for the lifecycle. Removing the three
 *     `installedBy !== caller.ownerName` guards in services/cortex-lifecycle.ts let owner B activate,
 *     deactivate and delete owner A's cortex while that suite stayed 5/5 green. Now mirrored on the
 *     extension trio, positive control included.
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit step 3: the MCP/REST gate parity work).
 */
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

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { ownerSignIn } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, message: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'))).toString('base64');
}

function parseSSE(text: string): any[] {
    const out: any[] = [];
    for (const evt of text.split('\n\n')) {
        let data = '';
        for (const line of evt.trim().split('\n')) if (line.startsWith('data: ')) data += line.slice(6);
        if (data) { try { out.push(JSON.parse(data)); } catch { /* not a JSON frame */ } }
    }
    return out;
}

/** One MCP session: its own OAuth client, its own token, its own session id. */
interface Session { token: string; sessionId: string; nextId: number }

async function rpc(s: Session, method: string, params: Record<string, any> = {}) {
    const id = s.nextId++;
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${s.token}`,
            ...(s.sessionId ? { 'mcp-session-id': s.sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) s.sessionId = sid;
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('text/event-stream')
        ? (parseSSE(await res.text()).find(m => m.id === id) ?? {})
        : await res.json() as any;
    return { status: res.status, body };
}

/** Call a tool and return { isError, text } — the shape every refusal here takes. */
async function callTool(s: Session, name: string, args: Record<string, unknown>) {
    const { body } = await rpc(s, 'tools/call', { name, arguments: args });
    const result = body?.result;
    const text = result?.content?.[0]?.text ?? JSON.stringify(body?.error ?? body ?? {});
    // A tool the session's scopes do not allow is not registered at all, which the SDK reports as a
    // JSON-RPC error rather than an isError result. Both are refusals for this suite's purpose.
    const isError = result?.isError === true || body?.error !== undefined;
    return { isError, text, raw: body };
}

/** What each agent's owner allowed. Both agents hold every word the tools below ask, so a refusal here is about whose thing it is. */
const AGENT_SCOPES = ['memory:read', 'memory:write', 'catalogue:read', 'ext:write', 'ext:invoke', 'cortex:write', 'capability:write', 'task:write', 'work:request', 'social:read', 'social:write'];

/** A registered owner, an agent under it, and an initialised MCP session for that agent. */
async function setupOwner(label: string) {
    const name = `xown${label}${Date.now()}`;
    const reg = () => json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Cross', password: 'CrossOwner1234' }) });
    let r = await reg();
    for (let i = 0; r.status === 429 && i < 8; i++) { await new Promise(res => setTimeout(res, 1500)); r = await reg(); }
    assert(r.status === 201, `ghii ${r.status}: ${JSON.stringify(r.body?.error)}`);

    const tok = await ownerSignIn(BASE, name, 'CrossOwner1234');
    const ownerToken = tok.body.data.token as string;

    const ag = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: `ag${label}`, owner: name, capabilities: ['extensions'], model: 'gpt-4o', scopes: AGENT_SCOPES }),
    });
    assert(ag.status === 201, `agent ${ag.status}: ${JSON.stringify(ag.body?.error)}`);
    const agentGaii = ag.body.data.agent.gaii as string;
    const agentKey = ag.body.data.private_key as string;

    const client = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: `cross-owner ${label}`, redirect_uris: [] }),
    });
    const ats = new Date().toISOString();
    const pkce = mcpPkce(BASE);
    const params = new URLSearchParams({
        response_type: 'code', client_id: client.body.client_id, gaii: agentGaii,
        signature: await sign(agentKey, agentGaii + NODE_ID + ats), timestamp: ats,
        ...authorizeParams(pkce),
    });
    const auth = await json(`/v1/mcp/authorize?${params}`);
    const token = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({
            grant_type: 'authorization_code', code: auth.body.code,
            client_id: client.body.client_id, client_secret: client.body.client_secret,
            ...tokenParams(pkce),
        }),
    });
    assert(token.status === 200, `mcp token ${token.status}: ${JSON.stringify(token.body)}`);

    const session: Session = { token: token.body.access_token, sessionId: '', nextId: 1 };
    await rpc(session, 'initialize', {
        protocolVersion: '2025-03-26', capabilities: {},
        clientInfo: { name: 'cross-owner e2e', version: '1.0.0' },
    });
    await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${session.token}`,
            'mcp-session-id': session.sessionId, 'mcp-protocol-version': '2025-03-26',
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });

    return { name, ownerToken, agentGaii, session };
}

console.log('\n=== MCP cross-owner gates (August 2026 audit, step 3) ===\n');

async function run() {
    const A = await setupOwner('a');
    const B = await setupOwner('b');


    // ── Owner A installs an extension through the HTTP door ────────────────────────────────
    const extName = `crossext${Date.now()}`;
    const install = await json('/v1/extensions', {
        method: 'POST', headers: { Authorization: `Bearer ${A.ownerToken}` },
        body: JSON.stringify({
            manifest: JSON.stringify({
                metadata: { name: extName, version: '1.0.0', description: 'cross-owner e2e', author: 'e2e' },
                actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'echo' }],
                limits: { timeout_ms: 5000, max_api_calls: 1 },
            }),
            scripts: { echo: 'export default async function(){ return { ok: true }; }' },
        }),
    });
    assert(install.status === 201, `owner A install ${install.status}: ${JSON.stringify(install.body?.error)}`);

    await test('owner B cannot ACTIVATE owner A\'s extension over MCP', async () => {
        // Until 5befb1ba this had no ownership check at all: any agent with ext:write reached every
        // extension on the node.
        const r = await callTool(B.session, 'aimeat_extension_activate', { name: extName });
        assert(r.isError, `expected a refusal, got: ${r.text.slice(0, 200)}`);
        const after = await json(`/v1/extensions/${extName}`, { headers: { Authorization: `Bearer ${A.ownerToken}` } });
        assert(after.body?.data?.extension?.status !== 'active',
            'owner B activated owner A\'s extension — the guard did not hold');
    });

    await test('owner A CAN activate their own extension over MCP', async () => {
        // The guard must refuse a stranger without refusing the installer.
        const r = await callTool(A.session, 'aimeat_extension_activate', { name: extName });
        assert(!r.isError, `the installer's own agent was refused: ${r.text.slice(0, 200)}`);
    });

    await test('owner B cannot DEACTIVATE owner A\'s extension over MCP', async () => {
        const r = await callTool(B.session, 'aimeat_extension_deactivate', { name: extName });
        assert(r.isError, `expected a refusal, got: ${r.text.slice(0, 200)}`);
        const after = await json(`/v1/extensions/${extName}`, { headers: { Authorization: `Bearer ${A.ownerToken}` } });
        assert(after.body?.data?.extension?.status === 'active',
            'owner B took owner A\'s extension offline');
    });

    await test('owner B cannot DELETE owner A\'s extension over MCP', async () => {
        // The worst of the six: uninstalls the extension and deletes its lib files.
        const r = await callTool(B.session, 'aimeat_extension_delete', { name: extName });
        assert(r.isError, `expected a refusal, got: ${r.text.slice(0, 200)}`);
        const after = await json(`/v1/extensions/${extName}`, { headers: { Authorization: `Bearer ${A.ownerToken}` } });
        assert(after.status === 200, 'owner B deleted owner A\'s extension');
    });

    await test('owner B cannot put owner A\'s extension on a clock, and owner A can', async () => {
        // ed990076. The scheduler runs an extension action as a SYSTEM caller, so a cron on somebody
        // else's extension is a standing unpriced call on their capability, keys and quota.
        //
        // The positive control is the whole test: "B was refused" proves nothing on its own, because
        // a tool the session cannot reach refuses too. A doing the SAME call successfully is what
        // makes B's refusal mean "not your extension" rather than "not your tool".
        const args = { kind: 'extension', cron: '0 2 * * *', extension_name: extName, action_id: 'ping' };

        const mine = await callTool(A.session, 'aimeat_schedule_create', { ...args, display_name: 'mine' });
        assert(!mine.isError, `the extension's owner could not schedule it: ${mine.text.slice(0, 200)}`);

        const theirs = await callTool(B.session, 'aimeat_schedule_create', { ...args, display_name: 'raid' });
        assert(theirs.isError, `owner B put owner A's extension on a clock: ${theirs.text.slice(0, 200)}`);
        assert(/not found/i.test(theirs.text),
            `refused, but not as "not found" — which is the wording that keeps the id unconfirmed: ${theirs.text.slice(0, 200)}`);
    });

    // Rule 2b, 2026-12-14: aimeat_extension_delete runs to its result for the installer's agent and is read
    // back gone from GET /v1/extensions/:name, from the agent's list and from the schedule A put on it.
    // B's refused delete above is the refused caller.
    await test('owner A CAN delete their own extension over MCP: gone on REST, the list and the schedules', async () => {
        const auth = { Authorization: `Bearer ${A.ownerToken}` };
        const before = await json('/v1/schedules', { headers: auth });
        assert(JSON.stringify(before.body?.data ?? {}).includes(extName), 'the schedule on the extension is listed before the delete');
        const r = await callTool(A.session, 'aimeat_extension_delete', { name: extName });
        assert(!r.isError, `the installer's own agent was refused: ${r.text.slice(0, 200)}`);
        const after = await json(`/v1/extensions/${extName}`, { headers: auth });
        assert(after.status === 404, `the extension still reads: ${after.status}`);
        const list = await callTool(A.session, 'aimeat_extension_list', {});
        assert(!list.isError && !list.text.includes(`"${extName}"`), `the agent's list still names it: ${list.text.slice(0, 200)}`);
        const sched = await json('/v1/schedules', { headers: auth });
        assert(sched.status === 200 && !JSON.stringify(sched.body?.data ?? {}).includes(extName), `a schedule on the deleted extension is left: ${JSON.stringify(sched.body?.data).slice(0, 300)}`);
    });

    // ── Owner A's CORTEX, and the same three verbs ──────────────────────────────────────────
    //
    // This file's header claimed the cortex trio was covered here. It was not: the body contained
    // zero aimeat_cortex_* calls, and across the whole test tree only e2e-cortex-upload-ownership.ts
    // touches those tools — for install and namespace squatting, never for the lifecycle. Removing
    // the callerOwner comparison from src/mcp/cortex.ts left owner B able to delete owner A's cortex
    // and its lib files, which are served as JavaScript from the apex origin to everyone who has that
    // cortex active, with every suite green.
    const cortexName = `crosscortex${Date.now()}`;
    const cortexEnc = encodeURIComponent(cortexName);
    const cortexManifest = `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${cortexName}
  namespace: ${A.name}
  description: cross-owner cortex lifecycle e2e
spec:
  version: "1.0.0"
  components:
    - type: lib
      name: prober
      filename: probe.js
      exports: [probe]
      api_surface: probe()
`;
    const cortexInstalled = await callTool(A.session, 'aimeat_cortex_install', {
        manifest: cortexManifest,
        libs: { 'probe.js': 'export function probe() { return "owner A"; }' },
    });
    assert(!cortexInstalled.isError, `owner A could not install a cortex: ${cortexInstalled.text.slice(0, 300)}`);

    /** What owner A sees when they look at their own cortex. The read is always as A. */
    const cortexStatus = async (): Promise<string> => {
        const r = await json(`/v1/cortex/${cortexEnc}`, { headers: { Authorization: `Bearer ${A.ownerToken}` } });
        assert(r.status === 200, `owner A can no longer read their own cortex: ${r.status}`);
        return r.body?.data?.cortex?.status ?? r.body?.data?.status ?? 'unknown';
    };

    await test('owner B cannot ACTIVATE owner A\'s cortex over MCP', async () => {
        const r = await callTool(B.session, 'aimeat_cortex_activate', { name: cortexName });
        assert(r.isError, `expected a refusal, got: ${r.text.slice(0, 200)}`);
        assert(await cortexStatus() !== 'active', 'owner B activated owner A\'s cortex');
    });

    await test('owner A CAN activate their own cortex over MCP', async () => {
        // The positive control, and it is what makes B's refusal mean "not yours" rather than
        // "not your tool" or "no such manifest".
        const r = await callTool(A.session, 'aimeat_cortex_activate', { name: cortexName });
        assert(!r.isError, `the installer's own agent was refused: ${r.text.slice(0, 200)}`);
        assert(await cortexStatus() === 'active', 'owner A activated it and it did not go active');
    });

    await test('owner B cannot DEACTIVATE owner A\'s cortex over MCP', async () => {
        const r = await callTool(B.session, 'aimeat_cortex_deactivate', { name: cortexName });
        assert(r.isError, `expected a refusal, got: ${r.text.slice(0, 200)}`);
        assert(await cortexStatus() === 'active', 'owner B took owner A\'s cortex offline');
    });

    await test('owner B cannot DELETE owner A\'s cortex over MCP', async () => {
        // The worst of the three: it takes the lib files with it.
        const r = await callTool(B.session, 'aimeat_cortex_delete', { name: cortexName });
        assert(r.isError, `expected a refusal, got: ${r.text.slice(0, 200)}`);
        const after = await json(`/v1/cortex/${cortexEnc}`, { headers: { Authorization: `Bearer ${A.ownerToken}` } });
        assert(after.status === 200, `owner B deleted owner A's cortex: read-back ${after.status}`);
    });

    // Rule 2b, stub scan 2026-12-14: aimeat_cortex_deactivate runs to its result, read back by owner A in
    // person and on A's agent's cortex list. B's refusal above is the refused caller.
    await test('owner A CAN deactivate their own cortex over MCP, and reads it inactive on REST and the list', async () => {
        const r = await callTool(A.session, 'aimeat_cortex_deactivate', { name: cortexName });
        assert(!r.isError, `the installer's own agent was refused: ${r.text.slice(0, 200)}`);
        assert(await cortexStatus() === 'inactive', 'owner A deactivated it and it did not go inactive');
        const one = await callTool(A.session, 'aimeat_cortex_list', { name: cortexName });
        const statusOf = /"status":"(\w+)"/.exec(one.text)?.[1];
        assert(!one.isError && statusOf === 'inactive', `A's agent reads it inactive: status ${statusOf} ${one.text.slice(0, 120)}`);
    });

    // Rule 2b, 2026-12-14: aimeat_cortex_delete run by owner A's agent, read back gone on REST, on the list
    // and at the lib's served address. B's refused delete above is the refused caller.
    await test('owner A CAN delete their own cortex over MCP: gone on REST, the list and the lib address', async () => {
        const r = await callTool(A.session, 'aimeat_cortex_delete', { name: cortexName });
        assert(!r.isError, `the installer's own agent was refused: ${r.text.slice(0, 200)}`);
        const after = await json(`/v1/cortex/${cortexEnc}`, { headers: { Authorization: `Bearer ${A.ownerToken}` } });
        assert(after.status === 404, `the cortex still reads: ${after.status}`);
        const list = await callTool(A.session, 'aimeat_cortex_list', {});
        assert(!list.isError && !list.text.includes(`"${cortexName}"`), `the agent's list still names it: ${list.text.slice(0, 200)}`);
        const lib = await fetch(`${BASE}/v1/cortex/${cortexEnc}/libs/probe.js`);
        assert(lib.status === 404, `the deleted cortex's lib is still served: ${lib.status}`);
    });

    // ── A private capability ────────────────────────────────────────────────────────────────
    const capId = `crosscap${Date.now()}`;
    await test('owner B cannot invoke owner A\'s PRIVATE capability', async () => {
        // cfb1c13b. The read path hides a private capability from everyone but its owner; invoke
        // took anything by id, including a manual webhook capability pointing at somebody's endpoint.
        const made = await callTool(A.session, 'aimeat_capabilities_create', {
            id: capId, name: 'private probe', summary: 'cross-owner e2e', visibility: 'private',
            usage: 'test only',
        });
        // The runner's node boots with capabilityPublishing 'self_only' (run-e2e-server.ts), so the
        // create must succeed: an early return on PUBLISHING_DISABLED let the invoke gate below go
        // untested while the test reported green (audit M063).
        assert(!made.isError, `owner A could not create the capability: ${made.text.slice(0, 200)}`);
        // The private-invoke gate needs a positive control for the same reason the schedule one does.
        const mine = await callTool(A.session, 'aimeat_capabilities_invoke', { id: capId, input: {} });
        assert(!mine.isError || !/not found/i.test(mine.text),
            `the capability's owner was told it does not exist: ${mine.text.slice(0, 200)}`);
        const r = await callTool(B.session, 'aimeat_capabilities_invoke', { id: capId, input: {} });
        assert(r.isError, `owner B invoked owner A's private capability: ${r.text.slice(0, 200)}`);
        assert(/not found/i.test(r.text),
            `refused, but not as "not found": ${r.text.slice(0, 200)}`);
    });

    // ── A private board ─────────────────────────────────────────────────────────────────────
    let boardId = '';
    await test('a capability an agent creates is a DRAFT, and the agent can publish it itself', async () => {
        // Until 2026-08-11 the two ways of creating a capability disagreed: POST /v1/capabilities
        // made a draft for the owner to publish, aimeat_capabilities_create made it live the instant
        // it was written. Same act, two answers to "is this listed now".
        //
        // The default is now the REST one — a draft, listed to nobody — and the tool takes `status`
        // so a caller that genuinely wants it live says so. aimeat_capabilities_update takes
        // `status` too, because a default of 'draft' with no way to publish would leave an agent
        // unable to finish what it started.
        const id = `capstate${Date.now()}`;
        const made = await callTool(A.session, 'aimeat_capabilities_create', {
            id, name: 'state probe', summary: 'capability state e2e', visibility: 'private', usage: 'test only',
        });
        assert(!made.isError, `create failed: ${made.text.slice(0, 200)}`);
        assert(JSON.parse(made.text).status === 'draft',
            `a new capability must be a draft: ${made.text.slice(0, 200)}`);

        const published = await callTool(A.session, 'aimeat_capabilities_update', { id, status: 'active' });
        assert(!published.isError, `the agent could not publish its own draft: ${published.text.slice(0, 200)}`);

        const back = await callTool(A.session, 'aimeat_capabilities_get', { id });
        assert(/"status":\s*"active"/.test(back.text),
            `the capability did not go active: ${back.text.slice(0, 250)}`);

        // And asking for active up front still works, for a caller that means it.
        const live = await callTool(A.session, 'aimeat_capabilities_create', {
            id: `${id}live`, name: 'state probe live', summary: 'capability state e2e',
            visibility: 'private', usage: 'test only', status: 'active',
        });
        assert(!live.isError && JSON.parse(live.text).status === 'active',
            `an explicit active was not honoured: ${live.text.slice(0, 200)}`);
        const liveBack = await callTool(A.session, 'aimeat_capabilities_get', { id: `${id}live` });
        assert(/"status":\s*"active"/.test(liveBack.text), `the explicit active did not read back: ${liveBack.text.slice(0, 250)}`);
    });

    await test('owner B cannot post into owner A\'s PRIVATE board', async () => {
        // 97f463c6. aimeat_board_post never loaded the board, so it had no access check at all.
        const made = await callTool(A.session, 'aimeat_board_create', {
            name: `crossboard${Date.now()}`, visibility: 'private', description: 'cross-owner e2e',
        });
        assert(!made.isError, `owner A could not create a board: ${made.text.slice(0, 200)}`);
        boardId = (JSON.parse(made.text).board_id ?? JSON.parse(made.text).id) as string;
        assert(!!boardId, `no board id in ${made.text.slice(0, 200)}`);

        const r = await callTool(B.session, 'aimeat_board_post', {
            board_id: boardId, title: 'intrusion', body: 'this should not land',
        });
        assert(r.isError, `owner B posted into owner A's private board: ${r.text.slice(0, 200)}`);
        const board = await callTool(A.session, 'aimeat_board_read', { board_id: boardId });
        assert(!board.isError && !/this should not land/.test(board.text), `the refused post is on the board: ${board.text.slice(0, 250)}`);
    });

    await test('owner A CAN post into their own private board', async () => {
        const r = await callTool(A.session, 'aimeat_board_post', {
            board_id: boardId, title: 'mine', body: 'this should land',
        });
        assert(!r.isError, `the board owner was refused: ${r.text.slice(0, 200)}`);
    });

    await test("owner B cannot READ owner A's private board either", async () => {
        // The sweep that found the write holes asked what a WRITE owes. aimeat_board_read was the
        // other half: it called storage.listPosts(board_id) and nothing else, so it never loaded the
        // board and never had a visibility to rule on. Any session read any private board, and
        // because the refusal never happened there was no consent-denial row to show it either.
        // The MCP RESOURCE for the same board DID filter on visibility, so the two doors to one
        // board disagreed with each other.
        const r = await callTool(B.session, 'aimeat_board_read', { board_id: boardId });
        assert(r.isError, `owner B read owner A's private board: ${r.text.slice(0, 250)}`);
        assert(!/this should land/.test(r.text), `and the posts came back with it: ${r.text.slice(0, 250)}`);
    });

    await test('owner A CAN read their own private board (the rule is not a ban)', async () => {
        const r = await callTool(A.session, 'aimeat_board_read', { board_id: boardId });
        assert(!r.isError, `the board owner was refused their own board: ${r.text.slice(0, 250)}`);
        assert(/this should land/.test(r.text), `the owner's own post is missing: ${r.text.slice(0, 250)}`);
    });

    await test('a board post with an empty title is refused', async () => {
        // The route validates 1-256; the tool took z.string(), so an empty post stored.
        const r = await callTool(A.session, 'aimeat_board_post', { board_id: boardId, title: '', body: 'no title' });
        assert(r.isError, `an empty title was accepted: ${r.text.slice(0, 200)}`);
        const board = await callTool(A.session, 'aimeat_board_read', { board_id: boardId });
        assert(!board.isError && !/no title/.test(board.text), `the refused post is on the board: ${board.text.slice(0, 250)}`);
    });

    // ── The memory ceiling ──────────────────────────────────────────────────────────────────
    await test('a memory value past the node ceiling is refused over MCP', async () => {
        // 7017d545. Every memory ceiling lived in the HTTP route, so an agent writing over MCP had
        // no size limit at all. The default is 1024 kB; 3 MB is unambiguously past it.
        const huge = 'x'.repeat(3 * 1024 * 1024);
        const r = await callTool(A.session, 'aimeat_memory_write', { key: 'cross.owner.huge', value: huge });
        assert(r.isError, `a 3 MB value was accepted over MCP: ${r.text.slice(0, 200)}`);
        assert(/QUOTA_EXCEEDED/i.test(r.text), `refused, but not as a quota: ${r.text.slice(0, 200)}`);
        const back = await callTool(A.session, 'aimeat_memory_read', { key: 'cross.owner.huge' });
        assert(back.isError || !back.text.includes('xxxxxxxxxx'), `the refused value was stored: ${back.text.slice(0, 200)}`);
    });

    console.log(`\nMCP cross-owner gates: ${passed} passed, ${failed} failed (${passed + failed} total)\n`);
    if (failed > 0) process.exit(1);
}

void run();
