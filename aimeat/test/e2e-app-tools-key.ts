/**
 * @file test/e2e-app-tools-key.ts
 * @description A tool published over MCP for an app shows in the app catalogue and can be called.
 *
 *   WHY THIS SUITE EXISTS. aimeat_app_tools_publish wrote `apps.{app_id}.tools` with whatever id it
 *   was given, while the old catalogue (/app-catalog.html) and appcat (/v1/appcat) read the owner's
 *   own `apps.{filename}.tools`. On aimeat.io, kkk published the tools of `ai-slop-detector.html` as
 *   `ai-slop-detector`, and no catalogue showed them. The key is now decided once, in the shared
 *   memory write (services/app/tools-key.ts), so every door lands the manifest under the filename.
 *
 *   WHAT A CATALOGUE READS. appcat reads `GET /v1/memory/apps.{filename}.tools` as the owner
 *   (public/views/appcat/sections/tools-manifest.js). That exact read is
 *   what this suite asserts, together with the call through aimeat_app_tool_invoke.
 * @structure
 *   - Phase 1: fixtures (the seller, who is the operator on the runner's empty database, an extension
 *     whose action the tool calls, the published app, the aggregate that registers the action)
 *   - Phase 2: the happy path (publish without the extension, the catalogue read, the call)
 *   - Phase 3: the other doors and the refusals (REST, an id that names no app, another owner)
 *   - Phase 4: the CLI and connector tool, through its handler: refused, published, read back, called
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-tools-key
 * @version-history
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: 7 reads the manifest published under an id that names no app back from memory.
 *   2026-12-14 — Phase 5: an app with no manifest answers ok with `publishes_tools: false` and a
 *     sentence; an app closed to the reader and an unknown app keep 404 APP_TOOLS_NOT_FOUND.
 *   2026-12-14 — Phase 4: the CLI and connector tool refuses an invalid manifest and keeps the stored
 *     one, publishes with the next version and the pacing field, reads it back as the agent, and the
 *     tool it published is called (incident-cli-aimeat-app-tools-publish-stores-a-manifest-the-mcp-tool--mxmcifji).
 *   v1.1.1 — 2026-11-22 — Comment only: the old catalogue at /app-catalog.html is removed; appcat is
 *     the one reader. The assertions are unchanged.
 *   v1.1.0 — 2026-11-20 — Test 8 asserted that an invoke by the name without `.html` is refused; that
 *     was the old design. A caller may now name the app without it (services/app-record/app-ref.ts,
 *     wish-sovelluksen-nimi-ilman-html-p-tett-kaikkialla), so 8 asserts the call goes through and 8b
 *     asserts the refusal of an unknown name and its hint, nearest first and without `.html`.
 *   v1.0.2 — 2026-10-12 — The tool carries its morsel amount as tollMorsels instead of price.morsels,
 *     which node 4.0.0 refuses with MORSEL_PRICE_REMOVED on aimeat_app_tools_publish and on POST
 *     /v1/memory; every test after the first publish had failed only because no manifest landed. The
 *     seller's agent also holds ext:invoke, which test 5's call of the owner's own extension action asks
 *     on node 4.0.0.
 *   v1.0.1 — 2026-10-06 — The seller's agent holds memory:write, which aimeat_app_tools_publish asks
 *     since the secaudit 2026-10 follow-up (A4).
 *   v1.0.0 — 2026-09-27 — Initial (wish-tools-for-sale-published-over-mcp-do-not-show-in-the-app-cat).
 */

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { sameJson } from './helpers/same-json.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

(ed as any).hashes.sha512 = (...msgs: Uint8Array[]) => {
    const h = createHash('sha512');
    for (const m of msgs) h.update(m);
    return new Uint8Array(h.digest());
};
async function signMsg(privB64: string, msg: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

const authed = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

async function makeOwner(name: string): Promise<{ token: string; owner: string }> {
    const owner = `${name}${Date.now().toString(36).slice(-6)}`;
    for (let attempt = 0; ; attempt++) {
        const reg = await json('/v1/ghii', {
            method: 'POST',
            body: JSON.stringify({ username: owner, display_name: owner, password: 'ToolsKeyTest1234' }),
        });
        if (reg.status === 429 && attempt < 8) { await new Promise((r) => setTimeout(r, 1500)); continue; }
        assert(reg.status === 201, `registration failed: ${reg.status} ${JSON.stringify(reg.body)}`);
        const tok = await ownerSignIn(BASE, owner, 'ToolsKeyTest1234');
        assert(tok.status === 200, `token failed: ${tok.status}`);
        return { token: tok.body.data.token as string, owner };
    }
}

async function makeAgent(ownerCtx: { token: string; owner: string }, scopes: string[]): Promise<string> {
    const name = `tk${Date.now().toString(36).slice(-5)}${Math.floor(Math.random() * 1000)}`;
    const reg = await json('/v1/agents', {
        method: 'POST', headers: authed(ownerCtx.token),
        body: JSON.stringify({ name, owner: ownerCtx.owner, scopes }),
    });
    assert(reg.status === 201, `agent registration failed: ${reg.status} ${JSON.stringify(reg.body)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const privKey = reg.body.data.private_key as string;
    const timestamp = new Date().toISOString();
    const signature = await signMsg(privKey, gaii + timestamp);
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature }) });
    assert(tok.status === 200, `agent token failed: ${tok.status}`);
    return tok.body.data.token as string;
}

// ── The node's own MCP door ────────────────────────────────────────────────────────────────────

interface McpSession { token: string; sessionId?: string }

function parseSSE(text: string): any[] {
    return text.split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => { try { return JSON.parse(l.slice(6)); } catch { return null; } })
        .filter(Boolean);
}

let rpcId = 0;
async function mcpRpc(session: McpSession, method: string, params: Record<string, any> = {}): Promise<any> {
    const id = ++rpcId;
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${session.token}`,
            ...(session.sessionId ? { 'mcp-session-id': session.sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) session.sessionId = sid;
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
        const msgs = parseSSE(await res.text());
        return msgs.find((m) => m.id === id) ?? msgs[0] ?? {};
    }
    return await res.json();
}

async function openSession(token: string): Promise<McpSession> {
    const session: McpSession = { token };
    await mcpRpc(session, 'initialize', {
        protocolVersion: '2025-03-26', capabilities: {},
        clientInfo: { name: 'e2e-app-tools-key', version: '1.0.0' },
    });
    return session;
}

async function callTool(session: McpSession, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; data: any; text: string }> {
    const body = await mcpRpc(session, 'tools/call', { name, arguments: args });
    const text = body?.result?.content?.[0]?.text ?? JSON.stringify(body?.error ?? body ?? {});
    let data: any;
    try { data = JSON.parse(text); } catch { data = { _text: text }; }
    return { isError: body?.result?.isError === true || body?.error !== undefined, data, text };
}

// ── The run ────────────────────────────────────────────────────────────────────────────────────

console.log('═══ E2E: an app tool manifest lives under the app filename ═══');
console.log(`Base: ${BASE}`);

const STAMP = Date.now().toString(36).slice(-6);
const EXT = `tkext${STAMP}`;
const APP = `tkapp${STAMP}`;
const FILE = `${APP}.html`;
const IN_SCHEMA = { type: 'object', properties: { q: { type: 'string' } } };
const OUT_SCHEMA = { type: 'object', properties: { echo: {}, caller: { type: 'string' } } };
const TOOL = { name: 'audit', description: 'Echoes what it was given', action_id: `ext:${EXT}:echo`, inputSchema: IN_SCHEMA, outputSchema: OUT_SCHEMA, tollMorsels: 5 };

const extManifest = JSON.stringify({
    metadata: { name: EXT, version: '1.0.0', description: 'app tools key e2e', author: 'e2e' },
    actions: [{ id: 'echo', method: 'POST', path: '/echo', script: 'echo', input: IN_SCHEMA, output: OUT_SCHEMA }],
    config: { public_access: { default: true } },
    limits: { timeout_ms: 5000, max_api_calls: 1 },
}, null, 2);
const SCRIPTS = { echo: 'export default async function(ctx, input){ return { echo: input, caller: ctx.caller.owner }; }' };

// The first owner on the runner's emptied database is the operator, who may run the aggregate.
const seller = await makeOwner('tksell');
const other = await makeOwner('tkother');
// memory:write: aimeat_app_tools_publish asks it beside commerce:sell since the secaudit 2026-10
// follow-up (A4), the word the route it runs on asks.
// ext:invoke: test 5 runs the owner's own extension action through aimeat_app_tool_invoke, and node
// 4.0.0 asks that word on POST /v1/ext/:name/:action.
const sellerAgent = await makeAgent(seller, ['commerce:sell', 'exchange:read', 'exchange:write', 'memory:read', 'memory:write', 'ext:invoke']);
const session = await openSession(sellerAgent);

console.log('\nPhase 1 — fixtures');

await test('1. The seller installs an extension, publishes the app, and the action is registered', async () => {
    const inst = await json('/v1/extensions', { method: 'POST', headers: authed(seller.token), body: JSON.stringify({ manifest: extManifest, scripts: SCRIPTS }) });
    assert(inst.status === 201, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: authed(seller.token) });
    assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
    const pub = await json('/v1/apps', {
        method: 'POST', headers: authed(seller.token), body: JSON.stringify({
            filename: FILE, content: Buffer.from('<!doctype html><title>Key</title><h1>key</h1>').toString('base64'),
            mime_type: 'text/html', name: 'Tools key app', description: 'An app whose tools are for sale', version: '1.0.0', category: 'tools', tags: [],
        }),
    });
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const agg = await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: authed(seller.token) });
    assert(agg.status === 200, `aggregate ${agg.status}: ${JSON.stringify(agg.body?.error)}`);
});

console.log('\nPhase 2 — published over MCP without the extension, shown and callable');

await test('2. aimeat_app_tools_publish with the app named without ".html" answers with the filename', async () => {
    const out = await callTool(session, 'aimeat_app_tools_publish', { app_id: APP, tools: [TOOL] });
    assert(!out.isError, `publish refused: ${out.text.slice(0, 300)}`);
    assert(out.data.app === `${seller.owner}/${FILE}`, `the answer names the app filename: ${out.text.slice(0, 300)}`);
    assert(out.data.tools?.[0]?.sku === `app-tool:${seller.owner}/${FILE}:audit`, `the sku names the filename: ${out.text.slice(0, 300)}`);
});

await test('3. The catalogues\' own read, GET /v1/memory/apps.{filename}.tools, returns the tool', async () => {
    const r = await json(`/v1/memory/${encodeURIComponent(`apps.${FILE}.tools`)}`, { headers: authed(seller.token) });
    assert(r.status === 200, `catalogue read ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const value = r.body.data.value ?? r.body.data.record?.value;
    assert(value?.tools?.[0]?.name === 'audit', `the manifest holds the tool: ${JSON.stringify(value).slice(0, 200)}`);
    const stray = await json(`/v1/memory/${encodeURIComponent(`apps.${APP}.tools`)}`, { headers: authed(seller.token) });
    assert(stray.status === 404, `nothing is left under the name without the extension: ${stray.status}`);
});

await test('4. …and a visitor reads the same public manifest by the owner\'s GHII', async () => {
    const r = await json(`/v1/memory/${encodeURIComponent(`${seller.owner}@${NODE_ID}`)}/${encodeURIComponent(`apps.${FILE}.tools`)}`, { headers: authed(other.token) });
    assert(r.status === 200, `public read ${r.status}: ${JSON.stringify(r.body?.error)}`);
});

await test('5. aimeat_app_tool_invoke calls the tool by the app filename and gets its answer', async () => {
    const out = await callTool(session, 'aimeat_app_tool_invoke', { owner: seller.owner, app: FILE, tool: 'audit', input: { q: 'hello' } });
    assert(!out.isError, `invoke refused: ${out.text.slice(0, 300)}`);
    assert(out.text.includes('hello'), `the action's echo comes back: ${out.text.slice(0, 300)}`);
});

console.log('\nPhase 3 — the other doors and the refusals');

await test('6. POST /v1/memory (the connector and CLI road) lands a nameless-extension key on the filename too', async () => {
    const w = await json('/v1/memory', {
        method: 'POST', headers: authed(seller.token),
        body: JSON.stringify({ key: `apps.${APP}.tools`, visibility: 'public', tags: ['commerce', 'app-tools'], value: { version: 1, tools: [TOOL, { ...TOOL, name: 'audit2' }] } }),
    });
    assert(w.status === 201, `write ${w.status}: ${JSON.stringify(w.body?.error)}`);
    assert(w.body.data.key === `apps.${FILE}.tools`, `the answer names the stored key: ${w.body.data.key}`);
    const r = await json(`/v1/memory/${encodeURIComponent(`apps.${FILE}.tools`)}`, { headers: authed(seller.token) });
    assert((r.body.data.value ?? r.body.data.record?.value)?.tools?.length === 2, 'the catalogue read sees the rewrite');
});

await test('7. An id that names no app of the owner stays as given (a manifest may come before its app)', async () => {
    const out = await callTool(session, 'aimeat_app_tools_publish', { app_id: `noapp${STAMP}`, tools: [TOOL] });
    assert(!out.isError, `publish refused: ${out.text.slice(0, 300)}`);
    assert(out.data.app === `${seller.owner}/noapp${STAMP}`, `the id is kept: ${out.text.slice(0, 200)}`);
    const r = await json(`/v1/memory/${encodeURIComponent(`apps.noapp${STAMP}.tools`)}`, { headers: authed(seller.token) });
    assert((r.body.data?.value ?? r.body.data?.record?.value)?.tools?.[0]?.name === 'audit', `the catalogue read under the id as given: ${r.status}`);
});

await test('8. Invoking by the name without the extension calls the same tool (services/app-record/app-ref.ts)', async () => {
    const out = await callTool(session, 'aimeat_app_tool_invoke', { owner: seller.owner, app: APP, tool: 'audit', input: { q: 'bare' } });
    assert(!out.isError, `invoke by the bare name refused: ${out.text.slice(0, 300)}`);
    assert(out.text.includes('bare'), `the action's echo comes back: ${out.text.slice(0, 300)}`);
});

await test('8b. A name that matches no app is refused, and the hint names the nearest app first, without ".html"', async () => {
    const out = await callTool(session, 'aimeat_app_tool_invoke', { owner: seller.owner, app: `${APP}x`, tool: 'audit', input: { q: 'x' } });
    assert(out.isError && out.text.startsWith('APP_TOOLS_NOT_FOUND'), `expected APP_TOOLS_NOT_FOUND: ${out.text.slice(0, 300)}`);
    const hint = out.text.split('publishes tool manifests for: ')[1] ?? '';
    assert(hint.startsWith(APP), `the nearest name leads the hint: ${out.text.slice(0, 300)}`);
    assert(!hint.split('\n')[0].includes('.html'), `the hint shows names without .html: ${out.text.slice(0, 300)}`);
});

await test('9. Another owner writing the same name lands in their own namespace, never under the seller\'s app', async () => {
    const w = await json('/v1/memory', {
        method: 'POST', headers: authed(other.token),
        body: JSON.stringify({ key: `apps.${APP}.tools`, visibility: 'public', value: { version: 1, tools: [{ name: 'hijack' }] } }),
    });
    assert(w.status === 201, `write ${w.status}: ${JSON.stringify(w.body?.error)}`);
    assert(w.body.data.key === `apps.${APP}.tools` && w.body.data.owner_gaii === `${other.owner}@${NODE_ID}`,
        `kept as given, in their own namespace: ${JSON.stringify(w.body.data).slice(0, 200)}`);
    const r = await json(`/v1/memory/${encodeURIComponent(`apps.${FILE}.tools`)}`, { headers: authed(seller.token) });
    const names = ((r.body.data.value ?? r.body.data.record?.value)?.tools ?? []).map((t: { name: string }) => t.name);
    assert(!names.includes('hijack'), `the seller's manifest is untouched: ${JSON.stringify(names)}`);
});

console.log('\nPhase 4 — the CLI and connector tool (PUT /v1/commerce/app-tools/:app_id, 2026-12-14)');

// The handler behind /local/call/aimeat_app_tools_publish wrote the record over POST /v1/memory: it
// stored a manifest the MCP tool refuses and answered ok, always wrote version 1 and skipped the pacing
// fields; its read twin looked under the agent's own identity and found nothing
// (incident-cli-aimeat-app-tools-publish-stores-a-manifest-the-mcp-tool--mxmcifji).
const cli = async (name: string, input: Record<string, unknown>) => {
    const tool = CONNECT_CLI_TOOLS.find((t) => t.name === name);
    assert(!!tool, `${name} is not in the CLI dispatch table`);
    return await tool!.handler({ client: new AimeatClient(BASE, sellerAgent), config: {} as never, agentPath: 'e2e' }, input) as any;
};
const stored = async () => (await json(`/v1/memory/${encodeURIComponent(`apps.${FILE}.tools`)}`, { headers: authed(seller.token) })).body.data;

await test('10. CLI: an invalid manifest is refused (INVALID_TOOL_MANIFEST) and the stored one is unchanged', async () => {
    const before = await stored();
    const r = await cli('aimeat_app_tools_publish', { app_id: APP, tools: [{ description: 'no name', price: 'abc' }] });
    assert(r.ok === false && r.error?.code === 'INVALID_TOOL_MANIFEST', `not refused: ${JSON.stringify(r).slice(0, 300)}`);
    const after = await stored();
    assert(after.version === before.version && sameJson(after.value, before.value), 'the stored manifest changed');
});

await test('11. CLI: a valid manifest lands under the filename with the next version, and the agent reads it back', async () => {
    const before = await stored();
    const r = await cli('aimeat_app_tools_publish', { app_id: APP, tools: [TOOL] });
    assert(r.ok === true && r.data?.app === `${seller.owner}/${FILE}` && r.data?.tools?.[0]?.toll_morsels === 5, `publish: ${JSON.stringify(r).slice(0, 300)}`);
    const after = await stored();
    assert(after.value.version === (before.value.version ?? 0) + 1 && r.data.version === after.value.version,
        `the version did not go up by one: ${before.value.version} → ${after.value.version} (answered ${r.data.version})`);
    assert(after.value.tools.length === 1 && after.value.tools[0].tollMorsels === 5, `stored: ${JSON.stringify(after.value).slice(0, 300)}`);
    const back = await cli('aimeat_app_tools_get', { app_id: APP });
    // The node MCP tool's answer (services/app-tools/read.ts): the app named by its filename and the manifest.
    assert(back.ok === true && back.data?.app === `${seller.owner}/${FILE}` && back.data?.manifest?.tools?.[0]?.name === 'audit',
        `the agent's own read: ${JSON.stringify(back).slice(0, 300)}`);
    const one = await cli('aimeat_app_tools_get', { app_id: APP, tool: 'audit' });
    assert(one.ok === true && one.data?.tool?.name === 'audit', `one tool: ${JSON.stringify(one).slice(0, 300)}`);
});

await test('11b. CLI: another owner reads the public manifest by a bare owner name and as "owner/app"; an unknown app is not found', async () => {
    // As the node MCP tool does (2026-12-14): the CLI refused a bare name, and answered "owner/app"
    // with the caller's own manifest.
    const asOther = async (input: Record<string, unknown>) => {
        const tool = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_app_tools_get');
        return await tool!.handler({ client: new AimeatClient(BASE, other.token), config: {} as never, agentPath: 'e2e' }, input) as any;
    };
    const bare = await asOther({ app_id: APP, owner: seller.owner });
    assert(bare.ok === true && bare.data?.app === `${seller.owner}/${FILE}` && bare.data?.manifest?.tools?.[0]?.name === 'audit', `bare owner: ${JSON.stringify(bare).slice(0, 300)}`);
    const prefixed = await asOther({ app_id: `${seller.owner}/${APP}` });
    assert(prefixed.ok === true && prefixed.data?.app === `${seller.owner}/${FILE}`, `owner/app: ${JSON.stringify(prefixed).slice(0, 300)}`);
    const user = await asOther({ app_id: APP, owner: `user:${seller.owner}` });
    assert(user.ok === true && user.data?.app === `${seller.owner}/${FILE}`, `user:owner: ${JSON.stringify(user).slice(0, 300)}`);
    const missing = await asOther({ app_id: `${seller.owner}/no-such-app-${STAMP}` });
    assert(missing.ok === false && missing.error?.code === 'APP_TOOLS_NOT_FOUND', `unknown app: ${JSON.stringify(missing).slice(0, 300)}`);
    // The route behind it refuses a caller with no session.
    const anon = await json(`/v1/commerce/app-tools/${encodeURIComponent(`${seller.owner}/${APP}`)}`);
    assert(anon.status === 401, `GET /v1/commerce/app-tools/:app_id with no session: ${anon.status}`);
});

await test('12. …a visitor reads it by the owner\'s GHII, and the tool published over the CLI is called', async () => {
    const pub = await json(`/v1/memory/${encodeURIComponent(`${seller.owner}@${NODE_ID}`)}/${encodeURIComponent(`apps.${FILE}.tools`)}`, { headers: authed(other.token) });
    assert(pub.status === 200 && (pub.body.data.value ?? pub.body.data.record?.value)?.tools?.[0]?.name === 'audit', `public read ${pub.status}`);
    const out = await callTool(session, 'aimeat_app_tool_invoke', { owner: seller.owner, app: FILE, tool: 'audit', input: { q: 'cli' } });
    assert(!out.isError && out.text.includes('cli'), `invoke: ${out.text.slice(0, 300)}`);
});

await test('13. PUT /v1/commerce/app-tools/:app_id refuses no session (401) and an agent without commerce:sell (403); nothing changes', async () => {
    const before = await stored();
    const body = JSON.stringify({ tools: [{ name: 'hijack', description: 'x' }] });
    const anon = await json(`/v1/commerce/app-tools/${APP}`, { method: 'PUT', body });
    assert(anon.status === 401, `no session: ${anon.status}`);
    const reader = await makeAgent(seller, ['memory:read', 'memory:write']);
    const r = await json(`/v1/commerce/app-tools/${APP}`, { method: 'PUT', headers: authed(reader), body });
    assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED', `agent without commerce:sell: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const after = await stored();
    assert(after.version === before.version && !JSON.stringify(after.value).includes('hijack'), 'a refused publish changed the manifest');
});

console.log('\nPhase 5 — an app that publishes no tools');

const SCREEN = `tkscreen${STAMP}`;
await test('14. An app with no manifest answers that it publishes no tools, not APP_TOOLS_NOT_FOUND; one tool of it is TOOL_NOT_FOUND', async () => {
    // A chat read APP_TOOLS_NOT_FOUND on an app that only shows a screen as a broken app.
    const pub = await json('/v1/apps', {
        method: 'POST', headers: authed(seller.token), body: JSON.stringify({
            filename: `${SCREEN}.html`, content: Buffer.from('<!doctype html><title>Screen</title><h1>screen</h1>').toString('base64'),
            mime_type: 'text/html', name: 'Screen only', description: 'An app with no tools', version: '1.0.0', category: 'tools', tags: [],
        }),
    });
    assert(pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const own = await callTool(session, 'aimeat_app_tools_get', { app_id: SCREEN });
    assert(!own.isError && own.data?.publishes_tools === false && Array.isArray(own.data?.tools) && own.data.tools.length === 0
        && own.data?.manifest === null && own.data?.app === `${seller.owner}/${SCREEN}.html`, `the owner's read: ${own.text.slice(0, 300)}`);
    assert(/Screen only/.test(own.data.message) && /publishes no tools/.test(own.data.message), `the sentence: ${own.data?.message}`);
    // Another owner reads the same over REST, as the CLI and connector tool do.
    const rest = await json(`/v1/commerce/app-tools/${encodeURIComponent(`${seller.owner}/${SCREEN}`)}`, { headers: authed(other.token) });
    assert(rest.status === 200 && rest.body.data?.publishes_tools === false && rest.body.data?.tools?.length === 0, `another owner over REST: ${rest.status} ${JSON.stringify(rest.body).slice(0, 300)}`);
    const one = await callTool(session, 'aimeat_app_tools_get', { app_id: SCREEN, tool: 'anything' });
    assert(one.isError && one.text.startsWith('TOOL_NOT_FOUND') && one.text.includes('publishes no tools'), `one tool: ${one.text.slice(0, 300)}`);
});

await test('14b. An app another owner may not open, and an unknown app, keep 404 APP_TOOLS_NOT_FOUND: no answer says an app exists', async () => {
    const org = await json('/v1/organisms', { method: 'POST', headers: authed(seller.token), body: JSON.stringify({ name: `Tk Team ${STAMP}`, type: 'team', visibility: 'private' }) });
    assert(org.status === 201, `organism ${org.status}: ${JSON.stringify(org.body?.error)}`);
    const set = await json(`/v1/apps/${SCREEN}.html`, { method: 'PATCH', headers: authed(seller.token), body: JSON.stringify({ open_to: `organism:${org.body.data.organism.id}` }) });
    assert(set.status === 200, `open_to ${set.status}: ${JSON.stringify(set.body?.error)}`);
    const closed = await json(`/v1/commerce/app-tools/${encodeURIComponent(`${seller.owner}/${SCREEN}`)}`, { headers: authed(other.token) });
    assert(closed.status === 404 && closed.body.error?.code === 'APP_TOOLS_NOT_FOUND', `an app closed to the reader: ${closed.status} ${JSON.stringify(closed.body).slice(0, 300)}`);
    const own = await callTool(session, 'aimeat_app_tools_get', { app_id: SCREEN });
    assert(!own.isError && own.data?.publishes_tools === false, `the owner still reads it: ${own.text.slice(0, 300)}`);
    const unknown = await json(`/v1/commerce/app-tools/${encodeURIComponent(`${seller.owner}/no-such-${STAMP}`)}`, { headers: authed(other.token) });
    assert(unknown.status === 404 && unknown.body.error?.code === 'APP_TOOLS_NOT_FOUND', `an unknown app: ${unknown.status}`);
});

await test('15. The tools of an app with a code or an audience are not named to a stranger on any read; its people and its owner read them, and an opened app names them again', async () => {
    const patch = async (body: Record<string, unknown>) => {
        const r = await json(`/v1/apps/${FILE}`, { method: 'PATCH', headers: authed(seller.token), body: JSON.stringify(body) });
        assert(r.status === 200, `PATCH ${JSON.stringify(body)} ${r.status}: ${JSON.stringify(r.body?.error)}`);
    };
    const key = `apps.${FILE}.tools`;
    const record = `/v1/memory/${encodeURIComponent(`${seller.owner}@${NODE_ID}`)}/${encodeURIComponent(key)}`;
    /** What this person is told of the tools, read by read: true when the tool is named. */
    const told = async (token: string | null) => {
        const headers = token ? authed(token) : {};
        const direct = await json(record, { headers });
        const out: Record<string, boolean> = { record: direct.status === 200 && JSON.stringify(direct.body).includes('audit') };
        if (!token) return out;
        const get = await json(`/v1/commerce/app-tools/${encodeURIComponent(`${seller.owner}/${APP}`)}`, { headers });
        const keys = await json(`/v1/memory/discover?prefix=${encodeURIComponent(key)}`, { headers });
        const found = await json(`/v1/discover?scope=public&type=tool&per_page=100&q=${encodeURIComponent(`audit ${FILE}`)}`, { headers });
        assert(keys.status === 200 && found.status === 200, `discover ${keys.status}, search ${found.status} ${JSON.stringify(found.body?.error)}`);
        const copy = await json('/v1/memory/copy', { method: 'POST', headers, body: JSON.stringify({ source_gaii: `${seller.owner}@${NODE_ID}`, key }) });
        return {
            ...out, get: get.status === 200 && JSON.stringify(get.body).includes('audit'),
            keys: keys.body.data.items.some((i: { key: string }) => i.key === key),
            search: JSON.stringify(found.body.data).includes(`${seller.owner}/${FILE}#audit`),
            copy: copy.status < 300,
        };
    };
    const every = (v: boolean) => ({ record: v, get: v, keys: v, search: v, copy: v });
    const same = (got: unknown, want: unknown, what: string) => assert(sameJson(got, want), `${what}: ${JSON.stringify(got)}`);
    same(await told(other.token), every(true), 'an open app, another owner');

    await patch({ access_code: `Quiet-${STAMP}` });
    same(await told(other.token), every(false), 'behind a code, another owner');
    same(await told(null), { record: false }, 'behind a code, nobody signed in');
    const own = await callTool(session, 'aimeat_app_tools_get', { app_id: APP });
    assert(!own.isError && own.text.includes('audit'), `the owner's own read: ${own.text.slice(0, 200)}`);
    const run = await callTool(session, 'aimeat_app_tool_invoke', { owner: seller.owner, app: FILE, tool: 'audit', input: { q: 'closed' } });
    assert(!run.isError && run.text.includes('closed'), `the owner's own call: ${run.text.slice(0, 200)}`);

    // A tool the owner sells stays named and nothing else does: a buyer finds it.
    await patch({ access_code: null });
    await patch({ open_to: 'signed-in' });
    same(await told(other.token), every(true), 'open to signed-in people, another owner');
    same(await told(null), { record: false }, 'open to signed-in people, nobody signed in');
    await patch({ open_to: 'anyone' });
    same(await told(null), { record: true }, 'opened again, nobody signed in');
});

finish();
